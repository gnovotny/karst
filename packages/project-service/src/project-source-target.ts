/** Standard target adapter over actual project assessment, accepted history and delivery. */
import {
  authenticatedSourceCommentsOf,
  isPortableLogicalPath,
  TemplateFillRequestError,
  type NormProject,
  type ProjectSource,
} from "@karst/nf-transform";
import { isCanonicalProjectModulePath, type EntityStatement } from "@karst/nf-core";
import {
  NO_SHAPE_TRANSITION_READ,
  ownShapeRenames,
  shapeRenamesKey,
  shapeRowRuleRefusal,
  shapeRowRulesKey,
  type AssessedShapeMisfit,
  type ShapeRename,
  type ShapeRenameQuestion,
  type ShapeTransitionAssessment,
} from "@karst/app-host/shape-activation";
import { stampedDateNoticesV1 } from "./stamped-date-notice.js";
import { removedRecordRoutesV1 } from "./record-route-removed-notice.js";
import {
  parseHistoryShapeMisfitChoicesV1,
  parseHistoryShapeRenameAnswersV1,
  type HistoryShapeMisfitChoiceV1,
  type HistoryShapeRenameAnswerV1,
} from "@karst/authoring-surface/project-history-contract";
import {
  parseHistoryShapeMisfitsV1,
  parseHistoryShapeRenameQuestionsV1,
} from "@karst/authoring-surface/project-history-browser";
import type { NfOperationsOutcomeV1 } from "@karst/nf-transform/nf-operations";
import { sourceContentHashSync } from "@karst/nf-transform/project-correspondence";
import { nfBoundedTextV1 } from "@karst/nf-transform/source-lines";
import {
  authoredSiteRoster,
  type CompleteCanonicalProjectSourceV1,
  type ProjectDependencyFileV1,
} from "@karst/atlas";
import {
  catalogRecordResolverOfHistoryV1,
  normalizeProjectSourcesForDerive,
  acceptedSourceAuthorImportableMembership,
  deriveAuthenticatedAuthoredSiteRows,
  type ProjectOperationsServiceV1,
  type ProjectBlueprintFillSpecV1,
  type ProjectTemplateFillSpecV1,
} from "@karst/authoring/program-admission";
import {
  bindProjectChange,
  canonicalProjectChange,
  encodeSourceChangeV1,
  canonicalAssetChangeV1,
  decodeProjectChangeOperationV1,
  encodeAssetChangeV1,
  encodeAdmissionAssessmentV2,
  decodeAdmissionAssessmentV2,
  abandonProjectAuthoringAttemptV1,
  keepProjectAuthoringAttemptV1,
  takeKeptProjectAuthoringAttemptV1,
  type NativeAcceptedProjectHistory,
  type ProjectAuthoring,
  type ProjectSnapshotV3,
  type ResolvedDerivationContextV1,
  type AcceptedProjectRevisionV3,
  type AcceptedCommitOverlapV1,
  type AssetChangeV1,
} from "@karst/authoring/project-session";
import type {
  SourceChangeV1,
  SourceUnitChangeV1,
  GateDiagnostic,
} from "@karst/authoring/project-authoring-wire";
import { fixProjectChangeDiagnostic } from "@karst/authoring/project-authoring-wire";
import {
  captureMilestoneAssignmentV1,
  sameAcceptedProjectRevisionSelectorV2,
  type AcceptedProjectRevisionSelectorV2,
  type RevisionMetadataInputV1,
  type SourceInvocationKeyV1,
} from "@karst/authoring/project-history-metadata";
import { ownCatalogInstanceUpdateQueryV1 } from "@karst/authoring-surface/source-target-contract";
import type {
  SourceTargetCatalogUpdateQueryV1,
  SourceTargetBasisV1,
  SourceTargetTemplateSetEntryV1,
  SourceTargetTemplateResultV1,
  TargetSourceFileV1,
} from "@karst/authoring-surface/source-target-contract";
import { hashCanonicalId } from "@karst/crypto";
import { workCount, workTimed } from "@karst/crypto/work";
import { canonicalJson, exactOwnRecord, type JsonValue } from "./atomic-store.js";
import { preparedCandidateEntities } from "./project-shape-rename-admission.js";
import type { PreviewFocusV1, PreviewReleaseFollowV1 } from "@karst/browser-shell/preview-focus";
import type { ProjectActivityEmit } from "./activity.js";
import type { ProjectAuthoringHostV2 } from "./project-authoring-host.js";
import type { ProspectiveDeliveryV1 } from "./project-authoring-invocation.js";
import {
  UNCHANGED_PREVIEW_SHAPE,
  SourceTargetBasisGoneErrorV1,
  sourceTargetDraftChangesV1,
  type SourceTargetAdapterTemplateQueryV1,
  type SourceTargetAdapterV1,
  type SourceTargetCandidateV1,
  type SourceTargetCarriedConsentV1,
  type SourceTargetPreviewShapeHoldV1,
  type SourceTargetPreviewShapeV1,
  type SourceTargetSaveOutcomeV1,
  type SourceTargetSnapshotV1,
  HELM_PROJECTION_ATTACHMENT,
} from "./source-target-authoring.js";
import { shapeEntitiesDigest } from "./production-host-activation.js";
import { ownPreviewSelectionsV1 } from "./source-target-preview-answers.js";
import {
  choicesAnswerShapeMisfits,
  shapeRowRulesOfChoices,
  type ProjectShapeTransitionAssessmentV1,
} from "./project-shape-misfits.js";

import {
  PlacementRefusal,
  templateOutcome,
  templateSetEntry,
  resolveBatchPlacements,
  verifyInstanceUpdatePlacements,
} from "./program-source-target.js";
import { ownRetainedApplicationBatchV1, type ApplicationBatchV1 } from "./application-write.js";
import {
  enumRenameRowRulesV1,
  enumUnnamedRemovalRefusalV1,
  enumValueRenamesOfV1,
} from "./enum-widening.js";
import { changedModulesV1, writeProjectCatalogRecordsV1 } from "./catalog-record-writes.js";
import {
  refuseCatalogStubCreateV1,
  type ApplicationBatchChainV1,
  type CatalogInstanceUpdateQueryV1,
  type ProjectTemplateFillPortsV1,
  type ProjectTemplateFillerV1,
  type ProgramTemplateFillValueV1,
  type ProgramTemplateCatalogSessionV1,
  type SourceBatchEntryResultV1,
} from "./program-template-fill.js";

const UTF8 = new TextEncoder();
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
type Candidate = Parameters<ProjectAuthoring["commit"]>[0];
/** A refused candidate authoring kept as a call's derivation basis. */
type RefusedBasis = NonNullable<
  Extract<Awaited<ReturnType<ProjectAuthoring["assess"]>>, { readonly kind: "refused" }>["basis"]
>;
type Assessment = Exclude<ReturnType<typeof decodeAdmissionAssessmentV2>, { outcome: "refuse" }>;
export interface ProjectSourceTargetAdapterV1 extends SourceTargetAdapterV1 {
  prepareTemplateFills: NonNullable<SourceTargetAdapterV1["prepareTemplateFills"]>;
  /**
   * Exact owner-issued candidate, available only while its preparation remains live: a prepared
   * plan's, or the `preview` of a kept basis only type errors refused (`typeErrors`).
   */
  preparedCandidate(plan: JsonValue): Candidate | undefined;
  releasePrepared(plan: JsonValue): Promise<void>;
  templateCatalog(
    snapshot: SourceTargetSnapshotV1,
    draft?: readonly TargetSourceFileV1[],
  ): Promise<
    | ProgramTemplateCatalogSessionV1
    | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] }
  >;
}
interface ProjectTargetPlanV1 {
  readonly preparationId: string;
  readonly basis: ProjectSnapshotV3;
  /** Absent only for a held start's repair of the head's source unchanged (`repairsCleanDraft`). */
  readonly changeBase64?: string;
  readonly assessmentBase64: string;
  readonly instanceUpdate?: SourceTargetCatalogUpdateQueryV1;
  /**
   * A batch, retained whole and in order with refs unresolved and its projection facts, so a lost
   * preparation is planned and executed again into the same bytes.
   */
  readonly batch?: ApplicationBatchV1;
  /**
   * Consent recorded before the save. `choices` is present only when the person confirmed through
   * a person channel (possibly with no choices); only then are misfit rows answered.
   * `renames` answers rename questions. `carried`: the person gave these answers during the call's
   * preview; the save applies those that still fit (`selections` binds each `keep-one` and
   * `delete-rows` choice to what its delete selected) and asks again, prefilled, for the rest.
   */
  readonly consent?: {
    readonly assessmentId: `aa2_b3:${string}`;
    readonly confirmationId: string;
    readonly choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
    readonly renames?: RenameAnswers;
    readonly carried?: true;
    readonly selections?: Readonly<Record<string, string>>;
  };
  /** The agent's declared renames, canonical; they answer the questions they settle. */
  readonly renames?: readonly ShapeRename[];
  /**
   * The agent's answers to rename questions, as `accept_draft` gives them; a person's answers
   * in `consent.renames` take precedence for the same question.
   */
  readonly renameAnswers?: RenameAnswers;
}
type MisfitChoices = Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
type RenameAnswers = Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
/** Person choices; an empty record means the person confirmed and chose nothing. */
function ownChoices(value: unknown): MisfitChoices {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
    ? Object.freeze({})
    : parseHistoryShapeMisfitChoicesV1(value);
}
function exactBase64(value: unknown): Uint8Array {
  if (typeof value !== "string") throw new TypeError("project save plan needs canonical bytes");
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value)
    throw new TypeError("project save plan bytes are not canonical");
  return new Uint8Array(bytes);
}
function plan(value: JsonValue): ProjectTargetPlanV1 {
  const row = exactOwnRecord(
    value,
    ["preparationId", "basis", "assessmentBase64"],
    ["changeBase64", "consent", "instanceUpdate", "batch", "renames", "renameAnswers"],
    "project target plan",
  );
  if (
    typeof row.preparationId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(row.preparationId)
  )
    throw new TypeError("project preparation lease is invalid");
  if (row.changeBase64 !== undefined) exactBase64(row.changeBase64);
  exactBase64(row.assessmentBase64);
  let consent: ProjectTargetPlanV1["consent"];
  if (row.consent !== undefined) {
    const owned = exactOwnRecord(
      row.consent,
      ["assessmentId", "confirmationId"],
      ["choices", "renames", "carried", "selections"],
      "project target consent",
    );
    if (
      (owned.carried !== undefined && owned.carried !== true) ||
      (owned.selections !== undefined && owned.carried !== true)
    )
      throw new TypeError("Project target consent carries no preview answers");
    const assessment = decodeAdmissionAssessmentV2(exactBase64(row.assessmentBase64));
    // A person may confirm an assessment the policy allows: misfit rows asked.
    // Rename answers may settle an assessment the policy allows, as may a person's choices.
    if (
      (assessment.outcome !== "confirmation-required" &&
        owned.choices === undefined &&
        owned.renames === undefined) ||
      owned.assessmentId !== assessment.assessmentId ||
      typeof owned.confirmationId !== "string" ||
      owned.confirmationId.length === 0
    )
      throw new TypeError("Project target consent belongs to another assessment");
    consent = {
      assessmentId: assessment.assessmentId,
      confirmationId: owned.confirmationId,
      ...(owned.choices === undefined ? {} : { choices: ownChoices(owned.choices) }),
      ...(owned.renames === undefined
        ? {}
        : { renames: parseHistoryShapeRenameAnswersV1(owned.renames) }),
      ...(owned.carried === true ? { carried: true as const } : {}),
      ...(owned.selections === undefined
        ? {}
        : { selections: ownPreviewSelectionsV1(owned.selections) }),
    };
  }
  if ([row.instanceUpdate, row.batch].filter((retained) => retained !== undefined).length > 1)
    throw new TypeError("project target plan retains one host operation");
  if (
    row.changeBase64 === undefined &&
    (row.instanceUpdate !== undefined || row.batch !== undefined)
  )
    throw new TypeError("project target plan without a change retains no host operation");
  return {
    ...row,
    ...(consent === undefined ? {} : { consent }),
    ...(row.renames === undefined ? {} : { renames: ownShapeRenames(row.renames) }),
    ...(row.renameAnswers === undefined
      ? {}
      : { renameAnswers: parseHistoryShapeRenameAnswersV1(row.renameAnswers) }),
    ...(row.instanceUpdate === undefined
      ? {}
      : {
          instanceUpdate: ownCatalogInstanceUpdateQueryV1(row.instanceUpdate),
        }),
    ...(row.batch === undefined ? {} : { batch: ownRetainedApplicationBatchV1(row.batch) }),
  } as unknown as ProjectTargetPlanV1;
}
function snapshotOf(accepted: AcceptedProjectRevisionV3): ProjectSnapshotV3 {
  return Object.freeze({
    revision: 3,
    accepted: {
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
    },
    head: accepted.head,
    derivationContextId: accepted.derivationAuthority.derivationContextId,
  });
}
function basisOf(accepted: AcceptedProjectRevisionV3): SourceTargetBasisV1 {
  return { kind: "project", snapshot: snapshotOf(accepted) };
}
function assessmentOf(value: ProjectTargetPlanV1): Assessment {
  const assessment = decodeAdmissionAssessmentV2(exactBase64(value.assessmentBase64));
  if (assessment.outcome === "refuse")
    throw new TypeError("project target plan cannot hold a refused assessment");
  return assessment;
}
function failure(message: string, reason = "project-target-authoring"): GateDiagnostic {
  return {
    code: "KST_SOURCE_TARGET_OPERATION_FAILED",
    fault: "system",
    message,
    repair: { id: "report-system-fault", params: { reason } },
  };
}
/**
 * An assessment that ended without diagnostics. A stale one met a head accepted after its basis (an
 * automatic dependency change, another writer's save): the caller rereads, so it is
 * KST_SOURCE_TARGET_STALE. A cold-required one names its cold reason.
 */
function assessmentFailure(
  subject: string,
  assessed: { readonly kind: string; readonly reason?: string },
): GateDiagnostic {
  if (assessed.kind === "stale")
    return {
      code: "KST_SOURCE_TARGET_STALE",
      fault: "user",
      message: `The project basis moved during ${subject.toLowerCase()}; reread before editing`,
      repair: { id: "reread-source-basis", params: { reason: "expected-hash" } },
    };
  return assessed.kind === "cold-required" && assessed.reason !== undefined
    ? failure(`${subject} is cold-required (${assessed.reason})`, assessed.reason)
    : failure(`${subject} is ${assessed.kind}`);
}
/** The diagnostics of an assessment that is neither ready nor awaiting confirmation. */
function unsettledDiagnostics(
  subject: string,
  assessed: Awaited<ReturnType<ProjectAuthoring["assess"]>>,
): readonly GateDiagnostic[] {
  return "diagnostics" in assessed
    ? diagnostics(assessed.diagnostics)
    : assessed.kind === "refused" && "assessment" in assessed
      ? diagnostics(assessed.assessment.assessment.diagnostics)
      : [assessmentFailure(subject, assessed)];
}
/** A coded error as a diagnostic; anything else is a system failure of this save. */
function codedDiagnostic(error: unknown): GateDiagnostic {
  const row = error as {
    code?: unknown;
    fault?: unknown;
    message?: unknown;
    repair?: { id?: unknown; params?: unknown };
  } | null;
  if (
    row !== null &&
    typeof row === "object" &&
    typeof row.code === "string" &&
    /^KST_[A-Z0-9_]+$/u.test(row.code) &&
    (row.fault === "user" || row.fault === "system") &&
    typeof row.repair?.id === "string"
  ) {
    return {
      code: row.code,
      fault: row.fault,
      message: typeof row.message === "string" ? row.message : row.code,
      repair: { id: row.repair.id, params: (row.repair.params ?? {}) as Record<string, unknown> },
    };
  }
  return failure(
    `Project misfit assessment failed: ${error instanceof Error ? error.message : String(error)}`,
  );
}
/** KST_CONFIRMATION_STALE beside a fresh confirmation: the supplied answer did not answer what is asked now. */
function reconfirm(reason: "person-only" | "misfits-changed", message: string): GateDiagnostic {
  return {
    code: "KST_CONFIRMATION_STALE",
    fault: "user",
    message,
    repair: { id: "reconfirm-pending-change", params: { reason } },
  };
}
/** A rename's target name in its scope: an entity name, or a field name within its entity. */
const renameTarget = (kind: "entity" | "field", entity: string | undefined, to: string) =>
  `${kind}\0${kind === "field" ? (entity ?? "") : ""}\0${to}`;
/**
 * The carried rename answers that `resolveShapeRenames` takes without refusing KST_RENAME_ANSWERS_INVALID: the
 * answer's question is asked and offers it, and its target name is neither taken by a settled
 * rename (`renames`) nor chosen by another carried answer (both of those are dropped). Undefined
 * if none.
 */
function offeredRenameAnswers(
  questions: readonly ShapeRenameQuestion[],
  renames: readonly ShapeRename[],
  answers: RenameAnswers,
): RenameAnswers | undefined {
  const taken = new Set(
    renames.map((rename) =>
      renameTarget(rename.kind, rename.kind === "field" ? rename.entity : undefined, rename.to),
    ),
  );
  const fitting = new Map<string, HistoryShapeRenameAnswerV1>();
  const targets = new Map<string, number>();
  const targetOf = (question: ShapeRenameQuestion, answer: HistoryShapeRenameAnswerV1) =>
    answer.action === "rename"
      ? renameTarget(question.kind, question.entity, answer.to)
      : undefined;
  for (const question of questions) {
    const answer = answers[question.id];
    if (
      answer === undefined ||
      !question.options.some(
        (option) =>
          option.action === answer.action &&
          (option.action !== "rename" || (answer.action === "rename" && option.to === answer.to)),
      )
    )
      continue;
    const target = targetOf(question, answer);
    if (target !== undefined && taken.has(target)) continue;
    if (target !== undefined) targets.set(target, (targets.get(target) ?? 0) + 1);
    fitting.set(question.id, answer);
  }
  for (const question of questions) {
    const answer = fitting.get(question.id);
    const target = answer === undefined ? undefined : targetOf(question, answer);
    if (target !== undefined && targets.get(target)! > 1) fitting.delete(question.id);
  }
  return fitting.size === 0 ? undefined : Object.fromEntries(fitting);
}
/**
 * A carried consent's choices against the misfits the save lists, by misfit id. A choice applies
 * when the save offers it, a destructive one whatever the rows now number; a `keep-one` or
 * `delete-rows` also needs the selection listed beside its misfit (the digest of the rows each
 * duplicate group keeps, or the `where` of the delete) to equal the one the answer stored. `applied`
 * when every listed misfit has an applying choice; otherwise what to ask again with: the choices
 * whose action is still offered, and KST_SHAPE_ROW_RULE_INVALID for the first choice no longer offered.
 */
function carriedMisfitChoices(
  misfits: readonly AssessedShapeMisfit[],
  consent: Pick<NonNullable<ProjectTargetPlanV1["consent"]>, "choices" | "selections">,
  selections: Readonly<Record<string, string>> | undefined,
): {
  readonly applied?: MisfitChoices;
  readonly prefilled?: MisfitChoices;
  readonly refusal?: readonly GateDiagnostic[];
} {
  const applied: Record<string, HistoryShapeMisfitChoiceV1> = {};
  const prefilled: Record<string, HistoryShapeMisfitChoiceV1> = {};
  let refusal: GateDiagnostic | undefined;
  for (const misfit of misfits) {
    const choice = consent.choices?.[misfit.id];
    if (choice === undefined) continue;
    if (misfit.options.some((option) => option.action === choice.action))
      prefilled[misfit.id] = choice;
    try {
      shapeRowRulesOfChoices(misfits, { [misfit.id]: choice });
    } catch (error) {
      refusal ??= codedDiagnostic(error);
      continue;
    }
    // A delete's selection must be the one answered: the same misfit id can select other rows
    // (a not-null field that was existing then and is new now deletes every row).
    const selected = selections?.[misfit.id];
    if (
      (choice.action === "keep-one" || choice.action === "delete-rows") &&
      (selected === undefined || consent.selections?.[misfit.id] !== selected)
    )
      continue;
    applied[misfit.id] = choice;
  }
  if (Object.keys(applied).length === misfits.length) return { applied };
  return {
    ...(Object.keys(prefilled).length === 0 ? {} : { prefilled }),
    ...(refusal === undefined ? {} : { refusal: [refusal] }),
  };
}
/** Lines before and after a refused candidate position, and UTF-16 columns kept each side of it. */
const EXCERPT_CONTEXT_LINES = 2;
const EXCERPT_HALF_WIDTH = 120;
/** Excerpted diagnostics per refusal, bounding the result far below its size limit. */
const EXCERPT_DIAGNOSTICS = 3;
/**
 * A refusal located in a filled template candidate gains `candidateExcerpt`, the lines around its
 * position: a refused candidate never lands, so `source_read` cannot show them. Lines split as
 * `candidateLine` counts them. A line longer than the window keeps the columns around the cited
 * column, marked with `…` where it is cut. Only the first located diagnostics are excerpted.
 */
function withCandidateExcerpts(
  refused: readonly GateDiagnostic[],
  change: SourceChangeV1,
): readonly GateDiagnostic[] {
  const sources = new Map<string, Uint8Array>();
  for (const row of change.changes)
    if (row.operation !== "remove-source-unit") sources.set(row.path, row.source);
  let excerpted = 0;
  return refused.map((diagnostic) => {
    if (excerpted === EXCERPT_DIAGNOSTICS) return diagnostic;
    const params = diagnostic.repair?.params;
    const bytes =
      typeof params?.candidateFile === "string" ? sources.get(params.candidateFile) : undefined;
    const line = params?.candidateLine;
    if (bytes === undefined || typeof line !== "number" || !Number.isInteger(line) || line < 1)
      return diagnostic;
    const lines = UTF8_FATAL.decode(bytes).split(/\r\n|[\r\n\u2028\u2029]/u);
    if (line > lines.length) return diagnostic;
    const column = typeof params!.candidateColumn === "number" ? params!.candidateColumn : 1;
    const width = 2 * EXCERPT_HALF_WIDTH;
    const startLine = Math.max(1, line - EXCERPT_CONTEXT_LINES);
    const text = lines
      .slice(startLine - 1, Math.min(lines.length, line + EXCERPT_CONTEXT_LINES))
      .map((row) => {
        if (row.length <= width) return row;
        const from = Math.max(0, Math.min(column - 1 - EXCERPT_HALF_WIDTH, row.length - width));
        return `${from > 0 ? "…" : ""}${row.slice(from, from + width)}${from + width < row.length ? "…" : ""}`;
      })
      .join("\n");
    excerpted += 1;
    return {
      ...diagnostic,
      repair: {
        ...diagnostic.repair!,
        params: { ...params, candidateExcerpt: { startLine, text } },
      },
    };
  });
}
/**
 * A module a verified library fill wrote holds no code of the caller's, and the accepted project
 * had no type error, so a KST_TYPE_ERROR located in one (`libraryPaths`) is the system's to report
 * (KST_TYPE_ERROR_IN_GENERATED_TEMPLATE_CODE). A type error in any other file is the caller's
 * code against the changed project.
 */
function withGeneratedCodeFaults(
  refused: readonly GateDiagnostic[],
  fill: { readonly libraryPaths: readonly string[] },
): readonly GateDiagnostic[] {
  if (fill.libraryPaths.length === 0) return refused;
  const written = new Set(fill.libraryPaths);
  return refused.map((diagnostic) => {
    const params = diagnostic.repair?.params;
    if (
      diagnostic.code !== "KST_TYPE_ERROR" ||
      typeof params?.candidateFile !== "string" ||
      !written.has(params.candidateFile)
    )
      return diagnostic;
    return {
      ...diagnostic,
      code: "KST_TYPE_ERROR_IN_GENERATED_TEMPLATE_CODE",
      fault: "system" as const,
      repair: {
        id: "report-system-fault",
        params: { ...params, reason: "generated-template-code" },
      },
    };
  });
}
/** UTF-8 bytes of generated module text one refusal carries, far below the result's size limit. */
const GENERATED_MODULE_TEXT_BOUND = 24 * 1024;
/**
 * A refusal naming a module the fill creates sends the caller to a path that does not exist, about
 * code it did not write: the message says so, and the first diagnostic naming each module gains its
 * text as `candidateSource`, while the bound lasts. A module the fill replaces stays readable.
 */
function withGeneratedModuleText(
  refused: readonly GateDiagnostic[],
  change: SourceChangeV1,
): readonly GateDiagnostic[] {
  const created = new Map<string, Uint8Array>();
  for (const row of change.changes)
    if (row.operation === "create-source-unit") created.set(row.path, row.source);
  const named = new Set<string>();
  let remaining = GENERATED_MODULE_TEXT_BOUND;
  return refused.map((diagnostic) => {
    const params = diagnostic.repair?.params;
    const path = [params?.candidateFile, params?.module, params?.modulePath, params?.path].find(
      (value): value is string => typeof value === "string" && created.has(value),
    );
    if (path === undefined) return diagnostic;
    const about = `${path} is generated code: this write's template made it from the values you passed, and it was never saved, so source_read cannot show it.`;
    if (named.has(path))
      return {
        ...diagnostic,
        message: `${diagnostic.message} ${about} An earlier diagnostic's candidateSource holds its text.`,
      };
    named.add(path);
    const shown = nfBoundedTextV1(UTF8_FATAL.decode(created.get(path)!), remaining);
    if (shown.text === "")
      return {
        ...diagnostic,
        message: `${diagnostic.message} ${about} Its text did not fit this result.`,
      };
    remaining -= shown.shownBytes;
    const holds = shown.continues
      ? `its first ${shown.shownBytes} of ${shown.utf8Bytes} bytes`
      : "its text";
    return {
      ...diagnostic,
      message: `${diagnostic.message} ${about} repair.params.candidateSource holds ${holds}; to keep the module, create it yourself from that text.`,
      repair: {
        ...diagnostic.repair!,
        params: { ...params, candidateSource: { path, ...shown } },
      },
    };
  });
}
/** A refused fill's diagnostics, with what its candidate adds to them. */
function refusedFillDiagnostics(
  refused: readonly GateDiagnostic[],
  fill: { readonly libraryPaths: readonly string[]; readonly change: SourceChangeV1 },
): readonly GateDiagnostic[] {
  return withGeneratedModuleText(
    withCandidateExcerpts(withGeneratedCodeFaults(refused, fill), fill.change),
    fill.change,
  );
}
function diagnostics(value: unknown): readonly GateDiagnostic[] {
  if (!Array.isArray(value) || value.length === 0)
    return [failure("Project target admission could not settle")];
  return value.map((item) => {
    const row = item as GateDiagnostic & {
      repairId?: string;
      params?: readonly { key: string; value: string }[];
    };
    return {
      code: row.code,
      fault: row.fault,
      message: row.message ?? `Project admission ${row.code}`,
      repair: row.repair ?? {
        id: row.repairId ?? "report-system-fault",
        params: Object.fromEntries(row.params?.map((param) => [param.key, param.value]) ?? []),
      },
    };
  });
}

/** Restore only this exact accepted inspection; source text is never a fallback. */
export async function readProjectAcceptedNormV1(
  input: {
    readonly host: Pick<
      ProjectAuthoringHostV2,
      "acceptedSnapshot" | "acceptedNormProject" | "recovery"
    >;
    readonly derivationContext: (
      snapshot: ProjectSnapshotV3,
    ) => ResolvedDerivationContextV1 | Promise<ResolvedDerivationContextV1>;
  },
  snapshot: ProjectSnapshotV3,
): ReturnType<ProjectTemplateFillPortsV1["acceptedNormProject"]> {
  const current = () => canonicalJson(input.host.acceptedSnapshot()) === canonicalJson(snapshot);
  const refused = (rows: readonly GateDiagnostic[]) => ({
    kind: "refused" as const,
    diagnostics: rows.map((row) => {
      const repair = row.repair ?? {
        id: "report-system-fault",
        params: { reason: "project-target-authoring" },
      };
      return {
        code: row.code,
        fault: row.fault,
        message: row.message,
        repair: {
          id: repair.id,
          params: JSON.parse(JSON.stringify(repair.params)) as Record<string, JsonValue>,
        },
      };
    }),
  });
  const stale = () =>
    refused([
      {
        code: "KST_SOURCE_TARGET_STALE",
        fault: "user",
        message: "The project basis moved; reread before filling",
        repair: { id: "reread-source-basis", params: { reason: "expected-hash" } },
      },
    ]);
  if (!current()) return stale();
  let selected = await input.host.acceptedNormProject(snapshot);
  if (!current() || selected.kind === "stale") return stale();
  if (selected.kind === "cold-required") {
    const context = await input.derivationContext(snapshot);
    if (!current() || context.id !== snapshot.derivationContextId) return stale();
    const recovered = await input.host.recovery.recoverAccepted(
      { snapshot, derivationContext: context, reason: selected.reason },
      new AbortController().signal,
    );
    if (!current()) return stale();
    if (recovered.outcome.kind !== "recovered")
      return refused(
        "diagnostics" in recovered.outcome
          ? diagnostics(recovered.outcome.diagnostics)
          : [failure(`Project accepted inspection recovery is ${recovered.outcome.kind}`)],
      );
    selected = await input.host.acceptedNormProject(snapshot);
  }
  if (!current() || selected.kind === "stale") return stale();
  if (selected.kind === "cold-required")
    return refused([assessmentFailure("Project accepted inspection after recovery", selected)]);
  if (selected.kind !== "available")
    return refused([failure("Project recovery did not restore its exact accepted NF inspection")]);
  if (canonicalJson(selected.snapshot) !== canonicalJson(snapshot)) return stale();
  return { kind: "available", project: selected.project };
}

/**
 * The NF of a draft a catalog call works on, from the retained accepted facts, or null when they do
 * not yield it and the caller normalizes the draft whole. A preparation system fault is an error
 * note: the read's answer stays correct, so the activity output is where the Karst bug shows.
 */
export async function readProjectDraftNormV1(
  input: {
    readonly host: Pick<ProjectAuthoringHostV2, "draftNormProject">;
    readonly derivationContext: (
      snapshot: ProjectSnapshotV3,
    ) => ResolvedDerivationContextV1 | Promise<ResolvedDerivationContextV1>;
    readonly emit: ProjectActivityEmit;
  },
  snapshot: ProjectSnapshotV3,
  accepted: readonly TargetSourceFileV1[],
  draft: readonly TargetSourceFileV1[],
): Promise<NormProject | null> {
  const before = new Map(accepted.map((file) => [file.path, file.source]));
  if (
    draft.length === accepted.length &&
    draft.every((file) => before.get(file.path) === file.source)
  )
    return null;
  // Whole normalization needs no derivation context, so a context this basis cannot resolve (a
  // refused configuration change, a commit that moved it) leaves the draft to it.
  let derivationContext: ResolvedDerivationContextV1;
  try {
    derivationContext = await input.derivationContext(snapshot);
  } catch {
    return null;
  }
  if (derivationContext.id !== snapshot.derivationContextId) return null;
  return input.host.draftNormProject(
    bindProjectChange({ ...sourceChange(accepted, draft), basis: snapshot }, snapshot),
    derivationContext,
    (faults) =>
      input.emit({
        kind: "note",
        component: "draft-read",
        level: "error",
        message: `preparation failed, normalized the draft whole: ${faults
          .map((row) => `${row.code} ${row.message}`)
          .join("; ")}`,
        detail: faults,
      }),
  );
}

function sourceChange(
  beforeFiles: readonly TargetSourceFileV1[],
  afterFiles: readonly TargetSourceFileV1[],
  retainIdentityIntent = false,
): SourceChangeV1 {
  const before = new Map(beforeFiles.map((file) => [file.path, file.source]));
  const after = new Map(afterFiles.map((file) => [file.path, file.source]));
  const changes: SourceUnitChangeV1[] = [];
  for (const [path, source] of after) {
    const previous = before.get(path);
    if (source !== previous)
      changes.push(
        previous === undefined
          ? { operation: "create-source-unit", path, source: UTF8.encode(source) }
          : {
              operation: "replace-source-unit",
              path,
              expectedContentHash: sourceContentHashSync(UTF8.encode(previous)),
              source: UTF8.encode(source),
            },
      );
  }
  for (const [path, source] of before)
    if (!after.has(path))
      changes.push({
        operation: "remove-source-unit",
        path,
        expectedContentHash: sourceContentHashSync(UTF8.encode(source)),
      });
  if (changes.length === 0 && retainIdentityIntent) {
    const unchanged = afterFiles.find((file) => isCanonicalProjectModulePath(file.path));
    if (unchanged !== undefined)
      changes.push({
        operation: "replace-source-unit",
        path: unchanged.path,
        expectedContentHash: sourceContentHashSync(UTF8.encode(unchanged.source)),
        source: UTF8.encode(unchanged.source),
      });
  }
  if (changes.length === 0) throw new TypeError("project template fill has no source changes");
  return { kind: "source-change", version: 1, changes: [changes[0]!, ...changes.slice(1)] };
}

/**
 * The modules an NF outcome wrote only through host-issued fill fragments: every changed module of
 * a `trusted` outcome, and a `direct` outcome's `trustedPaths`, such as a blueprint's page beside
 * the assembly record the same batch writes unchecked. A checked operation may carry caller
 * content (`jsx.content.set`, `collection.field.add`), so a module it wrote is not listed.
 */
function trustedModulePaths(
  outcome: Extract<NfOperationsOutcomeV1, { readonly kind: "applied" }>,
): readonly string[] {
  if (outcome.verification === "trusted") return outcome.changed.map((row) => row.path);
  return outcome.verification === "direct" ? (outcome.trustedPaths ?? []) : [];
}

/**
 * Batch entries whose source changes only add or rewrite library code: catalog creates and
 * updates, and area, member and detach entries, which write only records and markers. Every other
 * entry can leave a type error in code the library did not write: an NF node edit (`jsx.remove`,
 * `jsx.property.remove`, …), a refactor, a collection definition, `area.delete`, and catalog
 * removals, whose mount removal edits the hand-written parent.
 */
const HOST_PLANNED_ENTRY_KINDS: ReadonlySet<string> = new Set([
  "instance.create",
  "instance.update",
  "instance.detach",
  "assembly.create",
  "assembly.update",
  "assembly.detach",
  "area.create",
  "area.update",
  "area.dissolve",
  "member.tag",
  "member.untag",
  "member.move",
]);

/** Installed once by project runtime composition; source adapters cannot replace it. */
export function createProjectOperationsServiceV1(input: {
  readonly templates: ProjectTemplateFillerV1;
  readonly history: Pick<
    NativeAcceptedProjectHistory,
    "loadAcceptedRevision" | "readCatalogRecords" | "writeCatalogRecords"
  >;
}): ProjectOperationsServiceV1 {
  const templates = input.templates;
  return {
    async execute(request, attemptSignal, acceptedNorm) {
      if (attemptSignal.aborted) throw new DOMException("template filling cancelled", "AbortError");
      const loadBefore = async () => {
        const accepted = await input.history.loadAcceptedRevision(request.snapshot.accepted);
        if (
          accepted.kind !== "loaded" ||
          canonicalJson(snapshotOf(accepted.value)) !== canonicalJson(request.snapshot)
        )
          throw new TypeError("project fill service lost its accepted source basis");
        return accepted.material.source.files.map((file) => ({
          path: file.path,
          source: UTF8_FATAL.decode(file.bytes),
        }));
      };
      if (request.batch !== undefined) {
        // The gate's arm owns its input again and plans it here. An operation carrying caller text makes a batch untrusted, so it is not covered; a batch of operand-free removals is `checked`, whose NF the gate keeps without covering it.
        const batch = ownRetainedApplicationBatchV1(request.batch);
        const set = await templates.applyBatch(
          {
            kind: "project",
            snapshot: request.snapshot,
            batch,
            ...(request.chain === undefined
              ? {}
              : { chain: request.chain as ApplicationBatchChainV1 }),
          },
          acceptedNorm,
        );
        if (set.kind === "unchanged")
          return {
            kind: "unchanged",
            ...(set.entries === undefined ? {} : { entries: set.entries }),
          };
        if (set.kind !== "applied")
          return {
            kind: "refused",
            diagnostics: set.diagnostics,
            ...(set.entries === undefined ? {} : { entries: set.entries }),
          };
        if (set.executed.outcome.kind !== "applied")
          throw new TypeError("applied batch has no applied NF result");
        await writeProjectCatalogRecordsV1(input.history, changedModulesV1(set.executed.outcome));
        return {
          kind: "applied",
          change: sourceChange(await loadBefore(), set.files),
          files: set.files,
          outcome: set.executed.outcome,
          modules: set.modules,
          covered: set.covered,
          unqualified: set.unqualified,
          libraryPaths:
            set.createsCovered &&
            !set.unqualified &&
            set.projectTemplates.length === 0 &&
            batch.entries.every((entry) => HOST_PLANNED_ENTRY_KINDS.has(entry.kind))
              ? trustedModulePaths(set.executed.outcome)
              : [],
          ...(set.catalogEvidence === undefined ? {} : { catalogEvidence: set.catalogEvidence }),
          templates: [],
          entries: set.entries,
        };
      }
      const filled =
        request.instanceUpdate === undefined
          ? await templates.applySet(
              { kind: "project", snapshot: request.snapshot, fills: request.fills },
              acceptedNorm,
            )
          : // The source-target adapter retained this query through `ownCatalogInstanceUpdateQueryV1`.
            await templates.applyInstanceUpdate(
              {
                kind: "project",
                snapshot: request.snapshot,
                query: request.instanceUpdate as CatalogInstanceUpdateQueryV1,
              },
              acceptedNorm,
            );
      if (filled.kind === "refused") return { kind: "refused", diagnostics: filled.diagnostics };
      if (filled.kind === "held")
        return {
          kind: "refused",
          diagnostics: filled.missing.map((slot) => ({
            code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
            fault: "user" as const,
            message: `Template slot ${slot} is required`,
            repair: { id: "supply-template-slot", params: { slot } },
          })),
        };
      if (filled.executed.outcome.kind !== "applied")
        throw new TypeError("applied fill has no applied NF result");
      await writeProjectCatalogRecordsV1(input.history, changedModulesV1(filled.executed.outcome));
      return {
        kind: "applied",
        change: sourceChange(
          await loadBefore(),
          filled.files,
          request.instanceUpdate !== undefined,
        ),
        files: filled.files,
        outcome: filled.executed.outcome,
        modules: filled.modules,
        covered: filled.covered,
        unqualified: filled.unqualified,
        libraryPaths:
          filled.covered && !filled.unqualified && filled.projectTemplates.length === 0
            ? trustedModulePaths(filled.executed.outcome)
            : [],
        ...("dropped" in filled && filled.dropped !== undefined ? { dropped: filled.dropped } : {}),
        ...("catalogEvidence" in filled ? { catalogEvidence: filled.catalogEvidence } : {}),
        templates: "fills" in filled ? filled.fills.map(templateOutcome) : [],
      };
    },
  };
}

/**
 * A project target's `draftBatch`: the batch's placements resolved at `observed`, then planned and
 * executed by the template filler on the clean accepted source, its files returned for the working
 * draft and nothing prepared or saved.
 */
export async function draftProjectBatchV1(
  templates: Pick<ProjectTemplateFillerV1, "applyBatch">,
  history: Pick<NativeAcceptedProjectHistory, "readCatalogRecords" | "writeCatalogRecords">,
  given: ApplicationBatchV1,
  observed: SourceTargetSnapshotV1,
): ReturnType<NonNullable<SourceTargetAdapterV1["draftBatch"]>> {
  if (observed.basis.kind !== "project") throw new TypeError("Project batches are unavailable");
  const placed = resolveBatchPlacements(
    ownRetainedApplicationBatchV1(JSON.parse(canonicalJson(given))),
    observed,
  );
  if (placed.kind === "refused") return placed;
  const applied = await templates.applyBatch({
    kind: "project",
    snapshot: observed.basis.snapshot,
    batch: placed.batch,
  });
  if (applied.kind === "applied") {
    await writeProjectCatalogRecordsV1(history, changedModulesV1(applied.executed.outcome));
    return {
      kind: "drafted",
      files: applied.files,
      modules: applied.modules,
      entries: applied.entries,
    };
  }
  if (applied.kind === "unchanged")
    return {
      kind: "unchanged",
      ...(applied.entries === undefined ? {} : { entries: applied.entries }),
    };
  return {
    kind: "refused",
    diagnostics: applied.diagnostics,
    ...(applied.entries === undefined ? {} : { entries: applied.entries }),
  };
}

/**
 * A held history-sourced start's repair: while it stands, a project draft's admission is a repair
 * candidate, its complete source (basis files with the draft's changes) assessed as a
 * `project-upgrade` successor of the head under the session context.
 */
export interface ProjectSourceHeldRepairV1 {
  /** The hold (KST_STARTUP_UPGRADE_HELD): every other project write answers it. */
  readonly hold: unknown;
  /** The session context, which the head's own context is not. */
  readonly derivationContext: (snapshot: ProjectSnapshotV3) => Promise<ResolvedDerivationContextV1>;
  /**
   * The dependency files the session installed when they are not the head's (it kept a dependency
   * change no revision records): the candidate records them.
   */
  readonly dependencies: () => readonly ProjectDependencyFileV1[] | undefined;
  /**
   * The hold is a configuration change alone: the head's facts are recovered, and the upgrade
   * keeps the facts it is admitted with for the next save, as a start's configuration upgrade does.
   */
  readonly startupConfiguration?: true;
  /** Assesses and commits the candidate; it refuses rename questions (`separate-saves`). */
  readonly authoring: ProjectAuthoring;
  /**
   * The candidate committed: the start resumes on it. Resolves once the start lifted the hold or
   * ended without lifting it; the start serves the revision, so the save delivers nothing itself.
   */
  committed(accepted: AcceptedProjectRevisionV3): Promise<void>;
}

/** A source change applied to complete accepted source, canonical (UTF-8 byte path order). */
function changedCompleteSource(
  source: CompleteCanonicalProjectSourceV1,
  change: SourceChangeV1,
): CompleteCanonicalProjectSourceV1 {
  const files = new Map(source.files.map((file) => [file.path, file] as const));
  for (const operation of change.changes) {
    if (operation.operation === "remove-source-unit") files.delete(operation.path);
    else
      files.set(
        operation.path,
        Object.freeze({
          path: operation.path,
          kind: operation.path.endsWith(".css") ? ("stylesheet" as const) : ("module" as const),
          bytes: operation.source,
        }),
      );
  }
  return Object.freeze({
    ...source,
    files: Object.freeze(
      [...files.values()].sort((left, right) =>
        Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)),
      ),
    ),
  });
}

export function createProjectSourceTargetAdapterV1(input: {
  readonly host: ProjectAuthoringHostV2;
  /** A held history-sourced start's repair, while one stands. */
  readonly heldRepair?: () => ProjectSourceHeldRepairV1 | undefined;
  readonly history: Pick<
    NativeAcceptedProjectHistory,
    | "accepted"
    | "loadAcceptedRevision"
    | "lookupInvocation"
    | "lookupRevisionInvocation"
    | "loadAuthoredSiteRoster"
    | "readCatalogRecords"
    | "writeCatalogRecords"
    | "readDefaultMilestoneId"
  >;
  readonly derivationContext: (
    snapshot: ProjectSnapshotV3,
  ) => ResolvedDerivationContextV1 | Promise<ResolvedDerivationContextV1>;
  /**
   * Existing source projection/application/served delivery owner. A save starts it once history
   * has built the revision, with `prospective`: the delivery starts history's write when it would
   * wait for its host, and nothing names the revision before that write lands. It calls `serving`
   * once browsers are served the revision, before its tail (host activation-row acknowledgement,
   * `completeDelivery`) settles. `follow`: the saving
   * call and where its change shows, for the revision's release.
   */
  readonly deliver: (
    accepted: AcceptedProjectRevisionV3,
    serving: () => void,
    prospective?: ProspectiveDeliveryV1,
    follow?: PreviewReleaseFollowV1,
  ) => Promise<unknown>;
  /**
   * Where a save's change shows (`saveFocusOfV1`), read from its prepared candidate before the
   * commit, for a save a call makes; a throw or undefined gives its release's `follow` no focus.
   */
  readonly saveFocus?: (candidate: Candidate) => PreviewFocusV1 | undefined;
  readonly normalize?: (files: ProjectSource) => Promise<NormProject>;
  readonly templates?: ProjectTemplateFillerV1;
  /** The project's configured entry module (`karst.config.json` `entry`), which snapshots carry. */
  readonly entryModule: string;
  readonly observeTemplateGate?: (receipt: {
    readonly elapsedMs: number;
    readonly skippedChecks: {
      readonly normalization: readonly string[];
      readonly moduleTypeChecks: readonly string[];
    };
    readonly work?: Candidate["work"];
  }) => void;
  /**
   * The rename questions of a candidate and, once none is open, the rows of the project
   * database its declarations would not fit, assessed before every commit; absent, no rows are
   * read and nothing is asked.
   */
  readonly shapeTransition?: ProjectShapeTransitionAssessmentV1;
}): ProjectSourceTargetAdapterV1 {
  const target = Object.freeze({ kind: "project" as const });
  /**
   * Live candidates by their plan's `preparationId`, which every plan made from the preparation
   * (declared, consented) keeps: each reaches the one candidate.
   */
  const live = new Map<string, Candidate>();
  /**
   * Refused candidates kept as a call's derivation basis, by plan id. One only type errors refused
   * also reaches a preview through its `preview` candidate (`previewed`); nothing saves it.
   */
  const bases = new Map<string, RefusedBasis>();
  const preparationOf = (value: JsonValue) =>
    (value as { readonly preparationId?: string } | null)?.preparationId ?? "";
  const heldOf = (value: JsonValue | undefined) =>
    value === undefined
      ? undefined
      : (live.get(preparationOf(value)) ?? bases.get(preparationOf(value)));
  /** The candidate a preview of `value` reads: a live one, or a kept basis's `preview`. */
  const previewed = (value: JsonValue): Candidate | undefined =>
    live.get(preparationOf(value)) ?? bases.get(preparationOf(value))?.preview;
  const signal = (): AbortSignal => new AbortController().signal;
  /** An assessment, after a cold recovery of its exact basis when the first one requires it. */
  async function assess(
    basis: ProjectSnapshotV3,
    request: Extract<
      Parameters<ProjectAuthoring["assess"]>[0],
      { kind: "project-source" | "project-operations" }
    >,
  ): Promise<Awaited<ReturnType<ProjectAuthoring["assess"]>>> {
    type Work = Awaited<ReturnType<ProjectAuthoring["assess"]>>["work"];
    const noWork: Work = {
      nativeInput: [],
      preparation: [],
      history: [],
      gate: [],
      settlement: [],
      stylePublication: [],
      deliveryPublication: [],
    };
    /**
     * Undefined while `basis` is the accepted head under `request`'s context. A head accepted since
     * (an automatic dependency change, another writer's save) is `stale`, which the caller reads as
     * KST_SOURCE_TARGET_STALE; no head, or another context at this head, is a held host fault.
     */
    const moved = (when: string, work: Work = noWork) => {
      const current = input.host.acceptedSnapshot();
      if (current !== null && canonicalJson(current) !== canonicalJson(basis))
        return { kind: "stale" as const, stage: "basis" as const, work };
      return current === null || request.derivationContext.id !== basis.derivationContextId
        ? {
            kind: "held" as const,
            stage: "basis" as const,
            diagnostics: [
              failure(`Project target has no accepted head or another derivation context ${when}`),
            ],
            work,
          }
        : undefined;
    };
    const before = moved("before assessment");
    if (before !== undefined) return before;
    const attemptSignal = signal();
    const assessed = await input.host.authoring.assess(request, attemptSignal);
    if (assessed.kind !== "cold-required") return assessed;
    const beforeRecovery = moved("before recovery", assessed.work);
    if (beforeRecovery !== undefined) return beforeRecovery;
    workCount("project-service.source-target.recoveries");
    const recovery = await input.host.recovery.recoverAccepted(
      {
        snapshot: basis,
        derivationContext: request.derivationContext,
        reason: assessed.reason,
      },
      attemptSignal,
    );
    if (recovery.outcome.kind !== "recovered") {
      return {
        kind: "held",
        stage: "basis",
        work: assessed.work,
        diagnostics:
          "diagnostics" in recovery.outcome
            ? recovery.outcome.diagnostics
            : [failure(`Project target recovery is ${recovery.outcome.kind}`)],
      };
    }
    const afterRecovery = moved("after recovery", assessed.work);
    if (afterRecovery !== undefined) return afterRecovery;
    // Cold recovery restores this exact accepted basis; it never retries an initial held result.
    return input.host.authoring.assess(request, attemptSignal);
  }
  /**
   * A held start's repair candidate: the basis's complete source with `change` applied (absent:
   * unchanged), assessed as the head's `project-upgrade` successor under the session context. A
   * head that moved is stale.
   */
  async function assessRepair(
    repair: ProjectSourceHeldRepairV1,
    basis: ProjectSnapshotV3,
    change: SourceChangeV1 | undefined,
  ): Promise<Awaited<ReturnType<ProjectAuthoring["assess"]>>> {
    if (canonicalJson(input.host.acceptedSnapshot()) !== canonicalJson(basis))
      return {
        kind: "stale",
        stage: "basis",
        work: {
          nativeInput: [],
          preparation: [],
          history: [],
          gate: [],
          settlement: [],
          stylePublication: [],
          deliveryPublication: [],
        },
      };
    const { loaded } = await loadSelected(basis);
    const installed = repair.dependencies();
    const source =
      installed === undefined
        ? loaded.material.source
        : Object.freeze({ ...loaded.material.source, dependencies: installed });
    return repair.authoring.assess(
      {
        kind: "project-upgrade",
        snapshot: basis,
        source: change === undefined ? source : changedCompleteSource(source, change),
        assets: loaded.material.assets,
        derivationContext: await repair.derivationContext(basis),
        ...(repair.startupConfiguration === true ? { startupConfiguration: true as const } : {}),
      },
      signal(),
    );
  }
  async function release(value: JsonValue): Promise<void> {
    const key = preparationOf(value);
    const candidate = heldOf(value);
    if (candidate === undefined) return;
    live.delete(key);
    bases.delete(key);
    const released = await abandonProjectAuthoringAttemptV1(input.host.authoring, candidate);
    if (released.kind === "held")
      throw Object.assign(
        new Error("Project candidate disposal is held"),
        diagnostics(released.diagnostics)[0],
      );
  }
  /** The accepted revision `selected` names and its source files. */
  async function loadSelected(selected: ProjectSnapshotV3) {
    workCount("project-service.source-target.basis-reads");
    const loaded = await input.history.loadAcceptedRevision(selected.accepted);
    if (loaded.kind !== "loaded")
      throw Object.assign(new Error("Project source target is unavailable"), loaded.diagnostics[0]);
    if (canonicalJson(snapshotOf(loaded.value)) !== canonicalJson(selected))
      throw new TypeError("project source target loaded another snapshot");
    const files = loaded.material.source.files.map((file) => ({
      path: file.path,
      source: UTF8_FATAL.decode(file.bytes),
    }));
    return { loaded, files };
  }
  async function snapshot(basis?: SourceTargetBasisV1): Promise<SourceTargetSnapshotV1> {
    if (basis !== undefined && basis.kind !== "project")
      throw new TypeError("project target cannot read a program basis");
    const selected = basis?.snapshot ?? input.host.acceptedSnapshot();
    if (selected === null) throw new TypeError("project source target has no accepted snapshot");
    const { loaded, files } = await loadSelected(selected);
    const context = files.filter((file) => isCanonicalProjectModulePath(file.path));
    const previewExecution = {
      admissionConfiguration: loaded.value.admissionConfiguration,
      programProfile: null,
    };
    const publicPaths = loaded.material.assets.assets.flatMap((asset) =>
      asset.path.startsWith("public/") ? [asset.path] : [],
    );
    const withRoster = (
      current: Extract<
        Awaited<ReturnType<typeof input.host.acceptedAuthoredSiteRoster>>,
        { readonly kind: "available" }
      >,
    ): SourceTargetSnapshotV1 => ({
      target,
      basis: { kind: "project", snapshot: selected },
      files,
      context,
      roster: current.roster,
      comments: current.sourceComments,
      ...(current.filePages === undefined ? {} : { filePages: current.filePages }),
      publicPaths,
      norm: current.project,
      entryModule: input.entryModule,
      previewExecution,
      ...(input.host.installedPackageTypes === undefined
        ? {}
        : { packageTypes: input.host.installedPackageTypes }),
    });
    let current = await input.host.acceptedAuthoredSiteRoster(selected);
    // A held start's head cannot be recovered in its own context, which is not installed: it is
    // rebuilt from source, as a past revision is.
    if (
      current.kind !== "available" &&
      input.heldRepair?.() === undefined &&
      canonicalJson(input.host.acceptedSnapshot()) === canonicalJson(selected)
    ) {
      // The current head restores its accepted inspection (and with it the file pages); only a past revision is rebuilt from source.
      const recovered = await readProjectAcceptedNormV1(input, selected);
      if (recovered.kind === "refused")
        throw Object.assign(
          new Error("Project source target recovery refused"),
          recovered.diagnostics[0],
        );
      current = await input.host.acceptedAuthoredSiteRoster(selected);
      if (current.kind !== "available")
        throw new TypeError(
          "project source target recovery did not restore its accepted authored-site facts",
        );
    }
    if (current.kind === "available") return withRoster(current);
    const retained = await input.history.loadAuthoredSiteRoster(
      loaded.value.authoredSites.rosterId,
    );
    if (retained.kind !== "loaded")
      throw new TypeError("historical project target lacks its accepted authored-site roster");
    const norm =
      input.normalize === undefined
        ? await normalizeProjectSourcesForDerive(context, {
            catalogRecords: catalogRecordResolverOfHistoryV1(input.history),
            authorImportableMembership: acceptedSourceAuthorImportableMembership(),
            nodeBuiltinImports: "admitted",
          })
        : await input.normalize(context);
    const roster = authoredSiteRoster({
      revision: 1,
      head: selected.head,
      rows: deriveAuthenticatedAuthoredSiteRows(norm),
    });
    if (roster.rosterId !== retained.roster.rosterId)
      throw new TypeError(
        "historical project source evidence does not reproduce its accepted roster",
      );
    const comments = norm.files.map((file) => {
      const table = authenticatedSourceCommentsOf(file);
      if (table === null)
        throw new TypeError("historical project target lacks authenticated comments");
      return table;
    });
    return {
      target,
      basis: { kind: "project", snapshot: selected },
      files,
      context,
      roster,
      comments,
      publicPaths,
      norm,
      entryModule: input.entryModule,
      previewExecution,
    };
  }
  /** The collection declarations the candidate would accept. */
  const candidateEntities = (candidate: Candidate): readonly EntityStatement[] =>
    preparedCandidateEntities(input.host, candidate);
  function changeOf(value: ProjectTargetPlanV1) {
    if (value.changeBase64 === undefined)
      throw new TypeError("project save plan holds no change outside a held start's repair");
    return canonicalProjectChange({
      ...decodeProjectChangeOperationV1(exactBase64(value.changeBase64)),
      basis: value.basis,
    });
  }
  function preparedAssessment(
    basis: ProjectSnapshotV3,
    assessed: Awaited<ReturnType<ProjectAuthoring["assess"]>>,
    /** Absent: a held start's repair of the head's source unchanged. */
    change: SourceChangeV1 | AssetChangeV1 | undefined,
    retained: Pick<ProjectTargetPlanV1, "instanceUpdate" | "batch"> = {},
  ) {
    const planOf = (
      preparationId: string,
      assessment: Candidate["gate"]["assessment"],
    ): JsonValue => {
      const data: ProjectTargetPlanV1 = {
        preparationId,
        basis,
        ...retained,
        ...(change === undefined
          ? {}
          : {
              changeBase64: Buffer.from(
                change.kind === "asset-change"
                  ? encodeAssetChangeV1(change)
                  : encodeSourceChangeV1(change),
              ).toString("base64"),
            }),
        assessmentBase64: Buffer.from(encodeAdmissionAssessmentV2(assessment)).toString("base64"),
      };
      return JSON.parse(canonicalJson(data)) as JsonValue;
    };
    if (assessed.kind !== "ready" && assessed.kind !== "confirmation-required") {
      const diagnostics = unsettledDiagnostics("Project target preparation", assessed);
      const kept = assessed.kind === "refused" && "basis" in assessed ? assessed.basis : undefined;
      if (kept === undefined) return { kind: "refused" as const, diagnostics };
      // A step's refused candidate kept as its derivation basis (`keepRefused`): a plan of its id.
      const preparationId = globalThis.crypto.randomUUID();
      bases.set(preparationId, kept);
      if (kept.preview === undefined)
        return { kind: "refused" as const, diagnostics, basis: { preparationId } };
      // Only type errors refused it: a plan of its gate assessment, which a preview reads as a
      // prepared plan; its save prepares again and refuses.
      return {
        kind: "refused" as const,
        diagnostics,
        basis: planOf(preparationId, kept.preview.gate.assessment),
        typeErrors: diagnostics,
      };
    }
    const plan = planOf(globalThis.crypto.randomUUID(), assessed.candidate.gate.assessment);
    live.set(preparationOf(plan), assessed.candidate);
    return { kind: "prepared" as const, plan };
  }
  function confirmationForPlan(value: JsonValue) {
    const assessment = assessmentOf(plan(value));
    return assessment.outcome === "confirmation-required"
      ? { assessmentId: assessment.assessmentId, reasons: assessment.reasons }
      : null;
  }
  const adapter: ProjectSourceTargetAdapterV1 = {
    snapshot,
    async basisFiles(basis: SourceTargetBasisV1) {
      if (basis.kind !== "project")
        throw new TypeError("project target cannot read a program basis");
      try {
        return (await loadSelected(basis.snapshot)).files;
      } catch (error) {
        // Only history's own word that the revision is gone is a definite absence. Its
        // `corrupt-closure` is also how it reports an unclassified read error, so it is not.
        const reason = (error as { readonly repair?: { readonly params?: { reason?: unknown } } })
          .repair?.params?.reason;
        if (
          (error as { readonly code?: unknown }).code === "KST_HISTORY_INTEGRITY_FAILED" &&
          (reason === "history-gap" || reason === "missing-closure")
        )
          throw new SourceTargetBasisGoneErrorV1(
            `Project basis revision is not in accepted history (${reason})`,
            { cause: error },
          );
        throw error;
      }
    },
    allowsWrite: (path: string) =>
      !path.startsWith("karst-programs/") &&
      isPortableLogicalPath(path) &&
      ((path.endsWith(".css") && !path.endsWith(".module.css")) ||
        isCanonicalProjectModulePath(path)),
    // The project has no persistence or heads to report and never ends.
    heads: async () => null,
    ended: async () => null,
    repairsCleanDraft: () => input.heldRepair?.() !== undefined,
    async prepare(candidate: SourceTargetCandidateV1, basis?: JsonValue, keepRefused?: true) {
      if (candidate.target.kind !== "project" || candidate.basis.kind !== "project")
        throw new TypeError("project preparation belongs to another source owner");
      // The caller's read of this basis and its changes against it, or one read and a full diff.
      const given =
        candidate.observed !== undefined &&
        canonicalJson(candidate.observed.snapshot.basis) === canonicalJson(candidate.basis)
          ? candidate.observed
          : undefined;
      const observed = given?.snapshot ?? (await snapshot(candidate.basis));
      const before = new Map(observed.files.map((file) => [file.path, file.source]));
      const after = given?.changes ?? sourceTargetDraftChangesV1(observed.files, candidate.files);
      const changes: SourceUnitChangeV1[] = [];
      const removed = new Set<string>();
      // Writes in path order, then removals in basis order.
      for (const { path, source } of after) {
        if (source === null) {
          removed.add(path);
          continue;
        }
        const previous = before.get(path);
        changes.push(
          previous === undefined
            ? { operation: "create-source-unit", path, source: UTF8.encode(source) }
            : {
                operation: "replace-source-unit",
                path,
                expectedContentHash: sourceContentHashSync(UTF8.encode(previous)),
                source: UTF8.encode(source),
              },
        );
      }
      if (removed.size > 0)
        for (const [path, source] of before)
          if (removed.has(path))
            changes.push({
              operation: "remove-source-unit",
              path,
              expectedContentHash: sourceContentHashSync(UTF8.encode(source)),
            });
      // A held start's repair: no chained basis or kept refusal, since each needs recovered facts.
      // Its candidate may be the head's source unchanged (`repairsCleanDraft`).
      const repair = input.heldRepair?.();
      if (changes.length === 0) {
        if (repair === undefined)
          throw new TypeError("project target preparation received no pending change");
        return preparedAssessment(
          candidate.basis.snapshot,
          await assessRepair(repair, candidate.basis.snapshot, undefined),
          undefined,
        );
      }
      const change: SourceChangeV1 = {
        kind: "source-change",
        version: 1,
        changes: [changes[0]!, ...changes.slice(1)],
        ...(candidate.sourceChange?.originMaps === undefined
          ? {}
          : { originMaps: candidate.sourceChange.originMaps }),
      };
      if (repair !== undefined)
        return preparedAssessment(
          candidate.basis.snapshot,
          await assessRepair(repair, candidate.basis.snapshot, change),
          change,
        );
      const bound = canonicalProjectChange({ ...change, basis: candidate.basis.snapshot });
      const derivationBasis = heldOf(basis);
      const assessed = await assess(candidate.basis.snapshot, {
        kind: "project-source",
        change: bound,
        derivationContext: await input.derivationContext(candidate.basis.snapshot),
        ...(derivationBasis === undefined ? {} : { derivationBasis }),
        ...(keepRefused === undefined ? {} : { keepRefused }),
      });
      return preparedAssessment(candidate.basis.snapshot, assessed, change);
    },
    async prepareAsset(path: string, bytes: Uint8Array, observed: SourceTargetSnapshotV1) {
      if (observed.basis.kind !== "project")
        throw new TypeError("project asset preparation needs a project basis");
      const basis = observed.basis.snapshot;
      let change: AssetChangeV1;
      try {
        change = canonicalAssetChangeV1({ kind: "asset-change", version: 1, path, bytes });
      } catch (error) {
        return {
          kind: "refused" as const,
          diagnostics: [
            fixProjectChangeDiagnostic({
              reason: error instanceof Error ? error.message : String(error),
              path,
            }),
          ],
        };
      }
      const assessed = await assess(basis, {
        kind: "project-source",
        change: canonicalProjectChange({ ...change, basis }),
        derivationContext: await input.derivationContext(basis),
      });
      if (assessed.kind === "unchanged") return { kind: "unchanged" as const };
      return preparedAssessment(basis, assessed, change);
    },
    async prepareTemplateFills(
      fills: readonly SourceTargetTemplateSetEntryV1[],
      observed: SourceTargetSnapshotV1,
      {
        draft,
        tool,
      }: {
        readonly draft?: readonly TargetSourceFileV1[];
        readonly tool: "application_write" | "catalog-instance-create-set";
      },
    ) {
      if (observed.basis.kind !== "project" || input.templates === undefined)
        throw new TypeError("Project template filling is unavailable");
      try {
        refuseCatalogStubCreateV1(() => input.templates!.libraryTemplates(), fills);
        const entries: (ProjectTemplateFillSpecV1 | ProjectBlueprintFillSpecV1)[] = [];
        for (const request of fills)
          entries.push(
            templateSetEntry(
              request,
              observed,
              draft === undefined
                ? undefined
                : new Map(draft.map((file) => [file.path, file.source])),
            ) as ProjectTemplateFillSpecV1 | ProjectBlueprintFillSpecV1,
          );
        if (draft === undefined) {
          const start = performance.now();
          const assessed = await assess(observed.basis.snapshot, {
            kind: "project-operations",
            fill: { snapshot: observed.basis.snapshot, fills: entries },
            derivationContext: await input.derivationContext(observed.basis.snapshot),
          });
          const result = assessed.templateFill;
          if (result === undefined)
            return {
              kind: "refused",
              diagnostics:
                "diagnostics" in assessed
                  ? diagnostics(assessed.diagnostics)
                  : [assessmentFailure("Project template assessment", assessed)],
            };
          const prepared = preparedAssessment(observed.basis.snapshot, assessed, result.change);
          input.observeTemplateGate?.({
            elapsedMs: performance.now() - start,
            skippedChecks: result.skippedChecks,
            ...(prepared.kind === "prepared"
              ? { work: adapter.preparedCandidate(prepared.plan)?.work }
              : {}),
          });
          return prepared.kind === "refused"
            ? {
                ...prepared,
                diagnostics: refusedFillDiagnostics(prepared.diagnostics, result),
              }
            : {
                ...prepared,
                templates: result.templates.map((row) => ({
                  ...row,
                  skippedChecks: result.skippedChecks,
                })),
                modules: result.modules,
              };
        }
        const filled = await input.templates.applySet({
          kind: "project",
          snapshot: observed.basis.snapshot,
          source: draft,
          fills: entries,
        });
        if (filled.kind === "refused") return { kind: "refused", diagnostics: filled.diagnostics };
        if (filled.kind === "held")
          return {
            kind: "refused",
            diagnostics: filled.missing.map((slot) => ({
              code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
              fault: "user" as const,
              message: `Template slot ${slot} is required`,
              repair: { id: "supply-template-slot", params: { slot } },
            })),
          };
        await writeProjectCatalogRecordsV1(
          input.history,
          changedModulesV1(filled.executed.outcome),
        );
        const templates = filled.fills.map(templateOutcome);
        return { kind: "drafted", files: filled.files, templates, modules: filled.modules };
      } catch (error) {
        if (error instanceof PlacementRefusal)
          return { kind: "refused", diagnostics: [error.diagnostic] };
        if (error instanceof TemplateFillRequestError)
          return {
            kind: "refused",
            diagnostics: [
              {
                code: "KST_SOURCE_REQUEST_INVALID",
                fault: "user",
                message: error.message,
                repair: {
                  id: "fix-source-request",
                  params: { component: tool, reason: "request-shape" },
                },
              },
            ],
          };
        throw error;
      }
    },
    async prepareInstanceUpdate(query, observed) {
      if (observed.basis.kind !== "project" || input.templates === undefined)
        throw new TypeError("Project catalog updates are unavailable");
      // Prepare from the canonical retained query so lost-lease replay prints literal fills identically.
      const retainedQuery = ownCatalogInstanceUpdateQueryV1(JSON.parse(canonicalJson(query)));
      const misplaced = verifyInstanceUpdatePlacements(retainedQuery, observed);
      if (misplaced.length > 0) return { kind: "refused", diagnostics: misplaced };
      const assessed = await assess(observed.basis.snapshot, {
        kind: "project-operations",
        fill: { snapshot: observed.basis.snapshot, instanceUpdate: retainedQuery },
        derivationContext: await input.derivationContext(observed.basis.snapshot),
      });
      const result = assessed.templateFill;
      if (result === undefined)
        return {
          kind: "refused",
          diagnostics:
            "diagnostics" in assessed
              ? diagnostics(assessed.diagnostics)
              : [assessmentFailure("Project catalog update assessment", assessed)],
        };
      const prepared = preparedAssessment(observed.basis.snapshot, assessed, result.change, {
        instanceUpdate: retainedQuery,
      });
      if (prepared.kind === "refused")
        return {
          ...prepared,
          diagnostics: refusedFillDiagnostics(prepared.diagnostics, result),
        };
      return {
        ...prepared,
        modules: result.modules,
        ...(result.dropped === undefined ? {} : { dropped: result.dropped }),
      };
    },
    async prepareBatch(given, observed, chain, basis, keepRefused) {
      if (observed.basis.kind !== "project" || input.templates === undefined)
        throw new TypeError("Project batches are unavailable");
      // Prepare from the canonical retained batch, as a lost-lease replay will.
      const placed = resolveBatchPlacements(
        ownRetainedApplicationBatchV1(JSON.parse(canonicalJson(given))),
        observed,
      );
      if (placed.kind === "refused") return placed;
      const batch = placed.batch;
      const derivationBasis = heldOf(basis);
      const assessed = await assess(observed.basis.snapshot, {
        kind: "project-operations",
        fill: {
          snapshot: observed.basis.snapshot,
          batch,
          ...(chain === undefined ? {} : { chain }),
        },
        derivationContext: await input.derivationContext(observed.basis.snapshot),
        ...(derivationBasis === undefined ? {} : { derivationBasis }),
        ...(keepRefused === undefined ? {} : { keepRefused }),
      });
      if (assessed.kind === "unchanged")
        return {
          kind: "unchanged",
          ...(assessed.entries === undefined
            ? {}
            : { entries: assessed.entries as SourceBatchEntryResultV1[] }),
        };
      const result = assessed.templateFill;
      if (result === undefined)
        return {
          kind: "refused",
          diagnostics:
            "diagnostics" in assessed
              ? diagnostics(assessed.diagnostics)
              : [assessmentFailure("Project batch assessment", assessed)],
          ...("entries" in assessed && assessed.entries !== undefined
            ? { entries: assessed.entries }
            : {}),
        };
      if (result.entries === undefined)
        throw new TypeError("Project batch assessment reports no entry outcomes");
      const prepared = preparedAssessment(observed.basis.snapshot, assessed, result.change, {
        batch,
      });
      if (prepared.kind === "refused") {
        try {
          // A refactor is its batch's only entry, and its new module holds the caller's own code.
          const rows = batch.entries.some((entry) => entry.kind === "nf-refactor")
            ? withCandidateExcerpts(prepared.diagnostics, result.change)
            : refusedFillDiagnostics(prepared.diagnostics, result);
          // `typeErrors` are the same rows the write reports; its kept plan paints, with the
          // modules it wrote. The plan's rewrites stay the write's: its result notes them.
          const rewrites = (result.entries as SourceBatchEntryResultV1[]).flatMap(
            (row) => row.rewrites ?? [],
          );
          return {
            ...prepared,
            diagnostics: rows,
            ...(prepared.typeErrors === undefined
              ? {}
              : { typeErrors: rows, modules: result.modules }),
            ...(rewrites.length === 0 ? {} : { rewrites }),
          };
        } catch (error) {
          // A kept basis is the caller's only once returned.
          if (prepared.basis !== undefined) await release(prepared.basis);
          throw error;
        }
      }
      return {
        ...prepared,
        modules: result.modules,
        entries: result.entries as SourceBatchEntryResultV1[],
        // One assessment produces the skipped checks; a batch that created nothing and kept no
        // NF has no use for them.
        ...(result.skippedChecks.normalization.length > 0 ||
        result.entries.some((row) => (row as SourceBatchEntryResultV1).covered !== undefined)
          ? { skippedChecks: result.skippedChecks }
          : {}),
      };
    },
    async draftBatch(given, observed) {
      if (input.templates === undefined) throw new TypeError("Project batches are unavailable");
      return draftProjectBatchV1(input.templates, input.history, given, observed);
    },
    async templateCatalog(observed: SourceTargetSnapshotV1, draft?: readonly TargetSourceFileV1[]) {
      if (observed.basis.kind !== "project" || input.templates === undefined)
        throw new TypeError("Project templates are unavailable");
      return input.templates.catalog({
        kind: "project",
        snapshot: observed.basis.snapshot,
        ...(draft === undefined ? {} : { source: draft }),
      });
    },
    // Without catalog templates the projection reads no catalog inputs.
    ...(input.templates === undefined
      ? {}
      : {
          async applicationCatalog(observed: SourceTargetSnapshotV1) {
            const catalog = await adapter.templateCatalog(observed);
            if ("kind" in catalog)
              return { kind: "refused" as const, diagnostics: catalog.diagnostics };
            const owned = catalog.ownedDeclarations();
            const listed = catalog.instances({ kind: "list" }),
              assemblies = catalog.instances({ kind: "assembly-list" });
            for (const read of [owned, listed, assemblies])
              if (read.kind === "refused")
                return { kind: "refused" as const, diagnostics: read.diagnostics };
            if (
              owned.kind !== "owned" ||
              listed.kind !== "listed" ||
              assemblies.kind !== "assemblies"
            ) {
              throw new TypeError("the catalog session answered a list with another result");
            }
            return {
              kind: "available" as const,
              catalog: {
                owned: owned.declarations,
                instances: listed.instances,
                assemblies: assemblies.assemblies,
              },
            };
          },
        }),
    async instances(query, observed, draft) {
      const catalog = await adapter.templateCatalog(observed, draft);
      if ("kind" in catalog) return { kind: "refused", diagnostics: catalog.diagnostics };
      const result = catalog.instances(query);
      if (result.kind !== "planned") return result;
      // A marker change or removal returns text that may name rewritten records.
      const { nf, ...planned } = result;
      await writeProjectCatalogRecordsV1(input.history, nf);
      return planned;
    },
    async templates(
      query: SourceTargetAdapterTemplateQueryV1,
      observed: SourceTargetSnapshotV1,
      draft?: readonly TargetSourceFileV1[],
    ): Promise<SourceTargetTemplateResultV1> {
      const catalog = await adapter.templateCatalog(observed, draft);
      if ("kind" in catalog) return { kind: "refused", diagnostics: catalog.diagnostics };
      const result =
        query.kind === "list"
          ? catalog.list()
          : query.kind === "read-blueprint"
            ? await catalog.readBlueprint(query.blueprint, query.params)
            : catalog.read(
                query.template,
                query.fills as Readonly<Record<string, ProgramTemplateFillValueV1>>,
              );
      if (result.kind === "refused") return { kind: "refused", diagnostics: result.diagnostics };
      if (result.kind === "listed")
        return {
          kind: "listed",
          templates: result.templates,
          blueprints: result.blueprints,
          diagnostics: result.diagnostics,
        };
      if (result.kind === "blueprint")
        return {
          kind: "blueprint",
          blueprint: result.blueprint,
          description: result.description,
          params: result.params,
          parts: result.parts,
          targets: result.targets,
          diagnostics: result.diagnostics,
        };
      return {
        kind: "read",
        template: result.template,
        description: result.description,
        slots: result.slots,
        diagnostics: result.diagnostics,
        ...(result.collection === undefined ? {} : { collection: result.collection }),
        ...(result.page === undefined ? {} : { page: result.page }),
      };
    },
    async save(
      value: JsonValue,
      options?: {
        readonly metadata?: RevisionMetadataInputV1;
        readonly invocation?: SourceInvocationKeyV1;
      },
    ): Promise<SourceTargetSaveOutcomeV1> {
      const metadata = options?.metadata;
      const owned = plan(value);
      const assessment = assessmentOf(owned);
      const reasons: readonly string[] =
        assessment.outcome === "confirmation-required" ? assessment.reasons : [];
      const operationId = hashCanonicalId("ati1_b3:", UTF8.encode(canonicalJson(value)));
      // Without a database read, the policy alone asks, before any candidate is rebuilt.
      if (
        input.shapeTransition === undefined &&
        reasons.length > 0 &&
        owned.consent === undefined
      ) {
        await release(value);
        return {
          kind: "confirmation-required",
          confirmation: { operationId, assessmentId: assessment.assessmentId, reasons },
        };
      }
      const repair = input.heldRepair?.();
      let candidate = live.get(preparationOf(value));
      if (candidate === undefined) {
        // A held start admits only source changes, or the head's source unchanged (a plan with no
        // change), as its repair candidates.
        const repairing =
          repair !== undefined && owned.batch === undefined && owned.instanceUpdate === undefined;
        const repairChange =
          repairing && owned.changeBase64 !== undefined ? changeOf(owned) : undefined;
        const repairSource =
          repairChange !== undefined && "changes" in repairChange ? repairChange : undefined;
        if (repair !== undefined && (!repairing || repairChange !== repairSource))
          return { kind: "refused", diagnostics: [codedDiagnostic(repair.hold)] };
        const assessed =
          repair !== undefined
            ? await assessRepair(repair, owned.basis, repairSource)
            : await (async () => {
                const common = { derivationContext: await input.derivationContext(owned.basis) };
                return assess(
                  owned.basis,
                  owned.batch !== undefined
                    ? {
                        kind: "project-operations",
                        fill: { snapshot: owned.basis, batch: owned.batch },
                        ...common,
                      }
                    : owned.instanceUpdate === undefined
                      ? { kind: "project-source", change: changeOf(owned), ...common }
                      : {
                          kind: "project-operations",
                          fill: { snapshot: owned.basis, instanceUpdate: owned.instanceUpdate },
                          ...common,
                        },
                );
              })();
        if (assessed.kind !== "ready" && assessed.kind !== "confirmation-required") {
          return {
            kind: "refused",
            diagnostics: unsettledDiagnostics("Retained project save assessment", assessed),
          };
        }
        if (
          Buffer.from(encodeAdmissionAssessmentV2(assessed.candidate.gate.assessment)).toString(
            "base64",
          ) !== owned.assessmentBase64
        ) {
          await abandonProjectAuthoringAttemptV1(input.host.authoring, assessed.candidate);
          return {
            kind: "refused",
            diagnostics: [
              failure("Retained project save no longer has the same exact admission assessment"),
            ],
          };
        }
        candidate = assessed.candidate;
      }
      live.set(preparationOf(value), candidate);
      const consent = owned.consent;
      // Renames are settled first: the agent's declarations and the answers given
      // settle their questions; while any is unanswered, only the rename questions are asked.
      // Rows the candidate's declarations reject are then counted under the settled renames, in
      // the same database read, and confirmed as rules before acceptance, whatever the policy
      // says. They are read fresh at every attempt.
      let { renaming, misfits } = NO_SHAPE_TRANSITION_READ;
      let selections: Readonly<Record<string, string>> | undefined;
      let stamped: ShapeTransitionAssessment["stamped"];
      let renameDiagnostics: readonly GateDiagnostic[] | undefined;
      if (input.shapeTransition !== undefined) {
        const settle = (answers: RenameAnswers | undefined) =>
          input.shapeTransition!(
            candidateEntities(candidate!),
            {
              ...(owned.renames === undefined ? {} : { declared: owned.renames }),
              ...(answers === undefined ? {} : { answers }),
              ...(consent?.choices === undefined ? {} : { choices: consent.choices }),
            },
            signal(),
          );
        try {
          const answers =
            owned.renameAnswers === undefined && consent?.renames === undefined
              ? undefined
              : { ...owned.renameAnswers, ...consent?.renames };
          try {
            if (consent?.carried === true && consent.renames !== undefined) {
              // Carried answers are settled in passes: the questions asked without them, then
              // only the carried answers each pass asks and can take, so one that no longer fits
              // does not drop the rest (KST_RENAME_ANSWERS_INVALID). A collection's answer can list its fields'
              // questions, which the next pass takes.
              const carriedRenames = consent.renames;
              let read = (await settle(owned.renameAnswers)) ?? NO_SHAPE_TRANSITION_READ;
              let taken: RenameAnswers = {};
              for (;;) {
                const fitting = offeredRenameAnswers(
                  read.renaming.questions.filter((question) => !Object.hasOwn(taken, question.id)),
                  read.renaming.renames,
                  carriedRenames,
                );
                if (fitting === undefined) break;
                taken = { ...taken, ...fitting };
                read =
                  (await settle({ ...owned.renameAnswers, ...taken })) ?? NO_SHAPE_TRANSITION_READ;
              }
              ({ renaming, misfits, selections, stamped } = read);
            } else {
              ({ renaming, misfits, selections, stamped } =
                (await settle(answers)) ?? NO_SHAPE_TRANSITION_READ);
            }
          } catch (error) {
            // Answers that cannot be taken (KST_RENAME_ANSWERS_INVALID) ask again, with the refusal beside the questions.
            if ((error as { code?: unknown } | null)?.code !== "KST_RENAME_ANSWERS_INVALID")
              throw error;
            renameDiagnostics = [codedDiagnostic(error)];
            ({ renaming, misfits, selections, stamped } =
              (await settle(undefined)) ?? NO_SHAPE_TRANSITION_READ);
          }
          // A confirmation its channels cannot carry is never produced: the same parser owns its bounds.
          if (renaming.questions.length > 0) {
            try {
              parseHistoryShapeRenameQuestionsV1(renaming.questions);
            } catch (error) {
              throw shapeRowRuleRefusal(
                "confirmation-too-large",
                `${renaming.questions.length} rename questions do not fit one confirmation: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
          if (misfits.length > 0) {
            try {
              parseHistoryShapeMisfitsV1(misfits);
            } catch (error) {
              throw shapeRowRuleRefusal(
                "confirmation-too-large",
                `${misfits.length} misfits do not fit one confirmation: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        } catch (error) {
          await release(value);
          return { kind: "refused", diagnostics: [codedDiagnostic(error)] };
        }
      }
      const renames = renaming.renames;
      const answeredRenames =
        Object.keys(renaming.answered).length === 0 ? undefined : renaming.answered;
      if (renaming.questions.length > 0) {
        await release(value);
        return {
          kind: "confirmation-required",
          confirmation: {
            operationId,
            assessmentId: assessment.assessmentId,
            reasons,
            renameQuestions: renaming.questions,
            ...(answeredRenames === undefined ? {} : { renames: answeredRenames }),
          },
          ...(renameDiagnostics === undefined ? {} : { diagnostics: renameDiagnostics }),
        };
      }
      let confirmation: Parameters<ProjectAuthoring["commit"]>[1];
      const renamesKey = renames.length === 0 ? [] : [shapeRenamesKey(renames)];
      // The rows holding a value a field add renames take its new name unasked; the person
      // answers the other misfits.
      const assessedMisfits = misfits;
      const declared = enumRenameRowRulesV1(
        assessedMisfits,
        owned.batch === undefined ? [] : enumValueRenamesOfV1(owned.batch.entries),
      );
      misfits = declared.asked;
      // A value a field add left out unnamed is removed only while no record holds it.
      let unnamed =
        owned.batch === undefined
          ? undefined
          : enumUnnamedRemovalRefusalV1(misfits, owned.batch.entries);
      if (unnamed !== undefined) {
        // The refusal pairs left-out values with new ones, as planning does, by the basis's
        // declared values.
        const catalog = await input.templates?.catalog({ kind: "project", snapshot: owned.basis });
        const read = catalog === undefined || "kind" in catalog ? undefined : catalog.collections();
        unnamed = enumUnnamedRemovalRefusalV1(
          misfits,
          owned.batch!.entries,
          (collection, field) => {
            if (read?.kind !== "collections") return undefined;
            const fields = read.collections.find((row) => row.name === collection)?.fields;
            const descriptor =
              fields === undefined || fields === "unreadable"
                ? undefined
                : fields.find((row) => row.name === field)?.descriptor;
            return descriptor?.type === "enum" ? descriptor.values : undefined;
          },
        )!;
        await release(value);
        return { kind: "refused", diagnostics: [unnamed] };
      }
      if (reasons.length > 0 || misfits.length > 0) {
        const asked = {
          operationId,
          assessmentId: assessment.assessmentId,
          reasons,
          ...(misfits.length === 0 ? {} : { misfits }),
          ...(answeredRenames === undefined ? {} : { renames: answeredRenames }),
        };
        const ask = async (
          diagnostics?: readonly GateDiagnostic[],
          prefilledChoices?: MisfitChoices,
        ): Promise<SourceTargetSaveOutcomeV1> => {
          await release(value);
          return {
            kind: "confirmation-required",
            confirmation: {
              ...asked,
              ...(prefilledChoices === undefined ? {} : { prefilledChoices }),
            },
            ...(diagnostics === undefined ? {} : { diagnostics }),
          };
        };
        if (consent === undefined) return ask();
        let choices = consent.choices;
        if (consent.carried === true && misfits.length > 0) {
          // The person's choices during the preview, by misfit id: each applies while the save
          // still offers it, a destructive one whatever the rows now number, and a `keep-one`
          // while each duplicate group keeps the row it kept then. Otherwise the save asks again,
          // with the choices whose action is still offered filled in.
          const carriedChoices = carriedMisfitChoices(misfits, consent, selections);
          if (carriedChoices.applied === undefined)
            return ask(carriedChoices.refusal, carriedChoices.prefilled);
          choices = carriedChoices.applied;
        } else {
          // An agent relays approval of policy reasons; misfit rows are the person's to answer.
          if (misfits.length > 0 && choices === undefined) {
            return ask([
              reconfirm(
                "person-only",
                "This confirmation lists database rows the change does not fit; only the person answers it, in Studio or with karst confirm",
              ),
            ]);
          }
          // A person who chose nothing is shown the misfits; choices for another set ask again, marked.
          if (misfits.length > 0 && Object.keys(choices!).length === 0) return ask();
          if (misfits.length > 0 && !choicesAnswerShapeMisfits(misfits, choices)) {
            return ask([
              reconfirm(
                "misfits-changed",
                "The rows that do not fit changed since the choices were made; choose again for the misfits listed now",
              ),
            ]);
          }
        }
        let rowRules: ReturnType<typeof shapeRowRulesOfChoices> | undefined;
        // A choice the assessment does not offer (a blocked delete, a duplicating value) asks again with KST_SHAPE_ROW_RULE_INVALID.
        try {
          const chosen = { ...declared.rules, ...(misfits.length === 0 ? {} : choices) };
          rowRules =
            Object.keys(chosen).length === 0
              ? undefined
              : shapeRowRulesOfChoices(assessedMisfits, chosen);
        } catch (error) {
          return ask([codedDiagnostic(error)]);
        }
        confirmation =
          reasons.length === 0 && rowRules === undefined && renames.length === 0
            ? undefined
            : Object.freeze({
                assessmentId: assessment.assessmentId,
                confirmationId:
                  rowRules === undefined && renames.length === 0
                    ? consent.confirmationId
                    : hashCanonicalId(
                        "source-target-confirmation-v1:",
                        UTF8.encode(
                          JSON.stringify([
                            consent.confirmationId,
                            assessment.assessmentId,
                            reasons,
                            ...(rowRules === undefined ? [] : [shapeRowRulesKey(rowRules)]),
                            ...renamesKey,
                          ]),
                        ),
                      ),
                ...(rowRules === undefined ? {} : { rowRules }),
                ...(renames.length === 0 ? {} : { renames }),
              });
      } else if (renames.length > 0 || Object.keys(declared.rules).length > 0) {
        // Declared or answered renames, and the rules a field add's value renames give, are
        // stored in the record even when nothing else is asked.
        const rowRules =
          Object.keys(declared.rules).length === 0
            ? undefined
            : shapeRowRulesOfChoices(assessedMisfits, declared.rules);
        confirmation = Object.freeze({
          assessmentId: assessment.assessmentId,
          confirmationId: hashCanonicalId(
            "source-target-confirmation-v1:",
            UTF8.encode(
              JSON.stringify([
                operationId,
                assessment.assessmentId,
                ...(rowRules === undefined ? [] : [shapeRowRulesKey(rowRules)]),
                ...renamesKey,
              ]),
            ),
          ),
          ...(rowRules === undefined ? {} : { rowRules }),
          ...(renames.length === 0 ? {} : { renames }),
        });
      }
      // Read while the candidate's preparation is retained; it never changes the save.
      // A call's save names the call on its release, with its focus when it has one.
      let follow: PreviewReleaseFollowV1 | undefined;
      if (options?.invocation !== undefined) {
        const callId = options.invocation.invocationId;
        let focus: PreviewFocusV1 | undefined;
        try {
          focus = input.saveFocus?.(candidate);
        } catch {
          // No focus: the release still names the call.
        }
        follow = focus === undefined ? { callId } : { callId, focus };
      }
      // Reply at `serving`, or when delivery settles without serving. The tail keeps running;
      // its outcome is recorded by the delivery owner (status, activity), never by this reply.
      // The next commit through the gated host waits for that tail (`AnsweredDeliveriesV1`).
      let served!: () => void;
      const serving = new Promise<void>((resolve) => {
        served = resolve;
      });
      let delivering: Promise<void> | undefined;
      // The delivery starts once history has built the revision, while its write waits: the
      // write runs when the delivery would wait for its host (`ProspectiveDeliveryV1`), and the
      // commit returns after it. A write that does not land leaves the delivery nothing to serve.
      const overlap: AcceptedCommitOverlapV1 = {
        prospective: (value) => {
          let start!: () => void;
          const write = new Promise<void>((resolve) => {
            start = resolve;
          });
          const prospective: ProspectiveDeliveryV1 = Object.freeze({
            material: value.material,
            durable: value.durable,
            start: () => start(),
          });
          delivering = (async () => {
            try {
              await (follow === undefined
                ? input.deliver(value.accepted, served, prospective)
                : input.deliver(value.accepted, served, prospective, follow));
            } catch {
              /* Saved source remains saved; runtime delivery has its own owner/status. */
            } finally {
              start();
            }
          })();
          return write;
        },
      };
      // The record routes the candidate's image drops while it still lists their collections,
      // read from both images' native rows while the candidate's handoff is held.
      // The decode warms the rows the candidate's delivery reads (`clientRootNativeRowsV1`).
      const material = input.host.preparedPreviewMaterial?.(candidate);
      const accepted = material?.acceptedFacts;
      const recordRoutesRemoved =
        material === undefined || accepted === undefined
          ? []
          : workTimed("project-service.source-target.record-routes", () =>
              removedRecordRoutesV1(
                accepted.ownerOutputs.server.artifact,
                material.facts.ownerOutputs.server.artifact,
              ),
            );
      const committed = await (async () => {
        try {
          // A held start's repair commits through its own authoring, with no prospective
          // delivery: the start serves the upgrade once it recovered it.
          return await (repair?.authoring ?? input.host.authoring).commit(
            candidate,
            confirmation,
            signal(),
            // Helm's projection writes share one attachment; every other save is an agent's call.
            options?.invocation?.attachment === HELM_PROJECTION_ATTACHMENT ? "studio" : "agent",
            metadata,
            options?.invocation,
            ...(repair === undefined ? [overlap] : []),
          );
        } finally {
          await release(value);
        }
      })();
      if (committed.kind === "accepted" || committed.kind === "held-after-commit") {
        const accepted = (committed.kind === "accepted" ? committed : committed.accepted).accepted;
        // A commit held after acceptance is never reported as a clean save: its
        // diagnostics ride on every outcome, and a confirmed save becomes uncertain.
        const held =
          committed.kind === "held-after-commit" ? diagnostics(committed.diagnostics) : [];
        const report = (outcome: SourceTargetSaveOutcomeV1): SourceTargetSaveOutcomeV1 =>
          held.length === 0
            ? outcome
            : outcome.kind === "saved"
              ? { kind: "uncertain", diagnostics: held }
              : { ...outcome, diagnostics: [...(outcome.diagnostics ?? []), ...held] };
        // The commit returned after its COMMIT: the revision is stored, so the answer comes from
        // it, with no read after it. A commit that built no prospective revision delivers now.
        delivering ??= (async () => {
          try {
            // The start resumes on a held repair's commit and serves it; the save answers once
            // the hold lifted, or the start ended without lifting it.
            if (repair !== undefined) return await repair.committed(accepted);
            // Only a call's save passes a follow.
            await (follow === undefined
              ? input.deliver(accepted, served)
              : input.deliver(accepted, served, undefined, follow));
          } catch {
            /* Saved source remains saved; runtime delivery has its own owner/status. */
          }
        })();
        await Promise.race([serving, delivering]);
        // The assessment's KST_OFF_TOKEN_COLOR rows: `settle` notes the classes this save added.
        const offToken = assessment.diagnostics.filter((row) => row.code === "KST_OFF_TOKEN_COLOR");
        // A stamp rule the save added leaves the records it read without a date.
        const notices = stamped === undefined ? [] : stampedDateNoticesV1(stamped);
        return report({
          kind: "saved",
          basis: basisOf(accepted),
          ...(offToken.length === 0 ? {} : { assessed: diagnostics(offToken) }),
          ...(notices.length === 0 ? {} : { notices }),
          ...(recordRoutesRemoved.length === 0 ? {} : { recordRoutesRemoved }),
        });
      }
      return "diagnostics" in committed
        ? { kind: "refused", diagnostics: diagnostics(committed.diagnostics) }
        : { kind: "refused", diagnostics: [assessmentFailure("Project target commit", committed)] };
    },
    async lookupInvocation(invocationId: string) {
      const found = input.history.lookupInvocation(invocationId);
      if (found.kind === "absent") return found;
      if (found.kind === "held")
        return { kind: "uncertain" as const, diagnostics: diagnostics(found.diagnostics) };
      return { kind: "saved" as const, basis: basisOf(found.accepted), key: found.key };
    },
    async savesSince(from: SourceTargetBasisV1, attachment: string) {
      const head = input.history.accepted();
      if (from.kind !== "project" || head === null) return null;
      let at: AcceptedProjectRevisionSelectorV2 = {
        acceptedRevisionId: head.acceptedRevisionId,
        acceptedRecordId: head.acceptedRecordId,
      };
      // Each step one indexed read; a chain of a conversation's own saves is short.
      for (let saves = 0; saves < 10_000; saves += 1) {
        if (sameAcceptedProjectRevisionSelectorV2(at, from.snapshot.accepted)) return saves;
        const found = input.history.lookupRevisionInvocation(at);
        if (found.kind !== "committed" || found.key.attachment !== attachment) return null;
        if (found.previous === null) return null;
        at = found.previous;
      }
      return null;
    },
    preparedCandidate: previewed,
    releasePrepared: release,
    keepPrepared(value: JsonValue, preempted: () => void) {
      const key = preparationOf(value);
      const candidate = heldOf(value);
      return (
        candidate !== undefined &&
        keepProjectAuthoringAttemptV1(input.host.authoring, candidate, () => {
          // Released by the preempting operation; nothing here may release it again.
          if (live.get(key) === candidate) live.delete(key);
          if (bases.get(key) === candidate) bases.delete(key);
          preempted();
        })
      );
    },
    async captureMetadata(metadata: RevisionMetadataInputV1 | undefined) {
      return captureMilestoneAssignmentV1(
        metadata ?? {},
        await input.history.readDefaultMilestoneId(),
      );
    },
    takeKept(value: JsonValue) {
      const candidate = live.get(preparationOf(value));
      return (
        candidate !== undefined &&
        takeKeptProjectAuthoringAttemptV1(input.host.authoring, candidate)
      );
    },
    /**
     * Read-only, as the save assesses: the plan's declared renames and answers with the call's.
     * Previewable with the settled renames and the call's choices as rules once no rename question
     * is open and every listed misfit has a choice its save would apply (a `keep-one` or
     * `delete-rows` only while the selection stored with it is the one listed now); otherwise
     * held. A failed read holds (`shape-refused`, with an uncoded error as its `fault`) and is not
     * memoized.
     */
    async previewShape(value, given, memo) {
      if (input.shapeTransition === undefined) return UNCHANGED_PREVIEW_SHAPE;
      const owned = plan(value);
      const candidate = previewed(value);
      if (candidate === undefined)
        throw new TypeError("Project preview has no live owner-issued preparation");
      const target = candidateEntities(candidate);
      const answers =
        owned.renameAnswers === undefined && given.answers === undefined
          ? undefined
          : { ...owned.renameAnswers, ...given.answers };
      const key = canonicalJson({
        entities: shapeEntitiesDigest(target),
        renames: owned.renames ?? [],
        answers: answers ?? {},
        choices: given.choices ?? {},
        selections: given.selections ?? {},
      } as unknown as JsonValue);
      const memoized = memo?.get(key);
      if (memoized !== undefined) return memoized;
      const held = (
        reason: SourceTargetPreviewShapeHoldV1,
        rows: Pick<
          Extract<SourceTargetPreviewShapeV1, { kind: "held" }>,
          "renameQuestions" | "misfits" | "selections" | "fault"
        > = { renameQuestions: [], misfits: [] },
      ): SourceTargetPreviewShapeV1 => Object.freeze({ kind: "held", reason, ...rows });
      let shape: SourceTargetPreviewShapeV1;
      try {
        const read = await input.shapeTransition(
          target,
          {
            ...(owned.renames === undefined ? {} : { declared: owned.renames }),
            ...(answers === undefined ? {} : { answers }),
            ...(given.choices === undefined ? {} : { choices: given.choices }),
            preview: true,
          },
          signal(),
        );
        // A field add's value renames answer their misfits, as at the save; the choices the save
        // would apply are every other listed misfit's, or none.
        const declared = enumRenameRowRulesV1(
          read?.misfits ?? [],
          owned.batch === undefined ? [] : enumValueRenamesOfV1(owned.batch.entries),
        );
        const applied =
          read === null || declared.asked.length === 0
            ? undefined
            : carriedMisfitChoices(
                declared.asked,
                {
                  ...(given.choices === undefined ? {} : { choices: given.choices }),
                  ...(given.selections === undefined ? {} : { selections: given.selections }),
                },
                read.selections,
              ).applied;
        const chosen = { ...declared.rules, ...applied };
        // Records holding a value a field add left out unnamed refuse the save
        // (`enumUnnamedRemovalRefusalV1`): the preview holds, asks the person nothing and, as a
        // refused read, is not memoized.
        if (
          read !== null &&
          owned.batch !== undefined &&
          enumUnnamedRemovalRefusalV1(declared.asked, owned.batch.entries) !== undefined
        )
          return held("shape-refused");
        shape =
          read === null
            ? UNCHANGED_PREVIEW_SHAPE
            : read.renaming.questions.length > 0
              ? held("shape-question", { renameQuestions: read.renaming.questions, misfits: [] })
              : declared.asked.length > 0 && applied === undefined
                ? held("shape-misfit", {
                    renameQuestions: [],
                    misfits: declared.asked,
                    ...(read.selections === undefined ? {} : { selections: read.selections }),
                  })
                : Object.freeze({
                    kind: "previewable",
                    renames: read.renaming.renames,
                    rowRules:
                      Object.keys(chosen).length === 0
                        ? []
                        : shapeRowRulesOfChoices(read.misfits, chosen),
                  });
      } catch (error) {
        // A retype is decided by the declarations; anything else (busy, archive missing) may pass.
        // An uncoded error is a fault: the hold carries it to the coordinator's log.
        const code = (error as { code?: unknown } | null)?.code;
        if (code !== "KST_FIELD_TYPE_CHANGE_UNSUPPORTED")
          return held("shape-refused", {
            renameQuestions: [],
            misfits: [],
            ...(typeof code === "string" ? {} : { fault: error }),
          });
        shape = held("shape-retype");
      }
      memo?.set(key, shape);
      return shape;
    },
    async describePrepared(value: JsonValue) {
      const candidate = live.get(preparationOf(value));
      if (candidate === undefined)
        throw new TypeError("Project preview has no live owner-issued preparation");
      const facts = await input.host.previewFacts(candidate);
      return {
        files: facts.after.map((file) => ({
          path: file.path,
          source: UTF8_FATAL.decode(file.bytes),
        })),
        assessment: JSON.parse(canonicalJson(candidate.gate.assessment)) as JsonValue,
        ...(facts.impact === undefined
          ? {}
          : { impact: JSON.parse(canonicalJson(facts.impact)) as JsonValue }),
        confirmation: facts.confirmation,
        diagnostics: facts.diagnostics,
      };
    },
    confirmationForPlan,
    // The live candidate's assessment is the plan's (the plan encodes it, and a re-prepared save
    // candidate is checked against it), so its subjects are the plan's reasons'.
    confirmationCoverage(value: JsonValue) {
      const confirmation = confirmationForPlan(value);
      const candidate = previewed(value);
      if (confirmation === null || candidate === undefined) return undefined;
      const subjects = input.host.admissionReasonSubjects(candidate);
      return subjects === undefined ? undefined : Object.freeze({ ...confirmation, subjects });
    },
    confirmationPlan(
      value: JsonValue,
      confirmationId: string,
      choices?: MisfitChoices,
      renames?: RenameAnswers,
      carried?: SourceTargetCarriedConsentV1,
    ): JsonValue {
      const owned = plan(value);
      const assessment = assessmentOf(owned);
      if (
        (assessment.outcome !== "confirmation-required" &&
          choices === undefined &&
          renames === undefined) ||
        confirmationId.length === 0
      )
        throw new TypeError("Confirmation requires its exact assessed pending change");
      const consented = JSON.parse(
        canonicalJson({
          ...owned,
          consent: {
            assessmentId: assessment.assessmentId,
            confirmationId,
            ...(choices === undefined ? {} : { choices: ownChoices(choices) }),
            ...(renames === undefined
              ? {}
              : { renames: parseHistoryShapeRenameAnswersV1(renames) }),
            ...(carried === undefined ? {} : { carried: true }),
            ...(carried?.selections === undefined
              ? {}
              : { selections: ownPreviewSelectionsV1(carried.selections) }),
          },
        }),
      ) as JsonValue;
      // A candidate still prepared for the plan is the confirmed change (its `preparationId`): the
      // save commits it instead of preparing the same change again.
      return consented;
    },
    declareRenames(
      value: JsonValue,
      renames: readonly ShapeRename[],
      answers?: RenameAnswers,
    ): JsonValue {
      // Replaces the plan's renames and answers: an empty list clears them.
      const { renames: _renames, renameAnswers: _answers, ...prepared } = plan(value);
      const declared = JSON.parse(
        canonicalJson({
          ...prepared,
          ...(renames.length === 0 ? {} : { renames: ownShapeRenames(renames) }),
          ...(answers === undefined
            ? {}
            : { renameAnswers: parseHistoryShapeRenameAnswersV1(answers) }),
        }),
      ) as JsonValue;
      // The prepared candidate is the same change (its `preparationId`), as the checker holds one
      // unsettled candidate and a second assessment of it would be held.
      return declared;
    },
  };
  return Object.freeze(adapter);
}
