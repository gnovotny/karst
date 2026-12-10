import { hashCanonicalId } from "@karst/crypto";
import {
  assertShapeTransitionActivatable,
  composeRestoreShapeRenames,
  shapeRenameDroppedWarning,
  shapeRenamesKey,
  shapeRowRuleRefusal,
  shapeRowRulesKey,
  type AssessedShapeMisfit,
  type ShapeRename,
  type ShapeRenameQuestion,
} from "@karst/app-host/shape-activation";
import type {
  HistoryDiagnosticV1,
  HistoryShapeRenameAnswerV1,
  RestoreConfirmationAnswerV1,
} from "@karst/authoring-surface/project-history-contract";
import { parseRestoreConfirmationV1 } from "@karst/authoring-surface/project-history-browser";
import { acceptedCollectionProjectionV1 } from "@karst/authoring/project-collection-typings";
import { buildCanonicalProjectSource, type ProjectDependencyFileV1 } from "@karst/atlas";
import {
  abandonProjectAuthoringAttemptV1,
  type ProjectSnapshotV3,
} from "@karst/authoring/project-session";
import type {
  AcceptedProjectRevisionV3,
  NativeAcceptedProjectHistory,
  ResolvedDerivationContextV1,
} from "@karst/authoring/project-session";
import {
  type PendingRevisionMetadataV1,
  type RestoreDeliveryObservationV1,
  type RestoreProvenanceV1,
  type RevisionCommitOriginV1,
} from "@karst/authoring/project-history-metadata";
import type { FinalNativeWorkspaceLoadedAcceptedRevisionV1 } from "./final-native-workspace-delivery.js";
import type { ProjectAuthoringHostV2 } from "./project-authoring-host.js";
import { canonicalJson } from "./atomic-store.js";
import { HistoryStateError } from "./project-history-diagnostics.js";
import {
  choicesAnswerShapeMisfits,
  NO_SHAPE_RENAMES,
  shapeRowRulesOfChoices,
  type ProjectShapeMisfitAssessmentV1,
  type ProjectShapeRenameAssessmentV1,
} from "./project-shape-misfits.js";

export type RestoredAcceptedSelectorV1 = Readonly<
  Pick<AcceptedProjectRevisionV3, "acceptedRevisionId" | "acceptedRecordId" | "head"> & {
    readonly delivery: RestoreDeliveryObservationV1;
    /**
     * Coded warnings of an accepted restore: KST_RENAME_ANSWERS_INVALID `composed-rename-dropped` for each rename
     * composed from the crossed records that does not fit the transition. The values
     * stay under the rename's `from` name; nothing is lost. A commit held after acceptance adds
     * its diagnostics here; the restored revision is the one history holds.
     */
    readonly warnings?: readonly HistoryDiagnosticV1[];
  }
>;
/**
 * What a restore asks the person to confirm: the policy's reasons (empty when the policy allows
 * the change) and the rows of the realized database that do not fit the target,
 * absent when there are none. One confirmation answers both.
 *
 * Rename questions come first: while any is unanswered, the confirmation lists only
 * them (`renameQuestions`) beside the reasons, and no misfits. Once they are answered, misfits are
 * counted under the chosen renames; `renames` then repeats the answers taken, which the next
 * answer carries again with its choices.
 */
export type RestoreConfirmationV1 = Readonly<{
  readonly assessmentId: `aa2_b3:${string}`;
  readonly reasons: readonly string[];
  readonly misfits?: readonly AssessedShapeMisfit[];
  readonly renameQuestions?: readonly ShapeRenameQuestion[];
  readonly renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
}>;
export type RestoreAcceptedResultV1 =
  | RestoredAcceptedSelectorV1
  | Readonly<{
      readonly kind: "confirmation-required";
      readonly confirmation: RestoreConfirmationV1;
      readonly rejectedConfirmation?: true;
    }>;
export type RestoreAnnotationV1 = Readonly<{
  metadata: PendingRevisionMetadataV1;
  restoreProvenance: RestoreProvenanceV1;
  operationId?: string;
  /**
   * `undo` and `redo` only for Helm's Undo and Redo steps (`helmRestoreOriginV1`), `karst` only for
   * an in-place replay load's reset to the opening.
   */
  origin: Extract<RevisionCommitOriginV1, "restore" | "undo" | "redo" | "karst">;
  confirmation?: RestoreConfirmationAnswerV1;
  beforeDelivery?: () => Promise<void>;
}>;

/**
 * Restore as latest, shared by both source modes: settle an
 * unchanged target, otherwise assess `project-restore` from the retained
 * target, commit it and deliver. The caller proves its own workspace
 * precondition first; a folder-sourced caller also re-proves it through
 * `verifyWorkspace` before settling. A history-sourced project has no folder,
 * so it has nothing to capture, compare or re-prove.
 *
 * The restore records the target's source and assets with `dependencies`:
 * the installed dependency files, which a restore through the dependency transaction changed to
 * the target's, and which are otherwise the current ones.
 */
/**
 * The renames of the records a restore from `latest` to `target` crosses, newest first: latest's,
 * then each earlier record's back to (not including) the target. A record history cannot load, or
 * a target history does not list, refuses: the restore would leave values behind silently.
 */
async function crossedRestoreRenames(
  history: Pick<NativeAcceptedProjectHistory, "readHistoryPage" | "loadAcceptedRecord">,
  latest: AcceptedProjectRevisionV3,
  target: AcceptedProjectRevisionV3,
): Promise<readonly (readonly ShapeRename[] | undefined)[]> {
  const crossed: (readonly ShapeRename[] | undefined)[] = [latest.admission.renames];
  let cursor: { readonly observationVersion: number; readonly beforeSequence: number } | undefined;
  do {
    const page = await history.readHistoryPage({
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const entry of page.entries) {
      const selector = entry.annotation.accepted;
      if (selector.acceptedRecordId === target.acceptedRecordId) return crossed;
      if (selector.acceptedRecordId === latest.acceptedRecordId) continue;
      // The admission proof alone: the record's source and assets are not read.
      const loaded = await history.loadAcceptedRecord(selector);
      if (loaded.kind !== "loaded") {
        throw new HistoryStateError(
          "target-mismatch",
          "Restore cannot read the renames of a revision it crosses.",
        );
      }
      crossed.push(loaded.value.admission.renames);
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  throw new HistoryStateError("target-mismatch", "Restore target is not in accepted history.");
}

export async function admitAcceptedRestoreV1(input: {
  readonly host: Pick<ProjectAuthoringHostV2, "authoring" | "recovery">;
  readonly snapshot: ProjectSnapshotV3;
  readonly derivationContext: (
    snapshot: ProjectSnapshotV3,
  ) => ResolvedDerivationContextV1 | Promise<ResolvedDerivationContextV1>;
  readonly loaded: FinalNativeWorkspaceLoadedAcceptedRevisionV1;
  readonly current: AcceptedProjectRevisionV3;
  /** `current`'s retained material; its entity declarations are the shape the restore leaves. */
  readonly latest: FinalNativeWorkspaceLoadedAcceptedRevisionV1;
  /** The dependency files the restored revision records. */
  readonly dependencies: readonly ProjectDependencyFileV1[];
  readonly annotation: RestoreAnnotationV1 | undefined;
  readonly signal: AbortSignal;
  /** Re-proves the workspace precondition; throws when it no longer holds. */
  readonly verifyWorkspace: () => Promise<void>;
  /** The delivery observation of an unchanged restore, which accepts nothing. */
  readonly unchangedDelivery: RestoreDeliveryObservationV1;
  readonly deliver: (accepted: AcceptedProjectRevisionV3) => Promise<RestoreDeliveryObservationV1>;
  /**
   * Runs once the restore is committed, before delivery: a restore that changed dependency state
   * serves it.
   */
  readonly committed?: () => Promise<void>;
  /** `CODE: message` for a held assessment diagnostic. */
  readonly describeDiagnostic: (row: unknown) => string;
  /** The rows of the realized database that do not fit the target; absent, none are read. */
  readonly shapeMisfits?: ProjectShapeMisfitAssessmentV1;
  /** The rename questions of the transition to the target; absent, none are asked. */
  readonly shapeRenames?: ProjectShapeRenameAssessmentV1;
  /** Accepted history, whose records between the target and latest the restore crosses. */
  readonly history?: Pick<NativeAcceptedProjectHistory, "readHistoryPage" | "loadAcceptedRecord">;
}): Promise<RestoreAcceptedResultV1> {
  const { host, snapshot, loaded, current: currentAccepted, annotation, signal } = input;
  const derivationContext = await input.derivationContext(snapshot);
  const source = Object.freeze({ ...loaded.material.source, dependencies: input.dependencies });
  const sourceManifestId = (await buildCanonicalProjectSource(source)).manifest.manifestId;
  if (
    canonicalJson(currentAccepted.admissionConfiguration) ===
      canonicalJson(derivationContext.admissionConfiguration) &&
    currentAccepted.sourceManifestId === sourceManifestId &&
    currentAccepted.projectAssetManifestId === loaded.value.projectAssetManifestId
  ) {
    if (annotation?.confirmation !== undefined) {
      throw new HistoryStateError(
        "stale-observation",
        "Restore no longer needs the supplied confirmation; retry without it.",
      );
    }
    await input.verifyWorkspace();
    return Object.freeze({
      acceptedRevisionId: currentAccepted.acceptedRevisionId,
      acceptedRecordId: currentAccepted.acceptedRecordId,
      head: currentAccepted.head,
      delivery: input.unchangedDelivery,
    });
  }
  const entities = (loaded: FinalNativeWorkspaceLoadedAcceptedRevisionV1) =>
    Object.values(acceptedCollectionProjectionV1(loaded.material.normalized).validators);
  const supplied = annotation?.confirmation;
  // Renames are settled first: the inverses of the crossed records' renames answer
  // their questions, the person answers the rest, and misfits are counted under the result.
  const renaming =
    input.shapeRenames === undefined
      ? NO_SHAPE_RENAMES
      : await input.shapeRenames(
          entities(loaded),
          {
            composed:
              input.history === undefined
                ? []
                : composeRestoreShapeRenames(
                    await crossedRestoreRenames(input.history, currentAccepted, loaded.value),
                  ),
            ...(supplied?.renames === undefined ? {} : { answers: supplied.renames }),
          },
          signal,
        );
  const renames = renaming.renames;
  const answered = Object.keys(renaming.answered).length > 0;
  let misfits: readonly AssessedShapeMisfit[] = [];
  if (renaming.questions.length === 0) {
    // A shape change refused from declarations alone (KST_FIELD_TYPE_CHANGE_UNSUPPORTED, KST_ENTITY_NAME_CASE_CHANGE) refuses here, before
    // anything is recorded: accepted, the restore would become latest while the previous revision
    // keeps serving. The check compares latest's declarations with the restored ones only. An
    // entity removed by the restore is retained at activation. An entity that is retained in the
    // database and redeclared by the restore is not checked here: its rebind row checks run only
    // at activation.
    assertShapeTransitionActivatable(entities(input.latest), entities(loaded), renames);
    // Rows the target's rules reject are confirmed as rules before acceptance,
    // whatever `admission.confirmations` says: the database decides, not the policy.
    misfits =
      input.shapeMisfits === undefined
        ? []
        : await input.shapeMisfits(
            entities(loaded),
            signal,
            ...(renames.length === 0 ? [] : ([renames] as const)),
          );
  }
  let candidate: Parameters<typeof host.authoring.commit>[0] | undefined;
  try {
    const assess = () =>
      host.authoring.assess(
        {
          kind: "project-restore",
          snapshot,
          source,
          assets: loaded.material.assets,
          derivationContext,
          ...(annotation === undefined
            ? {}
            : { metadata: annotation.metadata, restoreProvenance: annotation.restoreProvenance }),
        },
        signal,
      );
    let assessed = await assess();
    // The preparer holds no warm basis for latest (after a restart or a library swap): recover it
    // cold once and assess again, as an agent edit does.
    if (assessed.kind === "cold-required") {
      const recovery = await host.recovery.recoverAccepted(
        { snapshot, derivationContext, reason: assessed.reason },
        signal,
      );
      if (recovery.outcome.kind !== "recovered") {
        const detail =
          "diagnostics" in recovery.outcome
            ? recovery.outcome.diagnostics.map(input.describeDiagnostic).join("; ")
            : "";
        throw new HistoryStateError(
          "target-mismatch",
          `Restore admission ended cold-required (${assessed.reason}); recovery ended ${recovery.outcome.kind}${detail === "" ? "" : `: ${detail}`}; saved files remain unchanged.`,
        );
      }
      assessed = await assess();
    }
    if (assessed.kind !== "ready" && assessed.kind !== "confirmation-required") {
      const detail =
        assessed.kind === "held"
          ? ` at ${assessed.stage}: ${assessed.diagnostics.map(input.describeDiagnostic).join("; ")}`
          : assessed.kind === "cold-required"
            ? ` (${assessed.reason}) after recovery`
            : "";
      throw new HistoryStateError(
        "target-mismatch",
        `Restore admission ended ${assessed.kind}${detail}; saved files remain unchanged.`,
      );
    }
    candidate = assessed.candidate;
    if (
      candidate.occurrence.sourceManifestId !== sourceManifestId ||
      candidate.occurrence.projectAssetManifestId !== loaded.value.projectAssetManifestId
    ) {
      throw new HistoryStateError(
        "target-mismatch",
        "Current admission would change the selected restore bytes.",
      );
    }
    await input.verifyWorkspace();
    let confirmation: Parameters<typeof host.authoring.commit>[1];
    if (
      assessed.kind === "confirmation-required" &&
      candidate.gate.kind !== "confirmation-required"
    ) {
      throw new TypeError("restore candidate does not carry its confirmation assessment");
    }
    const reasons =
      assessed.kind === "confirmation-required" && candidate.gate.kind === "confirmation-required"
        ? candidate.gate.assessment.reasons
        : [];
    const gate = candidate.gate;
    const confirmationId = (rowRulesKey?: string) =>
      hashCanonicalId(
        "restore-confirmation-v1:",
        new TextEncoder().encode(
          JSON.stringify([
            annotation?.operationId ?? null,
            gate.assessment.assessmentId,
            reasons,
            ...(rowRulesKey === undefined ? [] : [rowRulesKey]),
            ...(renames.length === 0 ? [] : [shapeRenamesKey(renames)]),
          ]),
        ),
      );
    if (reasons.length > 0 || misfits.length > 0 || renaming.questions.length > 0) {
      if (annotation?.operationId === undefined) {
        throw new HistoryStateError(
          "target-mismatch",
          "Restore confirmation requires a durable history operation.",
        );
      }
      const exact: RestoreConfirmationV1 = Object.freeze({
        assessmentId: gate.assessment.assessmentId,
        reasons: Object.freeze([...reasons]),
        ...(renaming.questions.length > 0
          ? { renameQuestions: renaming.questions }
          : misfits.length === 0
            ? {}
            : { misfits }),
        ...(answered ? { renames: renaming.answered } : {}),
      });
      // A confirmation the person's channels cannot parse is never produced: the same parser owns its bounds.
      if (misfits.length > 0 || renaming.questions.length > 0) {
        try {
          parseRestoreConfirmationV1(exact);
        } catch (error) {
          throw shapeRowRuleRefusal(
            "confirmation-too-large",
            `${misfits.length} misfits and ${renaming.questions.length} rename questions do not fit one restore confirmation: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      // An answer that settled rename questions is progress, not a rejection, until choices are made.
      const ask = () =>
        Object.freeze({
          kind: "confirmation-required" as const,
          confirmation: exact,
          ...(supplied === undefined || (answered && supplied.choices === undefined)
            ? {}
            : { rejectedConfirmation: true as const }),
        });
      if (renaming.questions.length > 0) return ask();
      // The choices name the misfits the person saw: a changed set asks again.
      if (
        supplied === undefined ||
        supplied.assessmentId !== exact.assessmentId ||
        supplied.reasons.length !== exact.reasons.length ||
        supplied.reasons.some((reason, index) => reason !== exact.reasons[index]) ||
        !choicesAnswerShapeMisfits(misfits, supplied.choices)
      ) {
        return ask();
      }
      const rowRules =
        misfits.length === 0 ? undefined : shapeRowRulesOfChoices(misfits, supplied.choices!);
      confirmation = Object.freeze({
        assessmentId: exact.assessmentId,
        confirmationId: confirmationId(
          rowRules === undefined ? undefined : shapeRowRulesKey(rowRules),
        ),
        ...(rowRules === undefined ? {} : { rowRules }),
        ...(renames.length === 0 ? {} : { renames }),
      });
    } else if (renames.length > 0) {
      // Renames composed or answered are stored in the record even when nothing is asked.
      confirmation = Object.freeze({
        assessmentId: gate.assessment.assessmentId,
        confirmationId: confirmationId(),
        renames,
      });
    } else if (supplied !== undefined && !answered) {
      throw new HistoryStateError(
        "stale-observation",
        "Restore admission no longer requires the supplied confirmation; retry without it.",
      );
    }
    const attempt = await host.authoring.commit(
      candidate,
      confirmation,
      signal,
      annotation?.origin ?? "restore",
    );
    // A held commit (its COMMIT failed, e.g. KST_BROWSER_STORAGE_QUOTA_EXCEEDED quota) refuses with the history's diagnostic.
    if (attempt.kind === "held") {
      const held = heldDiagnostic(
        attempt.diagnostics[0],
        "restore commit failed; nothing was restored",
      );
      throw Object.assign(new Error(held.message), held);
    }
    if (attempt.kind !== "accepted" && attempt.kind !== "held-after-commit") {
      throw new HistoryStateError("target-mismatch", `Restore commit ended ${attempt.kind}.`);
    }
    const committed = attempt.kind === "accepted" ? attempt : attempt.accepted;
    candidate = undefined;
    await input.committed?.();
    await annotation?.beforeDelivery?.();
    const delivery = await input.deliver(committed.accepted);
    const warnings = [
      ...renaming.dropped.map((dropped) => {
        const warning = shapeRenameDroppedWarning(dropped) as Error &
          Omit<HistoryDiagnosticV1, "message">;
        return Object.freeze({
          code: warning.code,
          fault: warning.fault,
          message: warning.message,
          repair: warning.repair,
        });
      }),
      ...(attempt.kind === "held-after-commit"
        ? attempt.diagnostics.map((row) => heldDiagnostic(row))
        : []),
    ];
    return Object.freeze({
      acceptedRevisionId: committed.accepted.acceptedRevisionId,
      acceptedRecordId: committed.accepted.acceptedRecordId,
      head: committed.accepted.head,
      delivery,
      ...(warnings.length === 0 ? {} : { warnings: Object.freeze(warnings) }),
    });
  } finally {
    if (candidate !== undefined) await abandonProjectAuthoringAttemptV1(host.authoring, candidate);
  }
}

/** A held-after-commit diagnostic as a history diagnostic; one without a code is a KST_AUTHORING_COORDINATION_FAILED fault. */
function heldDiagnostic(
  row: unknown,
  fallback = "restore commit held after acceptance",
): HistoryDiagnosticV1 {
  const value = (
    typeof row === "object" && row !== null ? row : {}
  ) as Partial<HistoryDiagnosticV1>;
  return Object.freeze({
    code: typeof value.code === "string" ? value.code : "KST_AUTHORING_COORDINATION_FAILED",
    fault: value.fault === "user" ? "user" : "system",
    message: typeof value.message === "string" ? value.message : fallback,
    repair:
      value.repair ??
      Object.freeze({
        id: "report-system-fault",
        params: Object.freeze({ component: "project-authoring" }),
      }),
  });
}
