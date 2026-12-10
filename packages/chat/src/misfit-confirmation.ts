// The misfit or rename confirmation an agent result holds. Pure and free of Solid, so the service
// (`activity-model.ts`, read by `plan-continuation.ts`) loads it without the panel's context.

import type {
  HistoryShapeMisfitChoiceV1,
  HistoryShapeMisfitV1,
  HistoryShapeRenameAnswerV1,
  HistoryShapeRenameQuestionV1,
} from "@karst/authoring-surface/project-history-contract";
import type { SourceTargetResultV1 } from "@karst/authoring-surface/source-target-contract";

type Choices = Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
type Renames = Readonly<Record<string, HistoryShapeRenameAnswerV1>>;

/**
 * An agent result the person can answer: its operation and the misfits or rename questions it
 * lists, with the rename answers it already took (a confirm carries them again with its choices).
 */
export interface PendingMisfitConfirmation {
  readonly operationId: string;
  readonly reasons: readonly string[];
  readonly misfits: readonly HistoryShapeMisfitV1[];
  readonly renameQuestions: readonly HistoryShapeRenameQuestionV1[];
  readonly renames?: Renames;
  /** The person's earlier choices for the listed misfits, which the form starts from. */
  readonly prefilledChoices?: Choices;
}

/** The misfit or rename confirmation a source-target result holds, or null when it holds none. */
export function pendingMisfitConfirmation(
  result: SourceTargetResultV1,
): PendingMisfitConfirmation | null {
  const confirmation = result.confirmation;
  if (result.status !== "confirmation-required" || confirmation === undefined) return null;
  const misfits = confirmation.misfits ?? [];
  const renameQuestions = confirmation.renameQuestions ?? [];
  if (misfits.length === 0 && renameQuestions.length === 0) return null;
  // Read by each listed misfit's own id: a choice for a row the form does not show never travels.
  const given = confirmation.prefilledChoices ?? {};
  const prefilled = Object.fromEntries(
    misfits.flatMap((misfit) =>
      Object.hasOwn(given, misfit.id) ? [[misfit.id, given[misfit.id]!] as const] : [],
    ),
  );
  return {
    operationId: confirmation.operationId,
    reasons: confirmation.reasons,
    misfits,
    renameQuestions,
    ...(confirmation.renames === undefined ? {} : { renames: confirmation.renames }),
    ...(Object.keys(prefilled).length === 0 ? {} : { prefilledChoices: prefilled }),
  };
}
