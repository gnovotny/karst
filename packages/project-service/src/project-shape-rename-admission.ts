/**
 * Rename questions on saves that have no channel to answer them.
 *
 * Activation does what a record's renames say, and a removed plus an added field without a rename
 * are unrelated: the old one is retained and the new one starts empty. A save that cannot carry
 * answers must therefore not be accepted while a question is open, or a rename would be served as
 * an empty field. Example: the person renames `title` to `name` in `src/app.tsx` and saves; the
 * project database holds `todo` rows; the save is refused with KST_RENAME_ANSWERS_INVALID
 * `unanswered-rename-questions` naming `rename/field/todo/title`, instead of serving `name` empty.
 *
 * The project agent's source target and restore ask the questions and carry the answers; they
 * assess through the undecorated authoring.
 */
import { moduleStatements, type EntityStatement } from "@karst/nf-core";
import { entityStatementFromNorm } from "@karst/nf-transform";
import {
  shapeRenameAnswerRefusal,
  type ShapeRenameAnswerWay,
} from "@karst/app-host/shape-activation";
import {
  abandonProjectAuthoringAttemptV1,
  bindProjectAuthoringAttemptLifecycleV1,
  normalizedSourceFileForDerivedV1,
  type ProjectAuthoring,
} from "@karst/authoring/project-session";
import type { ProjectAuthoringHostV2 } from "./project-authoring-host.js";
import type { ProjectShapeRenameAssessmentV1 } from "./project-shape-misfits.js";

type Candidate = Parameters<ProjectAuthoring["commit"]>[0];

/** The entity declarations a prepared candidate's derived source declares. */
export function preparedCandidateEntities(
  host: Pick<ProjectAuthoringHostV2, "preparedPreviewMaterial">,
  candidate: Candidate,
): readonly EntityStatement[] {
  const handoff = host.preparedPreviewMaterial?.(candidate);
  if (handoff === undefined)
    throw new TypeError(
      "Project candidate has no prepared material to assess database rows against",
    );
  return handoff.facts.derived.files.flatMap((file) =>
    moduleStatements(normalizedSourceFileForDerivedV1(file).nf).flatMap((node) => {
      const entity = entityStatementFromNorm(node);
      return entity === null ? [] : [entity];
    }),
  );
}

/** A coded diagnostic row from a thrown coded error, or a system fault for anything else. */
function diagnosticOf(error: unknown): unknown {
  const row = error as {
    code?: unknown;
    fault?: unknown;
    message?: unknown;
    repair?: unknown;
  } | null;
  if (
    row !== null &&
    typeof row === "object" &&
    typeof row.code === "string" &&
    /^KST_[A-Z0-9_]+$/u.test(row.code)
  ) {
    return Object.freeze({
      code: row.code,
      fault: row.fault,
      message: row.message,
      repair: row.repair,
    });
  }
  return Object.freeze({
    code: "KST_INTERNAL_FAULT",
    fault: "system",
    message: `Rename question assessment failed: ${error instanceof Error ? error.message : String(error)}`,
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ reason: "shape-rename-assessment" }),
    }),
  });
}

/**
 * `host.authoring`, refusing at assessment a candidate that leaves rename questions open: the
 * candidate is released and the assessment ends `refused` at `preparation` with KST_RENAME_ANSWERS_INVALID
 * `unanswered-rename-questions`, whose `questions` names them and `ways` says how to make the
 * change instead. A database read that fails refuses too, coded: an unread database cannot prove
 * that no question is open.
 */
export function refuseUnansweredShapeRenamesV1(input: {
  readonly host: Pick<ProjectAuthoringHostV2, "authoring" | "preparedPreviewMaterial">;
  readonly shapeRenames: ProjectShapeRenameAssessmentV1;
  readonly ways: readonly ShapeRenameAnswerWay[];
}): ProjectAuthoring {
  const delegate = input.host.authoring;
  const authoring = Object.freeze<ProjectAuthoring>({
    ...(delegate.configureOperations === undefined
      ? {}
      : {
          configureOperations: (
            service: Parameters<NonNullable<ProjectAuthoring["configureOperations"]>>[0],
          ) => delegate.configureOperations!(service),
        }),
    async assess(request, signal) {
      const assessed = await delegate.assess(request, signal);
      if (assessed.kind !== "ready" && assessed.kind !== "confirmation-required") return assessed;
      let refusal: unknown;
      try {
        const { questions } = await input.shapeRenames(
          preparedCandidateEntities(input.host, assessed.candidate),
          {},
          signal,
        );
        if (questions.length === 0) return assessed;
        const ids = questions.map((question) => question.id);
        refusal = diagnosticOf(
          shapeRenameAnswerRefusal(
            "unanswered-rename-questions",
            `this save removes and adds names the project database holds, so ${ids.length === 1 ? "it" : "each"} may be a rename ` +
              `(${ids.join(", ")}), and this save cannot answer rename questions. ` +
              (input.ways.includes("agent-declares-renames")
                ? "Revert it and make the change through the project agent, which declares the renames or answers the questions; or "
                : "") +
              "make it unrelated in two saves: remove the old names and save, then add the new ones",
            { questions: ids, ways: input.ways },
          ),
        );
      } catch (error) {
        refusal = diagnosticOf(error);
      }
      await abandonProjectAuthoringAttemptV1(delegate, assessed.candidate);
      return Object.freeze({
        kind: "refused" as const,
        stage: "preparation" as const,
        diagnostics: Object.freeze([refusal]),
        work: assessed.work,
      });
    },
    commit: (candidate, confirmation, signal, origin, revisionMetadata, invocation, overlap) =>
      delegate.commit(
        candidate,
        confirmation,
        signal,
        origin,
        revisionMetadata,
        invocation,
        overlap,
      ),
  });
  bindProjectAuthoringAttemptLifecycleV1(authoring, delegate, (operation) => operation());
  return authoring;
}
