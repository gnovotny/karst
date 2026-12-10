// The classifier controller.
//
// One turn:
//
// 1. Catalog: one observation and one read-only catalog session at the conversation's basis (the
//    dirty draft, else the saved head, else the synthesized entry of a new program), scanned into
//    the construction pool. No classifier call. An invalidated draft refuses KST_PROGRAM_HEAD_CONFLICT here.
// 2. Spell check (when the project's toggle is on): project identifiers are known words; each
//    ambiguous word is one classifier Choice (its suggestions and "keep as typed") in one small request.
// 3. Span pool over the checked message.
// 4. Round 1: request kind, one membership Noul per construction, the leftover check and every
//    construction's slot questions (speculative) in one request. When they do not fit one request,
//    it splits on the first dependency: kind, leftover and membership first, then the slots of the
//    chosen constructions. Every question set is packed into as many requests as the classifier's limits need
//    (`pack`); only a question that fits no request alone is over budget (refused, or Pi's under
//    `classifier-then-agent`).
// 4a. Blueprints: a selected blueprint drops the template constructions
//    it builds, and two selected ones are one Choice. Its parameters are its slots; its component
//    parts take the placement below; it saves as one blueprint entry of the create set. An edit of
//    one of its parts may change an assembly parameter, and override conflicts (KST_ASSEMBLY_OVERRIDE_CONFLICT) are keep/take Choices.
//    A part's slot that an assembly parameter other parts also read feeds (KST_ASSEMBLY_SHARED_PARAM_SLOT) asks the user whether
//    to change it for the whole assembly or in that part only (a run nobody can answer ends with that
//    refusal); a missing assembly record (KST_ASSEMBLY_RECORD_MISSING) asks which of its repairs to take.
//    A detach is a marker-only edit of the working draft: when its admission needs approval, Approve
//    is that draft's Accept with the confirmation, Reject and the form's Cancel discard it, and a
//    typed message shows the question again. A detach that cannot be saved leaves the draft with its refusal.
// 4b. Edits: once the kind is `edit`, the classifier is first asked, on its own, whether the
//    request changes more than one existing thing. If so, every template instance and element is
//    its own yes/no question,
//    beside a count of the things changed; answers that agree choose one to three targets, and any
//    disagreement or unsure answer is the user's form of switches. A target chosen that way has
//    its own questions: their ids carry its candidate key and their instructions name it. One
//    target continues below with the target fixed. Two or three are each asked their own
//    capabilities and arguments, or their slot and its value, with no leftover check: every target
//    is checked before the user is asked anything, a target classifier cannot change, one that needs a
//    repair, two changed through one assembly or an assembly beside its part end the request with
//    nothing saved, and the user's questions follow one at a time. Their settled changes are
//    reviewed once together, also for a change the request did not ask for, and saved as one host
//    `application-write` batch: catalog updates, then element edits, all or nothing. A refusal is read by the
//    entry it names and is that target's question or leaves the classifier; two entries that change one object
//    (KST_BATCH_CONFLICT) leave the classifier; an assembly's override conflicts are asked under its target's key and the
//    same set is submitted again. Otherwise one more request asks the
//    target (each template instance, each element outside every instance in a module the target
//    may write, or none), every element capability's membership and arguments (`element-edits.ts`)
//    and the round's own leftover check. A tied target is the same form of switches, none
//    switched on, with nothing checked first: its picks are targets chosen as above, each asked
//    its own questions, and "something not listed" alone reads as "none" and declines what the
//    form offered. "None" of a shortlist
//    continues with the component and then the element question, whose tie is asked the same way
//    and whose "something not listed" leaves the classifier. Neither offers a declined candidate, and the
//    element named after one was declined is a chosen target too. An instance
//    takes the slot path, whose slot question ends with "no slot covers this" (Pi's, before any
//    repair is asked). An element's included capabilities are checked against its facts, asked one
//    follow-up request when the answers leave its change open, reviewed, and saved as one `nf-edit`.
//    An element not proven to render once asks "change all, or leave it" first; a gate approval
//    resubmits the same edit with the confirmation. A value written in the code (a literal `const`
//    or a `createSignal` start value) is an option of the
//    same request, its new value asked beside the capabilities; it changes alone, as one
//    `expression.replace`, and asks "change all" when it applies in more than one place.
//    A collection of a project target is a candidate
//    and a target option too, listed first, for adding fields to it. It always takes the path of
//    two or three targets, alone or not. For the count, a page that shows it counts with it; a page
//    chosen beside it is asked its slots without the collection's places, and is no target when the
//    request names it only as a place to show the new fields. One request per collection reads
//    the fields to add, their kind, required and default, and the places the request names: that
//    only fills in the forms. A collection no save can write, or whose owner is another target,
//    leaves the classifier. The review reads one line per collection. After it the user answers two steps
//    per collection, one collection at a time: the rows form (the new fields) and the places step
//    (one switch per place that can take them, or a confirmation when none can); neither is
//    reviewed again. The save is one entry per instance and one per assembly: each collection's
//    write (its assembly's fields parameter, its `Collection` instance's fields slot, or
//    `collection.field.add` on its module), the chosen places (an address fill inside the owning
//    assembly's entry, else the place's instance update), then the other targets' entries. A
//    collection's write never takes: its override conflicts (KST_ASSEMBLY_OVERRIDE_CONFLICT) are kept without asking the classifier.
// 5. Placement: a new program renders into its synthesized entry; an existing one into an exported
//    function component, chosen by the classifier only when the program has several (a tie is routed like
//    any other). A RouteParam is placed first: after membership and before its
//    slots, since its placement decides which route params its `name` may take.
// 6. One `catalog-instance-create-set` through the wrapped source target, with the session id as the
//    attachment key and client `pi`, so the conversation's draft, previews, creating-conversation
//    link and the generation run's `sourceSettled` behave as for Pi.
//
// 6a. Review, before placement and the save: the leftover question against the built
//    result and a next-step Choice, bounded by `reviewRounds`; a dropped part joins the set, a
//    built construction is asked again, and an unchanged result or the exhausted budget is uncovered.
//
// 6b. A new collection (`collection-questions.ts`): when the classifier chooses the generic
//    `Collection`, it is built on its own. The classifier answers what the request says (name phrase, fields and
//    kinds, page); the user answers a fields form, the classifier the list page's layout, the user a pages form,
//    then one review. Approve saves the
//    collection and its pages as one create set: one history entry, and a
//    refusal saves nothing. A project turn starts on a clean draft (KST_WORKING_DRAFT_PENDING), so the save never drafts.
//    A blueprint that creates its collection (`CRUD`) takes the same
//    path: the questions fill its `collection` and `fields` parameters and its field parameters,
//    round 1 decides its other parameters, and the save is its one blueprint create. It covers the
//    generic `Collection` when both are selected.
//
// A pending question records its basis fingerprint and what resuming needs; a picked option or a
// typed answer resumes it (see "Pending questions" below). The handoff's draft-only mode and packet
// and the trace view build on the `trace` this produces.
import {
  CLASSIFIER_CATALOG_MEMBERS_V1,
  type ClassifierCatalogMemberV1,
} from "./catalog-members.js";
import { randomToken, sha256Hex } from "@karst/crypto";
import {
  moduleBindingsV1,
  nodeAtPath,
  resolutionCacheV1,
  resolveBindingV1,
  resolveValueV1,
  scopeChainAtV1,
  ValueResolutionDepthError,
  type ResolutionCacheV1,
  type ResolvedValueV1,
} from "@karst/nf-core";
import { Attr, Element } from "@karst/nf-core/nodes";
import {
  AuthoredSiteRosterError,
  authoredSiteRefKey,
  currentProjectObservationBasisV1,
  formatAuthoredSiteHandle,
  pageObservationDiagnosticV1,
  resolveAuthoredSiteAddress,
  sameHeadRef,
  type AuthoredSiteAddress,
  type ObservationSourceBasisV1,
} from "@karst/atlas";

import {
  HELM_CLASSIFIER_TRACE_SCOPE_YES_MAX,
  ownHelmClassifierPendingV2,
  type JsonValue,
} from "@karst/chat/protocol";
import {
  ownSourceTargetNfEditV1,
  type SourceTargetAssemblyPartFillsV1,
  type SourceTargetBasisV1,
  type SourceTargetNfEditV1,
  type SourceTargetResultV1,
  type SourceTargetTemplateRefV1,
  type SourceTargetTemplateFillsV1,
  type SourceTargetTemplateFillValueV1,
  type SourceTargetTemplateFillRequestV1,
  type SourceTargetTemplateOutcomeV1,
  type SourceTargetTemplateSetEntryV1,
  type TemplateLiteralJsonV1,
  type SourceTargetTemplatePlacementV1,
  type SourceTargetV1,
} from "@karst/authoring-surface/source-target-contract";
import {
  formatApplicationNodeIdV1,
  ownApplicationWriteRequestV1,
  type ApplicationAssemblyUpdateV1,
  type ApplicationInstanceUpdateV1,
  type ApplicationNodeIdV1,
  type ApplicationRecipeExpandV1,
  type ApplicationInstanceCreateV1,
  type ApplicationAssemblyCreateV1,
  type ApplicationUnlinkedReasonV1,
} from "@karst/authoring-surface/application-projection-contract";
import {
  sourceTargetFactsV1,
  type SourceTargetResolveTargetPortV1,
  type SourceTargetToolHostV1,
  type SourceTargetToolObservationV1,
} from "@karst/authoring-surface/source-target-tools";
import {
  sourceJsxPreviewsV1,
  type SourceComponentRefV1,
  type SourceRouteFactV1,
  type SourceRouteRefV1,
  type SourceFactsV1,
} from "@karst/authoring-surface/source-facts";
import { parseApplicationNodeIdV1 } from "@karst/authoring-surface/application-projection-contract";
import type {
  NfMovedDeclarationV1,
  NfNodeHandleV1,
  NfRouteParamsTargetV1,
} from "@karst/nf-transform/nf-operations";
import { routeRequiredParamsV1 } from "@karst/nf-transform/nf-operations/route-paths";
import type { ToolInvocationContextV1 } from "@karst/authoring-surface/tool-invocation-context-v1";

import { ownProgramId } from "@karst/authoring-surface/program-id";
import {
  programWritablePathV1,
  projectNfWritablePathV1,
} from "@karst/authoring-surface/source-write-paths";
import {
  instanceSlotFillsV1,
  instanceSlotWritesV1,
  instanceTemplateRefV1,
  withInstanceSlotValueV1,
} from "@karst/authoring-surface/instance-slots";
import { templateStoredKeyV1 } from "@karst/nf-transform/template/specialization";
import { LIBRARY_RECIPE_RECORDS } from "@karst/authoring-surface/recipes";
import {
  sourceCandidatesV1,
  type SourceCandidateV1,
} from "@karst/authoring-surface/source-candidates";
import {
  routePageSourceV1,
  routePagesV1,
  type RoutePageTableV1,
  type RoutePageV1,
} from "@karst/authoring-surface/route-pages";
import {
  COLLECTION_MODULE_DIRECTORY_V1,
  COMPONENT_MODULE_DIRECTORY_V1,
  generatedModulePathV1,
} from "@karst/authoring-surface/generated-paths";
import { programEntryPlacementV1 } from "@karst/authoring-surface/program-entry";
import {
  estimateClassifierTokens,
  packClassifierRequests,
  type ClassifierAnswer,
  type ClassifierChoiceQuestion,
  type ClassifierClient,
  type ClassifierPackRefusal,
  type ClassifierQuestion,
} from "./client.js";
import {
  blueprintParamSlots,
  buildClassifierConstructionPool,
  classifierMultiRoleV1,
  classifierRoleGroupsV1,
  classifierRolesConflictV1,
  classifierUncoveredRolesV1,
  listAdditionConstruction,
  constructionLabel,
  templateName,
  type ClassifierCatalogPort,
  type ClassifierCatalogRecipe,
  type ClassifierCatalogRefusal,
  type ClassifierRecipeParam,
  type ClassifierRole,
  type ClassifierCatalogSlot,
  type ClassifierConstruction,
  type ClassifierFill,
  type ClassifierSlot,
} from "./construction-pool.js";
import {
  askCollectionAddV1,
  askCollectionLayoutV1,
  askCollectionV1,
  collectionBlueprintFillV1,
  collectionBlueprintV1,
  answerCollectionStepV1,
  collectionFillsV1,
  withPageFilesV1,
  collectionInterpretationsV1,
  answerCollectionRowsV1,
  collectionFieldAddListV1,
  collectionFieldsFormV1,
  collectionKindLabelV1,
  collectionRowsFormV1,
  collectionPagesFormV1,
  collectionDefaultValuesV1,
  collectionPhrasesV1,
  collectionReviewV1,
  interpretCollectionAddV1,
  interpretCollectionLayoutV1,
  interpretCollectionV1,
  nextCollectionStepV1,
  ownCollectionPlanV1,
  type CollectionAddPrefillV1,
  type CollectionDecisionsV1,
  type CollectionFormStepV1,
  type CollectionIssueV1,
  type CollectionNewFieldV1,
  type CollectionPlanV1,
  type NewCollectionV1,
} from "./collection-questions.js";
import {
  ELEMENT_EDIT_CAPABILITIES,
  MOVE_STARTS_FRESH,
  NO_ELEMENT_CHANGE,
  catalogVariants,
  editCapabilityNamesVariant,
  editVariantPicked,
  elementEditPicks,
  type EditNamedVariant,
  lowerElementChange,
  moveIntoTag,
  moveIntoUnsupported,
  movePositions,
  movedDeclarationsNote,
  type ElementEditAsk,
  type ElementEditPick,
  type ElementEditCapability,
  type ElementEditPlan,
  type MovePosition,
} from "./element-edits.js";
import {
  DECLARATION_VALUE_CRITERION,
  askDeclarationValue,
  askValueMember,
  declarationChangesEverywhere,
  declarationScopeText,
  planDeclarationValue,
} from "./declaration-edits.js";
import {
  CONFIRM_APPROVE,
  CONFIRM_REJECT,
  EDIT_TARGETS_MAX,
  FORM_EDIT,
  TARGETS_FIELD,
  answerKey,
  confirmQuestion,
  inputQuestion,
  pendingQuestionView,
  pickQuestion,
  placesForm,
  readPlacesAnswer,
  readTargetsAnswer,
  targetsForm,
  type ClassifierInputFormV1,
} from "./forms.js";
import {
  EDIT_COMPONENT_INSTRUCTIONS,
  EDIT_COMPONENT_NONE,
  EDIT_COUNTS,
  EDIT_COUNT_ID,
  EDIT_COUNT_MORE,
  EDIT_ELEMENT_INSTRUCTIONS,
  EDIT_NONE,
  EDIT_SLOT_SHOWS,
  EDIT_SLOT_SHOWS_LABEL,
  EDIT_TARGET_COMPONENT_ID,
  EDIT_TARGET_ELEMENT_ID,
  EDIT_TARGET_ID,
  EDIT_TARGET_INSTRUCTIONS,
  EDIT_TARGET_ON_PAGE_ID,
  EDIT_TARGET_PAGE_ID,
  EDIT_TARGET_SCOPED_ID,
  EDIT_TARGET_SELECTED_ID,
  EDIT_TARGET_TIER_IDS,
  EDIT_TARGET_NONE,
  EDIT_TARGET_VALUE_INSTRUCTIONS,
  CLASSIFIER_TIE_RULE,
  LEFTOVER_NOTHING,
  LEFTOVER_UNLISTED,
  QuestionBook,
  REVIEW_NOTHING,
  REVIEW_UNLISTED,
  REVIEW_UNSUPPORTED,
  askSlots,
  constructionChoiceQuestion,
  decide,
  decideNoul,
  decisionAnswer,
  describeConstruction,
  editCandidateQuestion,
  editCapabilityQuestion,
  editCapabilityTieIsNo,
  editQuestionTarget,
  editTargetQuestionId,
  EDIT_ONE_TARGET,
  type EditQuestionTarget,
  editCountQuestion,
  EDIT_FOCUS_PURPOSE,
  editFocusGroups,
  editFocusQuestion,
  editFocusShortName,
  type EditFocusCandidate,
  editLeftoverQuestion,
  editSeveralQuestion,
  encodeDecisions,
  formEditQuestions,
  interpretSlots,
  kindQuestion,
  leftoverQuestion,
  memberQuestion,
  pendingAnswerQuestion,
  questionIds,
  readEditFocus,
  readEditTargets,
  reviewQuestions,
  reviewUnaskedQuestion,
  resolveSelectedChildren,
  scopeNodeQuestion,
  scopeNodeQuestionOf,
  targetsReplyQuestions,
  type Asked,
  type EditCandidate,
  type Interpreted,
  type ClassifierDecision,
  type ClassifierEditDecisions,
  type Decision,
  type ClassifierProblem,
  type ClassifierTieRule,
  withinMargin,
} from "./rounds.js";
import {
  buildClassifierSpanPool,
  classifierContentWords,
  classifierLowerWords as lowerWords,
  type ClassifierSpanPoolOptions,
} from "./spans.js";
import { classifierWordRivals } from "./word-rivals.js";
import { classifierCellNames } from "./cell-names.js";
import { checkSpelling, type SpellCheckInput, type SpellCheckResult } from "./spelling.js";
import type {
  HostCatalogRefusedV1,
  HostCatalogSessionV1,
  HostCatalogValuesV1,
  HostClassifierStoresV1,
  HostCollectionFieldPlacesV1,
  HostCollectionPlaceV1,
  HostCollectionSlotPlaceV1,
  HostCollectionV1,
  HostDeclarationFactsV1,
  HostEditCheckV1,
  HostElementFactsV1,
  HostElementTagV1,
} from "./host-types.js";
import type {
  ClassifierDiagnostic,
  ClassifierController,
  ClassifierPendingQuestion,
  ClassifierPendingRecord,
  ClassifierTurnInput,
  ClassifierTurnOutcome,
  ClassifierTurnPageV1,
} from "./turn.js";
import { createResolveTargetPortV1, resolveTargetOverflowsV1 } from "./resolve-target.js";
import {
  candidateDistinctionsV1,
  candidateShownTextV1,
  declarationCandidatesV1,
  orderAndPackCandidates,
  packCandidateGroups,
  type CandidateChoiceBudgetV1,
  type CandidateShownV1,
  type DeclarationCandidateV1,
} from "./target-candidates.js";
import {
  applicationRouteClosureV1,
  applicationScopeWideningV1,
  classifierApplicationOverviewV1,
  classifierScopeClosureV1,
  classifierScopeNodesV1,
  indexApplicationGraphV1,
  type ApplicationGraphIndexV1,
  type ClassifierScopeNodeV1,
} from "./scope.js";
import {
  EDIT_PAGE_ID,
  PAGE_LOADED,
  joinPageEvidenceV1,
  mountedComponentKeyV1,
  pageQuestionV1,
  type PageAnswerV1,
  type PageEvidenceV1,
} from "./page-targets.js";

// ---------------------------------------------------------------------------------------------
// Diagnostics (KST_CLASSIFIER_REQUEST_UNCOVERED–KST_CLASSIFIER_QUESTION_STALE)

type ClassifierUncoveredReason =
  /** Request kind: the message asks for nothing the program's interface can be changed with. */
  | "unsupported"
  /** The leftover check named a part of the request. */
  | "leftover"
  /** The leftover check answered "a part not listed here" (outside the span pool). */
  | "unlisted-part"
  /** The classifier chose no construction, for an edit of an element none of the listed changes, or for a collection no field to add. */
  | "no-construction"
  /** A chosen construction has a required slot no catalog value can fill. */
  | "unfillable-slot"
  /** A text value the request does not state, with no finite options to ask about. */
  | "missing-value"
  /**
   * A tie or missing value whose candidates cannot be offered as one question (none, or over 64), an element's components or elements
   * that do not fit one classifier question, or more than 64 things to list in the form that asks which ones an edit changes.
   */
  | "unaskable"
  /** An edit names nothing the classifier can change: no listed collection, no listed template instance and no listed element, or the user says it changes something not listed. */
  | "no-target"
  /**
   * An edit's chosen element has a shape the requested change does not support, or is not the classifier's to
   * change; or its chosen collection cannot take fields from the classifier: no save can write it, the run has
   * no user for its forms, its write would refuse on a place, or it conflicts with an earlier edit
   * that cannot be kept.
   */
  | "unsupported-target"
  /**
   * An edit changes more than three things; or two or three that cannot be saved together: two are
   * changed through one assembly, one is an assembly and another its part, one is a collection
   * and another its owner, two give one slot two values, one needs a repair first, or the host
   * finds that two of the changes change one object (KST_BATCH_CONFLICT).
   */
  | "several-targets"
  /** The review of an edit of several things answered that the result changes something the request did not ask to change. */
  | "unasked-change"
  /** An edit of a template instance asks for a change none of its slots makes. */
  | "no-covering-slot"
  /** A new part that is not a page fits no page or component of the project, so nothing would render it. */
  | "no-placement"
  /**
   * A generation run's repair: template constructions add to a program and cannot fix its
   * diagnostics, so a repair is never built from templates.
   */
  | "repair"
  /** Review: a round named the same unsatisfied part and asking a built construction again changed nothing. */
  | "review-unchanged"
  /** Review: the review rounds ran out before the review answered "nothing missing". */
  | "review-budget"
  /**
   * A new collection's construction was chosen beside another one no role selection dropped: the
   * new collection is saved on its own with its pages, so the others wait until it exists.
   */
  | "new-collection-alone";
type ClassifierControllerFaultReason =
  | "catalog-unavailable"
  | "over-budget"
  | "invalid-answer"
  | "assembly-refused"
  | "preparation-refused"
  | "no-placement"
  | "unexpected-result";
/** `dirty-draft`: a run met a working draft with unsaved edits, whose Accept only a user can give. */
type ClassifierUndecidedReason = "tie" | "missing-slot" | "dirty-draft";
/** What changed since a pending question was asked, or why its record no longer resumes. */
type ClassifierStaleReason = "head" | "draft" | "schema" | "superseded" | "unreadable";

function coded(
  code: string,
  fault: "user" | "system",
  message: string,
  id: string,
  params: Record<string, JsonValue>,
): ClassifierDiagnostic {
  return Object.freeze({
    code,
    fault,
    message: `${code}: ${message}`,
    repair: Object.freeze({ id, params: Object.freeze(params) }),
  }) as ClassifierDiagnostic;
}

/**
 * KST_CLASSIFIER_REQUEST_UNCOVERED: part of the request has no construction; `part` names it when the classifier picked a span.
 * `ownerRepair` is the catalog repair a target's owner needs before the classifier can change it.
 */
function classifierUncovered(
  reason: ClassifierUncoveredReason,
  part: string | null,
  detail: string,
  ownerRepair?: {
    readonly code: string;
    readonly id: string;
    readonly params: Readonly<Record<string, JsonValue>>;
  },
): ClassifierDiagnostic {
  return coded(
    "KST_CLASSIFIER_REQUEST_UNCOVERED",
    "user",
    `Classifier request uncovered (${reason})${part === null ? "" : `: "${part}"`}; ${detail}`,
    "use-pi-for-uncovered",
    {
      reason,
      part,
      ...(ownerRepair === undefined
        ? {}
        : {
            ownerRepair: { code: ownerRepair.code, id: ownerRepair.id, params: ownerRepair.params },
          }),
    },
  );
}
/** KST_CLASSIFIER_EXPRESSION_NOT_ENUMERABLE: a required expression slot is outside the enumerable grammar. */
function classifierExpressionUncovered(
  slot: string,
  reason: string,
  detail: string,
): ClassifierDiagnostic {
  return coded(
    "KST_CLASSIFIER_EXPRESSION_NOT_ENUMERABLE",
    "user",
    `The classifier cannot offer expression slot ${slot} (${reason}): ${detail}`,
    "use-pi-for-expression",
    { slot, reason },
  );
}
/** KST_CLASSIFIER_CONTROLLER_FAILED: the turn cannot continue for a reason that is not the user's request; nothing is written. */
function classifierControllerFault(
  reason: ClassifierControllerFaultReason,
  detail: string,
): ClassifierDiagnostic {
  return coded(
    "KST_CLASSIFIER_CONTROLLER_FAILED",
    "system",
    `Classifier controller fault (${reason}): ${detail}`,
    "report-system-fault",
    { component: "classifier-controller", reason },
  );
}
/** KST_CLASSIFIER_UNDECIDED: a generation run under `classifier-only` met a tie, or a missing required slot; no user can answer it. */
function classifierUndecided(
  reason: ClassifierUndecidedReason,
  question: string,
): ClassifierDiagnostic {
  return coded(
    "KST_CLASSIFIER_UNDECIDED",
    "user",
    `The classifier could not decide ${question} (${reason}) and a generation run has no user to ask; nothing was kept`,
    "answer-classifier-in-chat",
    { reason, question },
  );
}
/**
 * KST_CLASSIFIER_QUESTION_STALE: a pending question no longer applies: the saved head, the working draft or the schema
 * (the building blocks it offered) changed since it was asked, or its record cannot resume. Nothing
 * is written; the user sends the request again.
 */
function classifierStale(changed: ClassifierStaleReason, detail: string): ClassifierDiagnostic {
  return coded(
    "KST_CLASSIFIER_QUESTION_STALE",
    "user",
    `Classifier question no longer applies (${changed}): ${detail}`,
    "resend-classifier-request",
    { changed },
  );
}
/** A target call's KST_PROGRAM_ENDED refusal (the ephemeral program ended), as the turn's diagnostic. */
function endedTarget(error: unknown): ClassifierDiagnostic | undefined {
  if (!(error instanceof Error) || (error as { code?: unknown }).code !== "KST_PROGRAM_ENDED")
    return undefined;
  const repair = (error as { repair?: { id?: unknown; params?: unknown } }).repair;
  if (typeof repair?.id !== "string" || repair.params === null || typeof repair.params !== "object")
    return undefined;
  return Object.freeze({
    code: "KST_PROGRAM_ENDED",
    fault: "user",
    message: error.message,
    repair: Object.freeze({
      id: repair.id,
      params: Object.freeze({ ...(repair.params as Record<string, JsonValue>) }),
    }),
  }) as ClassifierDiagnostic;
}
/**
 * KST_PAGE_SELECTION_STALE: explicit page picks that cannot be used as they were selected: their basis changed since
 * receipt (a revalidation's `reselect`), or the source facts do not hold one of their occurrences.
 * Nothing is targeted in their place.
 */
function pageReselect(selections: readonly number[]): ClassifierDiagnostic {
  const diagnostic = pageObservationDiagnosticV1({
    code: "KST_PAGE_SELECTION_STALE",
    params: { selections },
  });
  return Object.freeze({
    code: diagnostic.code,
    fault: diagnostic.fault,
    message: diagnostic.message,
    repair: Object.freeze({
      id: diagnostic.repair!.id,
      params: Object.freeze({ selections: [...selections] }),
    }),
  }) as ClassifierDiagnostic;
}
/** KST_PAGE_SNAPSHOT_UNAVAILABLE: a question asked with page context resumes only with it, and the conversation no longer keeps it. */
function pageSnapshotGone(snapshotId: string): ClassifierDiagnostic {
  return coded(
    "KST_PAGE_SNAPSHOT_UNAVAILABLE",
    "user",
    `This conversation keeps no page context ${JSON.stringify(snapshotId.slice(0, 128))}; send the request again from the page.`,
    "use-page-snapshot",
    { snapshotId: snapshotId.slice(0, 128) },
  );
}
function classifierUnavailableDiagnostic(reason: string, message: string): ClassifierDiagnostic {
  return coded(
    "KST_CLASSIFIER_UNAVAILABLE",
    "user",
    `Classifier unavailable (${reason}): ${message}`,
    "configure-classifier",
    { reason },
  );
}

// ---------------------------------------------------------------------------------------------
// Ports

/**
 * Opens the turn's read-only catalog at the conversation's observed basis. The basis is read and
 * normalized once; every list, read and expression-slot query of the scan is answered from it.
 */
export type ClassifierCatalogOpener = (input: {
  readonly target: SourceTargetV1;
  readonly observed: SourceTargetToolObservationV1;
}) => Promise<ClassifierCatalogPort | ClassifierCatalogRefusal>;

export interface ClassifierControllerOptions {
  readonly client: ClassifierClient;
  /** The wrapped source target host; undefined before the project session is ready. */
  readonly host: () => ClassifierHostV1 | undefined;
  readonly catalog: ClassifierCatalogOpener;
  /** Placement over the same accepted observation; defaults to the shared resolve_target helper. */
  readonly resolveTarget?: SourceTargetResolveTargetPortV1;
  /** The project's spell-check toggle; read per turn. */
  readonly spellCheck: () => Promise<boolean>;
  /** The checker; loaded only when the toggle is on. Defaults to the process-wide English checker. */
  readonly checkSpelling?: (input: SpellCheckInput) => Promise<SpellCheckResult>;
  readonly tieRule?: ClassifierTieRule;
  readonly spans?: ClassifierSpanPoolOptions;
  /** Review requests per turn; the default is `CLASSIFIER_REVIEW_ROUNDS`. */
  readonly reviewRounds?: number;
  /** Positions per child-list Choice batch; defaults to four. Items after the first end are ignored. */
  readonly childListPositions?: number;
  /** Selected-child question expansion rounds per phase; defaults to eight. */
  readonly childSlotRounds?: number;
  readonly mintInvocationId?: () => ToolInvocationContextV1["invocationId"];
  /** The session's catalog values, read once per turn. */
  readonly catalogValues: () => HostCatalogValuesV1;
}

/** Review rounds per turn: one to confirm, two more to add or change a dropped part. */
const CLASSIFIER_REVIEW_ROUNDS = 3;
const CLASSIFIER_CHILD_LIST_POSITIONS = 4;
const CLASSIFIER_CHILD_SLOT_ROUNDS = 8;

// ---------------------------------------------------------------------------------------------
// Trace (bounded; `HelmClassifierTraceV1` in Helm protocol is its contract, the trace view renders it)

const TRACE_MAX_BYTES = 96 * 1024;
const TRACE_MAX_QUESTIONS = 400;
/** An option label in the trace (a span, a template option, an expression source). */
const TRACE_LABEL_MAX_CHARS = 256;
/** Every other trace text (`HelmClassifierTraceV1`'s decoder cap). */
const TRACE_TEXT_MAX_CHARS = 4096;

/** `text` cut to `max` UTF-16 units without splitting a surrogate pair. */
function traceText(text: string, max = TRACE_TEXT_MAX_CHARS): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}
/** A `confirm` form's summary holds at most this many characters (the protocol's cap). */
const CONFIRM_SUMMARY_MAX_CHARS = 16 * 1024;
/** A `pick` form holds at most this many options. */
const PENDING_MAX_OPTIONS = 64;
/** Bound of the proposed changes a review question shows the user, in UTF-16 code units: the question stays within a message's bound. */
const REVIEW_SHOWN_MAX_CHARS = 2048;
/** Bound of what a template instance's target option says it contains, in UTF-16 code units. */
const EDIT_INSTANCE_LISTING_CHARS = 240;

interface TraceQuestion {
  id: string;
  group: string;
  label: string;
  type: string;
  /** Top options with probabilities (Choice) or the yes probability (Noul). */
  answer?: JsonValue;
  /** Read for the result; false for a speculative answer the chosen branch ignored. */
  used: boolean;
}

interface Trace {
  format: 1;
  spelling: {
    enabled: boolean;
    changes: JsonValue[];
    asked: number;
    failed: boolean;
    ties: string[];
    skipped?: string;
  };
  spans: { count: number; omitted: number; numbers: number; dates: number };
  constructions: { id: string; label: string }[];
  requests: { purpose: string; questions: number; estimatedTokens: number; usage: JsonValue }[];
  questions: TraceQuestion[];
  /** Every question of the round book asked this turn (sent, or recalled on a resume); `questions` may hold fewer. */
  questionCount: number;
  selected: string[];
  interpretations: string[];
  problems: JsonValue[];
  /** `HelmClassifierTraceReviewV1` rows, one per review round. */
  reviews?: JsonValue[];
  placement?: JsonValue;
  /** The scope round. */
  scope?: TraceScope;
  result?: JsonValue;
  outcome?: string;
  truncated?: true;
}

/** `HelmClassifierTraceScopeV1`: whether the scope round was asked, what it found, and why it was not or what widened it. */
interface TraceScope {
  asked: boolean;
  /** Why the round was not asked: Helm picks, a program target, no scope node, more nodes than one request holds, or two that read the same. */
  skipped?: "helm-picks" | "program" | "no-nodes" | "over-cap" | "alike";
  /**
   * The graph read that failed, so the turn ran without it, recorded once where the read
   * resolves; `replay`: the turn this one resumes ran without the graph, so its targeting does too.
   * A round `skipped` says why it was not asked whatever the read gave.
   */
  fallback?: { reason: "refused" | "fault" | "basis" | "replay"; code?: string };
  nodes: number;
  questions: number;
  /** The nodes answered yes or unsure, at most `HELM_CLASSIFIER_TRACE_SCOPE_YES_MAX`; `yesCount` counts them all. */
  yes: string[];
  yesCount: number;
  /** Graph nodes in the closure. */
  closure?: number;
  /** Why the turn went on over every candidate: a closure reason, or what the scoped round or tier answered. */
  widened?: { reason: string; node?: string };
  /**
   * How a page the request names took its candidates: its closure on the `graph`; its
   * `source` traversal without the graph; or the traversal because its route has no node in the
   * graph (`no-route-node`). `widened`: why it gave the next tier instead.
   */
  page?: { via: "graph" | "source" | "no-route-node"; widened?: { reason: string; node?: string } };
}

/** Sets the turn's scope round trace to `fields`, keeping the graph fallback and the named page already recorded. */
function setScopeTrace(trace: Trace, fields: TraceScope): void {
  const { fallback, page } = trace.scope ?? {};
  trace.scope = {
    ...fields,
    ...(fallback === undefined ? {} : { fallback }),
    ...(page === undefined ? {} : { page }),
  };
}

/** Records the turn's graph fallback once: a later one does not replace it. */
function recordScopeFallback(trace: Trace, fallback: NonNullable<TraceScope["fallback"]>): void {
  trace.scope = { ...(trace.scope ?? scopeTrace()), fallback: trace.scope?.fallback ?? fallback };
}

const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), "utf8");

/** The most JSON bytes the round-1 `application` overview takes. */
export const APPLICATION_OVERVIEW_MAX_BYTES = 8192;

/** The trace within `TRACE_MAX_BYTES`: the used questions first, then only its counts. Exported for its test. */
export function boundedTrace(trace: Trace): JsonValue {
  const value = trace as unknown as Record<string, JsonValue>;
  if (bytes(value) <= TRACE_MAX_BYTES) return value;
  const smaller = {
    ...value,
    questions: trace.questions
      .filter((question) => question.used)
      .slice(0, 100) as unknown as JsonValue,
    truncated: true,
  };
  if (bytes(smaller) <= TRACE_MAX_BYTES) return smaller;
  // The scope's counts stay; its node ids are the part that can be long.
  return {
    format: 1,
    outcome: trace.outcome ?? null,
    selected: trace.selected,
    questionCount: trace.questionCount,
    ...(trace.scope === undefined ? {} : { scope: { ...trace.scope, yes: [] } }),
    truncated: true,
  } as unknown as JsonValue;
}

/** The trace of a scope round that was not asked, or the start of one that is. */
const scopeTrace = (fields: Partial<TraceScope> = {}): TraceScope => ({
  asked: false,
  nodes: 0,
  questions: 0,
  yes: [],
  yesCount: 0,
  ...fields,
});

/** A scope round: the indexed graph and its scope nodes, each with its question in the turn's book. */
interface ClassifierScopeRound {
  readonly index: ApplicationGraphIndexV1;
  readonly nodes: readonly (ClassifierScopeNodeV1 & { readonly question: string })[];
}

/** The application graph's index at the observed basis, or why the turn runs without it. */
type ClassifierGraphRead =
  | { readonly index: ApplicationGraphIndexV1; readonly nodes: readonly ClassifierScopeNodeV1[] }
  | { readonly fallback: NonNullable<TraceScope["fallback"]> };

/**
 * The graph read: a host without the read, a
 * refused or failed read, or a graph at another basis than the observed one gives a fallback.
 */
async function readClassifierGraph(input: {
  readonly host: ClassifierHostV1;
  readonly target: SourceTargetV1;
  readonly attachmentKey: string;
  readonly observed: SourceTargetToolObservationV1;
  readonly signal: AbortSignal;
  /** The Router table's pages, which give the scope nodes their menu labels. */
  readonly pages: () => readonly RoutePageV1[];
}): Promise<ClassifierGraphRead> {
  const { host, observed } = input;
  let read: Awaited<ReturnType<NonNullable<SourceTargetToolHostV1["applicationGraph"]>>>;
  try {
    read = await host.applicationGraph(input.target, { attachmentKey: input.attachmentKey });
  } catch (error) {
    if (input.signal.aborted) throw error;
    return { fallback: { reason: "fault" } };
  }
  if (read.kind === "refused") {
    const code = read.diagnostics[0]?.code;
    return { fallback: { reason: "refused", ...(code === undefined ? {} : { code }) } };
  }
  // The graph is read only at the attachment's observed basis, checked before any of its fields.
  if (!sameJson(read.basis, observed.basis) || !sameJson(read.graph.basis, observed.basis))
    return { fallback: { reason: "basis" } };
  const index = indexApplicationGraphV1(read.graph);
  return { index, nodes: classifierScopeNodesV1(index, input.pages()) };
}

/**
 * The scope round's questions, for an edit turn and for component placement on overflow. No round
 * on a program target, a graph fallback, no scope node, questions that `fits` says do not make one
 * request, or two nodes that read the same; `trace` says which. The request's words only order the
 * questions.
 */
async function readClassifierScope(input: {
  readonly target: SourceTargetV1;
  readonly graph: () => Promise<ClassifierGraphRead>;
  readonly message: string;
  readonly book: QuestionBook;
  /** Whether the scope questions make one request with what they are asked beside: `edit-several` on an edit turn, nothing for placement. */
  readonly fits: (questions: readonly (readonly [string, ClassifierQuestion])[]) => boolean;
}): Promise<{ readonly round?: ClassifierScopeRound; readonly trace: TraceScope }> {
  if (input.target.kind !== "project") return { trace: scopeTrace({ skipped: "program" }) };
  const graph = await input.graph();
  // The fallback itself is recorded where the read resolves.
  if ("fallback" in graph) return { trace: scopeTrace() };
  const { index, nodes: found } = graph;
  if (found.length === 0) return { trace: scopeTrace({ skipped: "no-nodes" }) };
  // Above one request's worth, by the client's own packing, the round is skipped.
  if (!input.fits(found.map(scopeNodeQuestionOf)))
    return { trace: scopeTrace({ skipped: "over-cap", nodes: found.length }) };
  if (new Set(found.map((node) => node.description)).size !== found.length)
    return { trace: scopeTrace({ skipped: "alike", nodes: found.length }) };
  // The request's words only order the questions: the most content words shared first, then graph order.
  const said = new Set(classifierContentWords(input.message));
  const nodes = found
    .map((node, at) => ({
      node,
      at,
      shared: new Set(classifierContentWords(node.description).filter((word) => said.has(word)))
        .size,
    }))
    .sort((left, right) => right.shared - left.shared || left.at - right.at)
    .map(({ node }) => ({ ...node, question: scopeNodeQuestion(input.book, node) }));
  return {
    round: { index, nodes },
    trace: scopeTrace({ asked: true, nodes: nodes.length, questions: nodes.length }),
  };
}

/** The scope nodes answered yes or unsure, which `shown` lists. */
function scopeYes(
  round: ClassifierScopeRound,
  answers: ReadonlyMap<string, ClassifierAnswer>,
  rule: ClassifierTieRule,
  shown: TraceScope,
): ClassifierScopeNodeV1[] {
  const yes = round.nodes.filter((node) => {
    const answer = answers.get(node.question);
    return answer?.type === "noul" && decideNoul(answer.noul, rule) !== "no";
  });
  shown.yes = yes
    .slice(0, HELM_CLASSIFIER_TRACE_SCOPE_YES_MAX)
    .map((node) => traceText(node.id, TRACE_LABEL_MAX_CHARS));
  shown.yesCount = yes.length;
  return yes;
}

/** Records in `shown` why the scope stops narrowing; undefined, the narrowing a widened scope gives. */
function scopeWidened(shown: TraceScope, reason: string, node?: string): undefined {
  shown.widened = {
    reason,
    ...(node === undefined ? {} : { node: traceText(node, TRACE_LABEL_MAX_CHARS) }),
  };
  return undefined;
}

/** `HelmClassifierTraceQuestionV1.answer`: a Noul's yes, or a Choice's option count and top three with labels. */
function answerSummary(
  answer: ClassifierAnswer,
  entry: {
    readonly question: ClassifierQuestion;
    readonly labels: Readonly<Record<string, string>>;
  },
): JsonValue {
  if (answer.type === "noul") return { yes: answer.noul };
  const options =
    entry.question.type === "choice" ? Object.keys(entry.question.criteria).length : 0;
  const top = Object.entries(answer.probabilities)
    .sort((left, right) => right[1] - left[1])
    .slice(0, 3)
    .map(([key, probability]) => ({
      key,
      label: traceText(entry.labels[key] ?? key, TRACE_LABEL_MAX_CHARS),
      probability: Math.round(probability * 1000) / 1000,
    }));
  return { options, top };
}

// ---------------------------------------------------------------------------------------------
// The controller

class Ended extends Error {
  constructor(readonly outcome: ClassifierTurnOutcome) {
    super("ended");
  }
}

/** An exported function component (the program's one default export, or a named one): where fills can render. */
const PLACEMENT_COMPONENT = /export\s+(?:default\s+)?function\s+([A-Z][A-Za-z0-9_]*)\s*\(/gu;
/** Exported components and declarations of the program's modules: known words and the program's structure for the classifier. */
const EXPORTED =
  /export\s+(?:default\s+)?(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_][A-Za-z0-9_]*)/gu;

type Built = { readonly construction: ClassifierConstruction; readonly result: Interpreted };
/**
 * A RouteParam's own placement: inside a page component, or a new route whose
 * module path `fillsOf` derives from `module`. `lines` are its interpretations.
 */
interface RoutePlaced {
  readonly placement: SourceTargetTemplatePlacementV1;
  readonly module?: string;
  readonly lines: readonly string[];
}
type Placement =
  | { readonly placement: SourceTargetTemplatePlacementV1 }
  | { readonly problem: Extract<ClassifierProblem, { kind: "tie" }> }
  /** A part that is not a page fits no component of the project: it is never saved as a module nothing renders. */
  | { readonly unplaced: ClassifierDiagnostic };
type Confirmation = NonNullable<Parameters<SourceTargetToolHostV1["mutate"]>[1]["confirmation"]>;
/**
 * One template instance's change by its `i:` id: its fills, with `override` when they may change a
 * slot an assembly parameter other parts also read feeds (KST_ASSEMBLY_SHARED_PARAM_SLOT), and the replace repair. A
 * detach takes the id alone.
 */
interface InstanceMutation {
  readonly id: string;
  readonly fills?: SourceTargetTemplateFillsV1;
  readonly override?: true;
  readonly repair?: { readonly kind: "replace"; readonly discardEdits: true };
}
/**
 * One assembly's change by its own `a:` id: shared
 * parameters with their override resolutions by `<part>:<address>`, a part's fills at their
 * addresses (the places that show a collection's new fields), or the record's replace repair
 * (KST_ASSEMBLY_RECORD_MISSING). A detach takes the id alone.
 */
interface AssemblyMutation {
  readonly id: string;
  readonly params?: Readonly<Record<string, TemplateLiteralJsonV1>>;
  readonly resolutions?: Readonly<Record<string, "keep" | "take">>;
  readonly partFills?: Readonly<Record<string, SourceTargetAssemblyPartFillsV1>>;
  readonly repair?: { readonly kind: "replace" };
}
/**
 * What a save submitted: a template instance's or an assembly's change, the fill set (with its
 * reviewed new collection, if any), one element's change, the changes of several things as one
 * change set, or the conversation draft's Accept.
 */
type Submission =
  | {
      readonly operation: "catalog-instance-update" | "catalog-instance-detach";
      readonly instanceMutation: InstanceMutation;
    }
  | {
      readonly operation: "catalog-assembly-update" | "catalog-assembly-detach";
      readonly assemblyMutation: AssemblyMutation;
    }
  | {
      readonly operation: "catalog-instance-create-set";
      readonly fills: readonly SourceTargetTemplateSetEntryV1[];
      readonly collection?: ReviewedCollection;
    }
  /** One element's change: it saves or refuses, and leaves nothing in the working draft. */
  | { readonly operation: "nf-edit"; readonly nfEdit: SourceTargetNfEditV1 }
  /** The changes of two or three things: a batch that saves as one revision or not at all, and leaves nothing in the working draft. */
  | { readonly operation: "application-write"; readonly entries: readonly SetEntry[] }
  | { readonly operation: "accept-draft" };
/**
 * One entry of a several-targets save, in the batch's entry forms: a
 * template-instance update, an assembly update (part fills allowed, as a host caller sends them) or
 * an element edit.
 */
type SetEntry =
  | Readonly<{ kind: "nf-edit"; nfEdit: SourceTargetNfEditV1 }>
  | ApplicationInstanceUpdateV1<never>
  | ApplicationAssemblyUpdateV1<never>;
/** A stored batch's entries, owned as the coordinator owns them: at least two, in the three entry forms a several-targets save builds; undefined for anything else. */
function ownSetEntries(value: unknown): readonly SetEntry[] | undefined {
  try {
    const { operations } = ownApplicationWriteRequestV1({ operations: value }, { host: true });
    return operations.length >= 2 &&
      operations.every(
        (entry) =>
          entry.kind === "nf-edit" ||
          entry.kind === "instance.update" ||
          entry.kind === "assembly.update",
      )
      ? (operations as readonly SetEntry[])
      : undefined;
  } catch (error) {
    if ((error as { readonly code?: unknown }).code === "KST_SOURCE_REQUEST_INVALID")
      return undefined;
    throw error;
  }
}
/**
 * A save's entries as what it submits: the batch, or for one entry the single operation that entry
 * is (the batch is for at least two).
 */
function submissionOf(
  entries: readonly SetEntry[],
):
  | Extract<Submission, { readonly operation: "application-write" | "nf-edit" }>
  | { readonly operation: "catalog-instance-update"; readonly instanceMutation: InstanceMutation }
  | { readonly operation: "catalog-assembly-update"; readonly assemblyMutation: AssemblyMutation } {
  const only = entries[0];
  if (entries.length !== 1 || only === undefined)
    return { operation: "application-write", entries };
  if (only.kind === "nf-edit") return { operation: "nf-edit", nfEdit: only.nfEdit };
  return only.kind === "instance.update"
    ? {
        operation: "catalog-instance-update",
        instanceMutation: { id: only.id, ...only.changes } as InstanceMutation,
      }
    : {
        operation: "catalog-assembly-update",
        assemblyMutation: { id: only.id, ...only.changes } as AssemblyMutation,
      };
}
/**
 * A reviewed new collection: its settled plan and the request it came from. Its fill set is
 * the collection and its pages; a name the save refuses as taken is asked again from the plan.
 */
interface ReviewedCollection {
  readonly plan: CollectionPlanV1 & { readonly name: string };
  readonly request: string;
}
interface SettleOptions {
  /** The done summary. */
  readonly saved: string;
  /** The catalog fingerprint an approval question records (fill sets only). */
  readonly catalog?: string;
  readonly interpretations: readonly string[];
  /** A sentence about what an element edit left as it was (`ElementEditPlan` `note`): it follows the done summary, also after an approval. */
  readonly note?: string;
  /** The approving review round, kept on a dirty-draft write's summary. */
  readonly review?: string;
  /** An approved resubmission: a changed assessment is explained. */
  readonly reapproval?: true;
}

/** What a place of a collection holds, by its slot's source, as the prefill's place questions say it. */
const COLLECTION_PLACE_HOLDS: Readonly<Record<HostCollectionSlotPlaceV1["source"], string>> = {
  "create-fields": "the fields its create form asks",
  "edit-fields": "the fields its edit form asks",
  "row-keys": "the fields it lists",
  "filter-fields": "the fields its filter offers",
};
/** One place of a collection as a classifier question names it: the page, what the place holds, and its template and slot. */
function collectionPlaceDescription(place: HostCollectionSlotPlaceV1): string {
  return (
    `${place.name} in ${place.module}${place.route === undefined ? "" : ` (route ${place.route})`}: ${COLLECTION_PLACE_HOLDS[place.source]} ` +
    `(${place.template}, slot ${place.address})`
  );
}

/** What a place of a collection is, by its slot's source, as the user's forms and the summary name it. */
const COLLECTION_PLACE_NAMES: Readonly<Record<HostCollectionSlotPlaceV1["source"], string>> = {
  "create-fields": "create form",
  "edit-fields": "edit form",
  "row-keys": "list",
  "filter-fields": "filter",
};
/** One place of a collection as the user reads it: the place and its page, or the module of hand-written code. */
function collectionPlaceLabel(place: HostCollectionPlaceV1): string {
  return place.class === "hand-written"
    ? `hand-written code in ${place.module}`
    : `the ${COLLECTION_PLACE_NAMES[place.source]} of ${place.name}`;
}
/** One place with what the new fields do to it, under its key (`p<n>`, by position in the read) and the label the user reads. */
type CollectionPlaceRow = Extract<
  HostCollectionFieldPlacesV1,
  { readonly kind: "places" }
>["places"][number] & { readonly key: string; readonly label: string };
/** Why nothing, or not every new field, reaches a place that cannot take the new fields. */
function collectionPlaceCannot(
  row: Extract<CollectionPlaceRow, { readonly verdict: "cannot" }>,
  added: number,
): string {
  const { place } = row;
  const nothing = "nothing is written to it";
  switch (row.reason) {
    case "blocked":
      return `${nothing}, because its template instance or its assembly needs a repair first`;
    case "borrowed":
      return `${nothing}, because its assembly borrows the collection`;
    case "hand-written":
      return nothing;
    case "cards":
      return `${nothing}, because it shows cards, which list no columns`;
    case "steps":
      return `${nothing}, because its create form is split into steps that name every input`;
    case "shown":
      return `${nothing}, because on its default columns it shows ${row.columns.join(", ")}, which a stored list cannot hold`;
    case "kind": {
      // A place derived again from the new schema still gains the fields it can hold.
      const derived =
        place.class === "assembly" || place.class === "derived" || place.class === "shows";
      if (!derived) return `${nothing}, because it cannot hold ${row.fields.join(", ")}`;
      return `it follows the collection but leaves out ${row.fields.join(", ")}${row.fields.length < added ? ", and gains the other new fields" : ""}`;
    }
  }
}

/** An element edit that changes nothing: the fold wrote no operation, or the host found the source as asked. */
const ELEMENT_UNCHANGED = "The element already has that value; nothing was changed";
/** Element edits that may target a part picked inside a package rendering: they set the use's properties. */
const PART_CAPABILITIES: ReadonlySet<string> = new Set(["label", "prop"]);
/** A value edit the host found as asked, or whose declaration already has the value. */
const VALUE_UNCHANGED = "The code already has that value; nothing was changed";
/** A move the check finds already in place. */
const MOVE_UNCHANGED = "The element is already there; nothing was changed";
/** A lone field add the host found as asked. */
const COLLECTION_UNCHANGED = "The collection already has these fields; nothing was changed";
/** The changes of several things that change nothing: no thing has a change left to submit, or the host found the source as asked. */
const SET_UNCHANGED =
  "Every one of these already has what the request asks for; nothing was changed";

/** How a refusal's sentence names what the change is about: one thing ("it") or several ("them"). */
interface RefusedSubject {
  readonly it: string;
  readonly they: string;
  readonly is: string;
  readonly reads: string;
  readonly its: string;
}
const ONE_SUBJECT: RefusedSubject = { it: "it", they: "it", is: "is", reads: "reads", its: "its" };
const SEVERAL_SUBJECTS: RefusedSubject = {
  it: "them",
  they: "they",
  is: "are",
  reads: "read",
  its: "their",
};
/**
 * The NF executor's typed refusals (KST_EDIT_OPERATION_REFUSED, KST_SOURCE_OPERATION_INAPPLICABLE by `reason`) in plain words about what the
 * change is about; a reason not listed is said by the host's message.
 */
const NF_REFUSAL_REASONS: Readonly<Record<string, (subject: RefusedSubject) => string>> = {
  "jsx-holder": (s) => `${s.they} ${s.is} not directly among an element's children`,
  "joined-text": (s) => `taking ${s.it} out would join the text around ${s.it} into one`,
  "comment-placement": (s) =>
    `a comment written in ${s.it} or next to ${s.it} would be lost or end up in the wrong place`,
  capture: (s) =>
    `${s.they} ${s.reads} a name that would mean something else, or nothing, in ${s.its} new place`,
  "name-collision": (s) =>
    `a name ${s.they} ${s.reads === "reads" ? "takes" : "take"} along is already used in ${s.its} new place`,
  "reserved-export": (s) => `moving ${s.it} would export code the project keeps private`,
  "import-cycle": (s) =>
    `moving ${s.it} would make modules import each other in a loop as they load`,
  "load-time-holder": () => "the new place runs when its module loads, outside any component",
  placement: () =>
    "the place the change names is not a valid place for it in the code as it is now",
};
/** A change set's KST_BATCH_CONFLICT reason as the end of a sentence: a move's in plain words, the others by name. */
function collisionReason(reason: unknown): string {
  if (reason === "move-destination")
    return ": one of them would move into or beside an element the other removes or moves";
  if (reason === "element-moved")
    return ": one of them changes an element the other moves to another module";
  return ` (${String(reason)})`;
}

/** The round-2 placement question's id in the turn's book. */
const PLACEMENT_ID = "placement";
const PAGE_PLACEMENT_ID = "page-placement";

/** `HelmClassifierTraceProblemV1`: its contract fields only, texts cut to the decoder's cap. */
const problemRow = (problem: ClassifierProblem): JsonValue =>
  (problem.kind === "uncovered"
    ? {
        kind: problem.kind,
        label: traceText(problem.label),
        code: problem.code,
        reason: traceText(problem.reason),
        options: [],
      }
    : {
        kind: problem.kind,
        question: problem.question,
        label: traceText(problem.label),
        required: problem.required,
        options: problem.options.map((option) => ({
          key: option.key,
          label: traceText(option.label),
        })),
      }) as unknown as JsonValue;

// ---------------------------------------------------------------------------------------------
// Pending questions
//
// A pending question's `state` is the controller's own JSON, persisted in the turn's record.
// `fingerprint` is the basis the question was asked against:
// - `head`: the saved head (`mpr1_b3:…`), or `create` for a program without one;
// - `draft`: `clean`, or a digest of the dirty working draft's files (path and source);
// - `catalog`: a digest of the construction pool, i.e. the building blocks and the schema facts their
//   slots were specialized with; absent for the draft's Accept, which runs normal admission.
// A resume refuses KST_CLASSIFIER_QUESTION_STALE when any recorded component differs from the current one.
//
// Tie and missing-slot states also hold the turn's checked message and every answered question's
// decision (`encodeDecisions`): the resume rebuilds the same book from the same basis and message,
// fixes the picked option, and asks the classifier only what that turn never asked.

const PENDING_FORMAT = 6;

interface ClassifierFingerprint {
  readonly head: string;
  readonly draft: string;
  readonly catalog?: string;
}

interface ClassifierReplayState<Kind extends "tie" | "missing-slot"> {
  readonly kind: Kind;
  readonly fingerprint: ClassifierFingerprint;
  readonly request: string;
  readonly question: string;
  readonly decisions: Readonly<Record<string, ClassifierDecision>>;
  readonly editRepair?: "replace";
  readonly edit: ClassifierEditAnswers;
  /** A request-kind tie of a typed reply: the question that reply may answer (resumed with its own fingerprint). */
  readonly answering?: ClassifierAnswering;
}

/**
 * The question a kind-tied reply may answer, and the form values the reply was sent with, so the
 * tie loses neither.
 */
type ClassifierAnswering = ClassifierPendingRecord & { readonly values?: JsonValue };

/**
 * The things an edit changes, once its candidate answers or the user's form chose them: one to
 * `EDIT_TARGETS_MAX` candidate keys in the candidates' order. Every later question of the turn
 * keeps them, so a resumed turn asks neither the classifier nor the user again.
 */
type ClassifierEditTargets = readonly string[];

/**
 * What the user has settled about an edit, kept by every question that replays it: the chosen
 * targets, and each target's own answers under its candidate key, so a turn that changes
 * several things resumes with the right answer for each.
 */
interface ClassifierEditAnswers {
  readonly editTargets?: ClassifierEditTargets;
  /** The user picked the targets in the form, not the classifier. */
  readonly editPicked?: true;
  /** Elements that change in every place they appear (the `element-scope` question's answer). */
  readonly editScope?: Readonly<Record<string, "all">>;
  /** Template instances whose shared slot changes in that part only (the KST_ASSEMBLY_SHARED_PARAM_SLOT question's answer). */
  readonly editOverride?: Readonly<Record<string, true>>;
  /** The add-fields forms as answered, by collection candidate key. */
  readonly editFields?: Readonly<Record<string, ClassifierFieldsAnswer>>;
  /**
   * The page context the question was asked with: its snapshot id. A
   * replay resumes with that snapshot, revalidated, whatever page a typed reply carries.
   */
  readonly editPage?: string;
  /**
   * The user's "something not listed" on the scoped candidate round's form: the turn replays over
   * every candidate, with no scope.
   */
  readonly editWidened?: true;
  /**
   * Whether the turn's targeting read the application graph: a replay follows the turn it resumes,
   * so the scope round and the named page's closure are computed the same way. Absent on a program
   * target, which has no graph.
   */
  readonly editGraph?: boolean;
}

/**
 * One collection's add-fields forms as the user answered them: the rows form's value, checked
 * again on every replay, and, once the places step is answered, the keys of the places switched
 * on. `collection` is the collection's name when its form was asked: a replay whose candidate key
 * names another collection is stale.
 */
interface ClassifierFieldsAnswer {
  readonly collection: string;
  readonly rows: JsonValue;
  readonly places?: readonly string[];
}

type ClassifierPendingState =
  | {
      readonly kind: "instance-repair";
      readonly fingerprint: ClassifierFingerprint;
      readonly request: string;
      readonly id: string;
      readonly decisions: Readonly<Record<string, ClassifierDecision>>;
      readonly edit: ClassifierEditAnswers;
    }
  | {
      readonly kind: "instance-approval";
      readonly fingerprint: ClassifierFingerprint;
      readonly operation: "catalog-instance-update" | "catalog-instance-detach";
      readonly instanceMutation: InstanceMutation;
      readonly confirmation: Confirmation;
      readonly interpretations: readonly string[];
    }
  | {
      readonly kind: "assembly-approval";
      readonly fingerprint: ClassifierFingerprint;
      readonly operation: "catalog-assembly-update" | "catalog-assembly-detach";
      readonly assemblyMutation: AssemblyMutation;
      readonly confirmation: Confirmation;
      readonly interpretations: readonly string[];
    }
  /**
   * A part's slot edit refused KST_ASSEMBLY_SHARED_PARAM_SLOT: change the parameter for the whole assembly, or this part
   * only. `assemblyParam` is the edit's slot choice that names the parameter, when the classifier can ask its value.
   * `target` is the part's candidate key.
   */
  | {
      readonly kind: "shared-slot";
      readonly fingerprint: ClassifierFingerprint;
      readonly request: string;
      readonly decisions: Readonly<Record<string, ClassifierDecision>>;
      readonly target: string;
      readonly assemblyParam?: string;
      readonly editRepair?: "replace";
      readonly edit: ClassifierEditAnswers;
    }
  /**
   * An element edit whose element is not proven to render once, or a value edit that applies in
   * more than one place:
   * change every place (the turn replays and submits with `scope: "all"`), or leave it. `target` is
   * the element's or the value's candidate key, as `subject` says.
   */
  | {
      readonly kind: "element-scope";
      readonly fingerprint: ClassifierFingerprint;
      readonly request: string;
      readonly decisions: Readonly<Record<string, ClassifierDecision>>;
      readonly target: string;
      readonly subject: "element" | "value";
      readonly edit: ClassifierEditAnswers;
    }
  /**
   * The form that asks which listed things an edit changes:
   * `offered` are the candidate keys it lists, which its answer's check reads. The answer replays
   * the turn with the picked ones as its targets.
   */
  | {
      readonly kind: "edit-targets";
      readonly fingerprint: ClassifierFingerprint;
      readonly request: string;
      readonly decisions: Readonly<Record<string, ClassifierDecision>>;
      readonly offered: readonly string[];
      readonly editPage?: string;
      readonly editWidened?: true;
      readonly editGraph?: boolean;
      /** The form lists the scoped candidate round's answers: its "something not listed" widens to every candidate. */
      readonly editScoped?: true;
      /**
       * The target question tier whose tie or settled element the form lists: its
       * "something not listed" alone is that tier's "none". Absent when no tier's answer is the form's.
       */
      readonly editTier?: string;
    }
  /**
   * A step of an edit that adds fields to a collection,
   * asked after the review: `target` is the collection's candidate key and `collection` its name.
   * Step `rows` is the new fields' form, whose answer's check reads `existing` (the collections a
   * link may target) and `taken` (the names the collection has). Step `places` asks which places
   * show the fields: `offered` are its switches' keys, and with none it is a confirmation. The
   * answer replays the turn with it kept under the target (`ClassifierEditAnswers.editFields`).
   */
  | ({
      readonly kind: "collection-fields";
      readonly fingerprint: ClassifierFingerprint;
      readonly request: string;
      readonly decisions: Readonly<Record<string, ClassifierDecision>>;
      readonly target: string;
      readonly collection: string;
      readonly edit: ClassifierEditAnswers;
    } & (
      | {
          readonly step: "rows";
          readonly existing: readonly string[];
          readonly taken: readonly string[];
        }
      | { readonly step: "places"; readonly offered: readonly string[] }
    ))
  /**
   * An approval of an element edit: Approve submits the same edit, with the gate's confirmation
   * when the gate asked for it. Without one, the user approves changes the request asks that classifier
   * did not read as the picked element's. Nothing is in the working draft.
   */
  | {
      readonly kind: "element-approval";
      readonly fingerprint: ClassifierFingerprint;
      readonly nfEdit: SourceTargetNfEditV1;
      readonly confirmation?: Confirmation;
      readonly interpretations: readonly string[];
      readonly note?: string;
    }
  /**
   * A gate approval of the changes of several things: `entries`
   * is the set as it was submitted, with every conflict resolution. Approve resubmits it with the
   * confirmation; one approval covers the set. Nothing is in the working draft.
   */
  | {
      readonly kind: "set-approval";
      readonly fingerprint: ClassifierFingerprint;
      readonly entries: readonly SetEntry[];
      readonly confirmation: Confirmation;
      readonly interpretations: readonly string[];
      readonly note?: string;
    }
  /** A missing assembly record (KST_ASSEMBLY_RECORD_MISSING): the repairs its refusal offers for assembly `id`. */
  | {
      readonly kind: "assembly-repair";
      readonly fingerprint: ClassifierFingerprint;
      readonly id: string;
      readonly repairs: readonly ("replace" | "detach")[];
    }
  | ClassifierReplayState<"tie">
  | ClassifierReplayState<"missing-slot">
  | {
      readonly kind: "partial";
      readonly fingerprint: ClassifierFingerprint;
      readonly fills: readonly SourceTargetTemplateSetEntryV1[];
      readonly interpretations: readonly string[];
    }
  | {
      readonly kind: "dirty-draft";
      readonly fingerprint: ClassifierFingerprint;
      readonly interpretations: readonly string[];
    }
  /** A gate approval. `collection`: the fill set creates a reviewed new collection, whose taken name is asked again. */
  | {
      readonly kind: "approval";
      readonly fingerprint: ClassifierFingerprint;
      readonly operation: "catalog-instance-create-set" | "accept-draft";
      readonly confirmation: Confirmation;
      readonly fills: readonly SourceTargetTemplateSetEntryV1[];
      readonly interpretations: readonly string[];
      readonly collection?: ReviewedCollection;
    }
  /** The review of a new collection and its pages: Approve saves them as one create set. */
  | {
      readonly kind: "approval";
      readonly fingerprint: ClassifierFingerprint;
      readonly operation: "collection-and-page";
      readonly fills: readonly SourceTargetTemplateSetEntryV1[];
      readonly interpretations: readonly string[];
      readonly collection: ReviewedCollection;
    }
  /**
   * A new collection's fields or pages form. `existing` are the
   * collections when it was asked, which its answer's check reads.
   */
  | {
      readonly kind: "collection";
      readonly fingerprint: ClassifierFingerprint;
      readonly request: string;
      readonly plan: CollectionPlanV1;
      readonly step: CollectionFormStepV1;
      readonly existing: readonly string[];
      readonly interpretations: readonly string[];
    };

function digest(value: unknown): string {
  return sha256Hex(JSON.stringify(value)).slice(0, 32);
}

/**
 * A state without the round-1 overview (`application`), or the state itself when it has none: what a
 * candidate Choice is sized against and what a request that does not fit beside the overview is
 * sent with, so the overview never takes room a question needs.
 */
function withoutOverview(state: unknown): unknown {
  if (!isRecord(state) || !("application" in state)) return state;
  const { application: _application, ...rest } = state;
  return rest;
}

/** Two in-memory values compare by their JSON text; hashing both first adds nothing. */
function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function basisPrint(observed: SourceTargetToolObservationV1): {
  readonly head: string;
  readonly draft: string;
} {
  return {
    head:
      observed.basis.kind === "program"
        ? (observed.basis.head ?? "create")
        : digest(observed.basis.snapshot),
    draft: observed.draft.dirty
      ? digest(observed.files.map((file) => [file.path, file.source]).sort())
      : "clean",
  };
}

function basisChanged(
  fingerprint: ClassifierFingerprint,
  observed: SourceTargetToolObservationV1,
): "head" | "draft" | undefined {
  const now = basisPrint(observed);
  if (fingerprint.head !== now.head) return "head";
  if (fingerprint.draft !== now.draft || observed.draft.invalidated) return "draft";
  return undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);

/** A question with the form values sent with the reply in place of the saved ones. */
function withSentValues(record: ClassifierAnswering): ClassifierPendingQuestion {
  const { pending, values } = record;
  return values === undefined || pending.form.kind !== "input"
    ? pending
    : { ...pending, form: { ...pending.form, values } };
}

/** A kind tie's `answering` record, or null when malformed. Its own state is read when it resumes. */
function ownAnswering(value: unknown): ClassifierAnswering | null {
  if (!isRecord(value) || !isText(value.turnId) || !isText(value.request)) return null;
  let pending: ClassifierPendingQuestion;
  try {
    pending = ownHelmClassifierPendingV2(value.pending);
  } catch {
    return null;
  }
  return {
    turnId: value.turnId,
    request: value.request,
    pending,
    ...(value.values === undefined ? {} : { values: value.values as JsonValue }),
  };
}

/** A reviewed new collection as an approval state holds it; null when malformed. */
function ownReviewedCollection(value: unknown): ReviewedCollection | null {
  if (!isRecord(value) || !isText(value.request)) return null;
  const plan = ownCollectionPlanV1(value.plan);
  if (plan?.name === undefined) return null;
  return { plan: plan as CollectionPlanV1 & { readonly name: string }, request: value.request };
}

/** An approval of a template instance's or an assembly's detach: the detach waits in the working draft. */
function isDetachApproval(state: ClassifierPendingState): boolean {
  return (
    (state.kind === "instance-approval" || state.kind === "assembly-approval") &&
    (state.operation === "catalog-instance-detach" || state.operation === "catalog-assembly-detach")
  );
}

/** The state of a pending question this controller wrote, or undefined when it is not one. */
function ownClassifierPendingState(value: unknown): ClassifierPendingState | undefined {
  if (!isRecord(value) || value.format !== PENDING_FORMAT || !isRecord(value.fingerprint))
    return undefined;
  const print = value.fingerprint;
  if (
    !isText(print.head) ||
    !isText(print.draft) ||
    (print.catalog !== undefined && !isText(print.catalog))
  )
    return undefined;
  const fingerprint: ClassifierFingerprint = {
    head: print.head,
    draft: print.draft,
    ...(isText(print.catalog) ? { catalog: print.catalog } : {}),
  };
  const interpretations = texts(value.interpretations) ? value.interpretations : [];
  const fills =
    Array.isArray(value.fills) && value.fills.every(isRecord)
      ? (value.fills as unknown as SourceTargetTemplateSetEntryV1[])
      : undefined;
  // What the user settled about an edit, on the states that replay it.
  const targets = value.editTargets;
  if (
    targets !== undefined &&
    (!texts(targets) || targets.length === 0 || targets.length > EDIT_TARGETS_MAX)
  )
    return undefined;
  const perTarget = <Answer extends string | true>(
    held: unknown,
    answer: Answer,
  ): held is Record<string, Answer> =>
    isRecord(held) && Object.values(held).every((row) => row === answer);
  const scope = value.editScope,
    override = value.editOverride,
    added = value.editFields,
    picked = value.editPicked,
    page = value.editPage;
  const widened = value.editWidened,
    scoped = value.editScoped,
    graph = value.editGraph,
    tier = value.editTier;
  if (
    (page !== undefined && !isText(page)) ||
    (widened !== undefined && widened !== true) ||
    (scoped !== undefined && scoped !== true) ||
    (graph !== undefined && typeof graph !== "boolean") ||
    (tier !== undefined && !EDIT_TARGET_TIER_IDS.some((id) => id === tier))
  )
    return undefined;
  if (
    (scope !== undefined && !perTarget(scope, "all")) ||
    (override !== undefined && !perTarget(override, true)) ||
    (picked !== undefined && (picked !== true || targets === undefined))
  )
    return undefined;
  const fieldsAnswers = (held: unknown): held is Record<string, ClassifierFieldsAnswer> =>
    isRecord(held) &&
    Object.values(held).every(
      (row) =>
        isRecord(row) &&
        isText(row.collection) &&
        row.rows !== undefined &&
        (row.places === undefined || texts(row.places)),
    );
  if (added !== undefined && !fieldsAnswers(added)) return undefined;
  const edit: ClassifierEditAnswers = {
    ...(targets === undefined ? {} : { editTargets: targets }),
    ...(picked === true ? { editPicked: true as const } : {}),
    ...(scope === undefined ? {} : { editScope: scope }),
    ...(override === undefined ? {} : { editOverride: override }),
    ...(added === undefined ? {} : { editFields: added }),
    ...(page === undefined ? {} : { editPage: page }),
    ...(widened === true ? { editWidened: true as const } : {}),
    ...(graph === undefined ? {} : { editGraph: graph }),
  };
  switch (value.kind) {
    case "instance-repair":
      return !isText(value.request) ||
        !isText(value.id) ||
        fingerprint.catalog === undefined ||
        !isRecord(value.decisions) ||
        !Object.values(value.decisions).every((decision) => isText(decision) || texts(decision))
        ? undefined
        : {
            kind: "instance-repair",
            fingerprint,
            request: value.request,
            id: value.id,
            decisions: value.decisions as Record<string, ClassifierDecision>,
            edit,
          };
    case "instance-approval":
    case "assembly-approval": {
      const assembly = value.kind === "assembly-approval";
      const mutation = assembly ? value.assemblyMutation : value.instanceMutation;
      const confirmation = value.confirmation;
      // An instance's replace discards its edits; an assembly's reprints a missing record's marker.
      const replace = (repair: unknown) =>
        repair === undefined ||
        (isRecord(repair) &&
          repair.kind === "replace" &&
          (assembly || repair.discardEdits === true));
      if (
        !isRecord(mutation) ||
        !isText(mutation.id) ||
        !(assembly ? /^a:[a-z0-9]+$/u : /^i:[a-z0-9]+$/u).test(mutation.id) ||
        !replace(mutation.repair) ||
        !isRecord(confirmation) ||
        !isText(confirmation.assessmentId) ||
        !texts(confirmation.reasons) ||
        confirmation.reasons.length === 0
      )
        return undefined;
      const approved = {
        fingerprint,
        confirmation: {
          assessmentId: confirmation.assessmentId,
          reasons: [confirmation.reasons[0]!, ...confirmation.reasons.slice(1)],
        } as Confirmation,
        interpretations,
      };
      if (assembly) {
        if (
          (value.operation !== "catalog-assembly-update" &&
            value.operation !== "catalog-assembly-detach") ||
          Object.keys(mutation).some(
            (key) =>
              key !== "id" &&
              key !== "params" &&
              key !== "resolutions" &&
              key !== "partFills" &&
              key !== "repair",
          ) ||
          (mutation.params !== undefined && !isRecord(mutation.params)) ||
          (mutation.partFills !== undefined &&
            (!isRecord(mutation.partFills) ||
              !Object.values(mutation.partFills).every(isRecord))) ||
          (mutation.resolutions !== undefined &&
            (!isRecord(mutation.resolutions) ||
              !Object.values(mutation.resolutions).every(
                (resolution) => resolution === "keep" || resolution === "take",
              )))
        )
          return undefined;
        return {
          kind: "assembly-approval",
          ...approved,
          operation: value.operation,
          assemblyMutation: mutation as unknown as AssemblyMutation,
        };
      }
      if (
        (value.operation !== "catalog-instance-update" &&
          value.operation !== "catalog-instance-detach") ||
        Object.keys(mutation).some(
          (key) => key !== "id" && key !== "fills" && key !== "override" && key !== "repair",
        ) ||
        (mutation.fills !== undefined && !isRecord(mutation.fills)) ||
        (mutation.override !== undefined && mutation.override !== true)
      )
        return undefined;
      return {
        kind: "instance-approval",
        ...approved,
        operation: value.operation,
        instanceMutation: mutation as unknown as InstanceMutation,
      };
    }
    case "shared-slot":
      return !isText(value.request) ||
        !isText(value.target) ||
        fingerprint.catalog === undefined ||
        !isRecord(value.decisions) ||
        !Object.values(value.decisions).every((decision) => isText(decision) || texts(decision)) ||
        (value.assemblyParam !== undefined && !isText(value.assemblyParam)) ||
        (value.editRepair !== undefined && value.editRepair !== "replace")
        ? undefined
        : {
            kind: "shared-slot",
            fingerprint,
            request: value.request,
            target: value.target,
            decisions: value.decisions as Record<string, ClassifierDecision>,
            ...(isText(value.assemblyParam) ? { assemblyParam: value.assemblyParam } : {}),
            ...(value.editRepair === "replace" ? { editRepair: "replace" as const } : {}),
            edit,
          };
    case "element-scope":
      return !isText(value.request) ||
        !isText(value.target) ||
        fingerprint.catalog === undefined ||
        !isRecord(value.decisions) ||
        !Object.values(value.decisions).every((decision) => isText(decision) || texts(decision)) ||
        (value.subject !== "element" && value.subject !== "value")
        ? undefined
        : {
            kind: "element-scope",
            fingerprint,
            request: value.request,
            target: value.target,
            subject: value.subject,
            decisions: value.decisions as Record<string, ClassifierDecision>,
            edit,
          };
    case "edit-targets":
      return !isText(value.request) ||
        fingerprint.catalog === undefined ||
        !isRecord(value.decisions) ||
        !Object.values(value.decisions).every((decision) => isText(decision) || texts(decision)) ||
        !texts(value.offered) ||
        value.offered.length === 0
        ? undefined
        : {
            kind: "edit-targets",
            fingerprint,
            request: value.request,
            decisions: value.decisions as Record<string, ClassifierDecision>,
            offered: value.offered,
            ...(page === undefined ? {} : { editPage: page }),
            ...(widened === true ? { editWidened: true as const } : {}),
            ...(graph === undefined ? {} : { editGraph: graph }),
            ...(scoped === true ? { editScoped: true as const } : {}),
            ...(tier === undefined ? {} : { editTier: tier as string }),
          };
    case "collection-fields": {
      if (
        !isText(value.request) ||
        !isText(value.target) ||
        !isText(value.collection) ||
        fingerprint.catalog === undefined ||
        !isRecord(value.decisions) ||
        !Object.values(value.decisions).every((decision) => isText(decision) || texts(decision))
      )
        return undefined;
      const asked = {
        kind: "collection-fields" as const,
        fingerprint,
        request: value.request,
        decisions: value.decisions as Record<string, ClassifierDecision>,
        target: value.target,
        collection: value.collection,
        edit,
      };
      if (value.step === "rows")
        return texts(value.existing) && texts(value.taken)
          ? { ...asked, step: "rows", existing: value.existing, taken: value.taken }
          : undefined;
      // The places step follows the rows form's answer, which the state keeps under the target.
      return value.step === "places" &&
        texts(value.offered) &&
        edit.editFields?.[value.target] !== undefined
        ? { ...asked, step: "places", offered: value.offered }
        : undefined;
    }
    case "element-approval": {
      const edit = ownSourceTargetNfEditV1(value.nfEdit);
      const confirmation = value.confirmation;
      if (
        !edit.ok ||
        (confirmation !== undefined &&
          (!isRecord(confirmation) ||
            !isText(confirmation.assessmentId) ||
            !texts(confirmation.reasons) ||
            confirmation.reasons.length === 0))
      )
        return undefined;
      return {
        kind: "element-approval",
        fingerprint,
        nfEdit: edit.edit,
        interpretations,
        ...(isText(value.note) ? { note: value.note } : {}),
        ...(confirmation === undefined
          ? {}
          : {
              confirmation: {
                assessmentId: confirmation.assessmentId,
                reasons: confirmation.reasons,
              } as unknown as Confirmation,
            }),
      };
    }
    case "set-approval": {
      const set = ownSetEntries(value.entries);
      const confirmation = value.confirmation;
      if (
        set === undefined ||
        !isRecord(confirmation) ||
        !isText(confirmation.assessmentId) ||
        !texts(confirmation.reasons) ||
        confirmation.reasons.length === 0
      )
        return undefined;
      return {
        kind: "set-approval",
        fingerprint,
        entries: set,
        interpretations,
        ...(isText(value.note) ? { note: value.note } : {}),
        confirmation: {
          assessmentId: confirmation.assessmentId,
          reasons: confirmation.reasons,
        } as unknown as Confirmation,
      };
    }
    case "assembly-repair": {
      const repairs = value.repairs;
      return !isText(value.id) ||
        !/^a:[a-z0-9]+$/u.test(value.id) ||
        !Array.isArray(repairs) ||
        repairs.length === 0 ||
        !repairs.every(
          (repair): repair is "replace" | "detach" => repair === "replace" || repair === "detach",
        )
        ? undefined
        : { kind: "assembly-repair", fingerprint, id: value.id, repairs };
    }
    case "tie":
    case "missing-slot": {
      if (
        !isText(value.request) ||
        !isText(value.question) ||
        fingerprint.catalog === undefined ||
        !isRecord(value.decisions)
      )
        return undefined;
      if (!Object.values(value.decisions).every((decision) => isText(decision) || texts(decision)))
        return undefined;
      const answering = value.answering === undefined ? undefined : ownAnswering(value.answering);
      if (answering === null) return undefined;
      if (value.editRepair !== undefined && value.editRepair !== "replace") return undefined;
      const replay = {
        fingerprint,
        request: value.request,
        question: value.question,
        decisions: value.decisions as Record<string, ClassifierDecision>,
        ...(value.editRepair === "replace" ? { editRepair: "replace" as const } : {}),
        edit,
        ...(answering === undefined ? {} : { answering }),
      };
      return value.kind === "tie"
        ? { kind: "tie", ...replay }
        : { kind: "missing-slot", ...replay };
    }
    case "partial":
      return fills === undefined || fills.length === 0 || fingerprint.catalog === undefined
        ? undefined
        : { kind: "partial", fingerprint, fills, interpretations };
    case "dirty-draft":
      return { kind: "dirty-draft", fingerprint, interpretations };
    case "approval": {
      const operation = value.operation;
      const collection =
        value.collection === undefined ? undefined : ownReviewedCollection(value.collection);
      if (collection === null) return undefined;
      if (operation === "collection-and-page") {
        return fills === undefined ||
          fills.length === 0 ||
          fingerprint.catalog === undefined ||
          collection === undefined
          ? undefined
          : { kind: "approval", fingerprint, operation, interpretations, fills, collection };
      }
      const confirmation = value.confirmation;
      if (
        !isRecord(confirmation) ||
        !isText(confirmation.assessmentId) ||
        !texts(confirmation.reasons) ||
        confirmation.reasons.length === 0
      )
        return undefined;
      if (operation !== "catalog-instance-create-set" && operation !== "accept-draft")
        return undefined;
      if (
        operation === "catalog-instance-create-set" &&
        (fills === undefined || fingerprint.catalog === undefined)
      )
        return undefined;
      return {
        kind: "approval",
        fingerprint,
        operation,
        interpretations,
        fills: fills ?? [],
        confirmation: {
          assessmentId: confirmation.assessmentId,
          reasons: confirmation.reasons,
        } as unknown as Confirmation,
        ...(collection === undefined ? {} : { collection }),
      };
    }
    case "collection": {
      const plan = ownCollectionPlanV1(value.plan);
      if (
        plan === undefined ||
        (value.step !== "fields" && value.step !== "pages") ||
        !isText(value.request) ||
        fingerprint.catalog === undefined ||
        !texts(value.existing)
      )
        return undefined;
      return {
        kind: "collection",
        fingerprint,
        request: value.request,
        plan,
        step: value.step,
        existing: value.existing,
        interpretations,
      };
    }
    default:
      return undefined;
  }
}

/**
 * The check of an `input` form's `{ value }` answer: its issues, read
 * from the pending question's saved state alone; none for a valid answer. The host returns them to
 * the form and starts no turn. A state this controller cannot read has none here: its turn refuses
 * it KST_CLASSIFIER_QUESTION_STALE.
 */
export function checkClassifierFormValue(
  pending: ClassifierPendingQuestion,
  value: JsonValue,
): readonly CollectionIssueV1[] {
  const state = ownClassifierPendingState(pending.state);
  if (pending.form.kind !== "input") return [];
  if (state?.kind === "edit-targets" && pending.form.step === "targets") {
    const read = readTargetsAnswer(state.offered, value);
    return "issues" in read ? read.issues : [];
  }
  if (state?.kind === "collection-fields") {
    if (pending.form.step !== state.step) return [];
    const read =
      state.step === "rows"
        ? answerCollectionRowsV1(state.existing, state.taken, value)
        : readPlacesAnswer(state.offered, value);
    return "issues" in read ? read.issues : [];
  }
  if (state?.kind !== "collection" || pending.form.step !== state.step) return [];
  const checked = answerCollectionStepV1(state.plan, state.step, state.existing, value);
  return "issues" in checked ? checked.issues : [];
}

/** A page component a RouteParam can render in. */
type RouteParamComponent = {
  readonly kind: "component";
  readonly path: string;
  readonly name: string;
};
/** A route whose full path has required params, with its parent route and its component when they resolve. */
interface RouteParamRow {
  readonly route: SourceRouteFactV1;
  readonly parent?: SourceRouteRefV1;
  readonly component?: RouteParamComponent;
}

/**
 * The routes with required params in the semantic facts, in table order. A row's component is the
 * declaration its `component` names: a local of the routes module or a relative import.
 */
function routeParamRows(facts: SourceFactsV1 | undefined): RouteParamRow[] {
  if (facts === undefined) return [];
  return facts.routes.flatMap((route) => {
    if (routeRequiredParamsV1(route.address.fullPath).length === 0) return [];
    const occurrence = route.address.occurrence;
    const parent = facts.routes.find(
      (row) =>
        row.address.path === route.address.path &&
        row.address.occurrence.length === occurrence.length - 1 &&
        row.address.occurrence.every((index, at) => index === occurrence[at]),
    )?.address;
    let component: RouteParamComponent | undefined;
    if (route.componentName !== null) {
      const binding = facts.modules
        .find((module) => module.path === route.address.path)
        ?.imports.find((row) => row.local === route.componentName);
      const path =
        binding === undefined
          ? route.address.path
          : binding.target.kind === "project"
            ? binding.target.target
            : null;
      const name = binding === undefined ? route.componentName : binding.imported;
      if (path !== null && facts.components.some((row) => row.path === path && row.name === name))
        component = { kind: "component", path, name };
    }
    return [
      {
        route,
        ...(parent === undefined ? {} : { parent }),
        ...(component === undefined ? {} : { component }),
      },
    ];
  });
}

export function createClassifierController(
  options: ClassifierControllerOptions,
): ClassifierController {
  const rule = options.tieRule ?? CLASSIFIER_TIE_RULE;
  const reviewRounds = Math.max(1, options.reviewRounds ?? CLASSIFIER_REVIEW_ROUNDS);
  const childListPositions = options.childListPositions ?? CLASSIFIER_CHILD_LIST_POSITIONS;
  if (!Number.isSafeInteger(childListPositions) || childListPositions < 1)
    throw new TypeError("childListPositions must be a positive integer");
  const childSlotRounds = options.childSlotRounds ?? CLASSIFIER_CHILD_SLOT_ROUNDS;
  if (!Number.isSafeInteger(childSlotRounds) || childSlotRounds < 1)
    throw new TypeError("childSlotRounds must be a positive integer");
  const spell = options.checkSpelling ?? checkSpelling;
  const mintInvocationId =
    options.mintInvocationId ??
    (() => `ati1_b3:${randomToken(16, "hex")}` as ToolInvocationContextV1["invocationId"]);

  return {
    async run(input: ClassifierTurnInput): Promise<ClassifierTurnOutcome> {
      const trace: Trace = {
        format: 1,
        spelling: { enabled: false, changes: [], asked: 0, failed: false, ties: [] },
        spans: { count: 0, omitted: 0, numbers: 0, dates: 0 },
        constructions: [],
        requests: [],
        questions: [],
        questionCount: 0,
        selected: [],
        interpretations: [],
        problems: [],
      };
      // The catalog sessions this turn opened; each closes when the turn ends.
      const opened: ClassifierCatalogPort[] = [];
      try {
        return await turn(input, trace, opened);
      } catch (error) {
        if (error instanceof Ended) return error.outcome;
        // The target is an ephemeral program that ended: every target call
        // refuses KST_PROGRAM_ENDED, so the turn, a resumed question included, ends with that refusal.
        const ended = endedTarget(error);
        if (ended !== undefined) {
          trace.outcome = "refused";
          return {
            summary: ended.message,
            next: { kind: "refused", diagnostic: ended },
            trace: boundedTrace(trace),
          };
        }
        throw error;
      } finally {
        for (const catalog of opened) catalog.close?.();
      }
    },
  };

  async function turn(
    input: ClassifierTurnInput,
    trace: Trace,
    opened: ClassifierCatalogPort[],
  ): Promise<ClassifierTurnOutcome> {
    const { signal } = input;
    const catalogValues = options.catalogValues();
    const target = input.target;
    const finish = (
      summary: string,
      next: ClassifierTurnOutcome["next"],
      pending?: ClassifierPendingQuestion,
    ): ClassifierTurnOutcome => {
      trace.outcome = next.kind;
      return {
        summary,
        next,
        trace: boundedTrace(trace),
        ...(pending === undefined ? {} : { pending }),
      };
    };
    const refuse = (diagnostic: ClassifierDiagnostic, summary = diagnostic.message): never => {
      throw new Ended(finish(summary, { kind: "refused", diagnostic }));
    };
    /**
     * A generation run nobody can answer. An interactive run asks wherever
     * a chat turn asks; the others hand ties and missing values to Pi or end coded.
     */
    const noUser = input.mode === "generation" && input.generation?.interactive !== true;

    if (input.generation?.kind === "repair") {
      const uncovered = classifierUncovered(
        "repair",
        null,
        "template constructions add to a program; they cannot repair it",
      );
      if (input.route === "classifier-only") return refuse(uncovered);
      return finish(
        `Handed to Pi: ${uncovered.message}`,
        handoffNext({
          original: input.message,
          instructions: input.generation.instructions,
          runLine: input.generation.runLine,
          interpretations: [],
          reason: uncovered.message,
          target: input.target,
          basis: null,
          draft: null,
          wrote: false,
        }),
      );
    }

    // A form's Cancel acts like the `cancel` request kind: nothing is asked,
    // read or built. Cancel of a detach awaiting approval is its Reject, answered below: the detach
    // is in the working draft and leaves it.
    const cancelled = input.answer !== undefined && "cancel" in input.answer.answer;
    if (cancelled) {
      if (input.pending === null || input.pending.turnId !== input.answer!.turnId)
        return refuse(
          classifierStale("superseded", "the question is no longer the conversation's newest"),
        );
      const dropped = ownClassifierPendingState(input.pending.pending.state);
      if (dropped === undefined || !isDetachApproval(dropped))
        return finish("Dropped the question; nothing was built", { kind: "done", dropped: true });
    }
    // A pick whose basis changed since receipt (a resumed question's revalidated page) is selected
    // again before anything proceeds; nothing similar is targeted in its place.
    if (!cancelled && input.page !== undefined && input.page.validation.reselect.length > 0)
      return refuse(pageReselect(input.page.validation.reselect));

    const host = options.host();
    if (host === undefined)
      return refuse(
        classifierControllerFault(
          "catalog-unavailable",
          "the project session has no source target yet",
        ),
      );
    signal.throwIfAborted();
    const observed = await host.observe(target, input.sessionId, "draft");
    // The one question asked over a dirty project draft is a detach awaiting approval. Its form's
    // answer acts on that draft; a typed message shows the question again while the draft is the
    // one it was asked over, so the detach is never left without its Approve and Reject.
    if (target.kind === "project" && observed.draft.dirty) {
      const held =
        input.pending === null ? undefined : ownClassifierPendingState(input.pending.pending.state);
      const typed = input.answer === undefined;
      if (
        held === undefined ||
        !isDetachApproval(held) ||
        (typed && basisChanged(held.fingerprint, observed) !== undefined)
      ) {
        return refuse(
          coded(
            "KST_WORKING_DRAFT_PENDING",
            "user",
            "Settle this conversation's working draft before a classifier project turn",
            "settle-working-draft",
            { tool: "classifier", pendingCount: observed.files.length },
          ),
        );
      }
      if (typed)
        return finish(
          `Asked again: ${input.pending!.pending.question}`,
          { kind: "pending" },
          input.pending!.pending,
        );
    }

    /** The question a picked option or a typed answer resumes; an unreadable state refuses stale. */
    const pendingState = (record: ClassifierPendingRecord): ClassifierPendingState =>
      ownClassifierPendingState(record.pending.state) ??
      refuse(
        classifierStale(
          "unreadable",
          "the question's saved state cannot be read; send the request again",
        ),
      );
    const settle = (result: SourceTargetResultV1, submission: Submission, how: SettleOptions) =>
      settleSave(result, submission, how, { input, trace, host, target, observed, finish, refuse });
    /**
     * A missing assembly record (KST_ASSEMBLY_RECORD_MISSING) a refused result names: the
     * question offering the repairs that refusal lists, or undefined for any other result and for
     * a run nobody can answer. `replace-assembly-record` leaves the detach too; `detach-assembly`
     * is the only repair once the record cannot be restored.
     */
    const assemblyRecordQuestion = (
      result: SourceTargetResultV1,
    ): ClassifierTurnOutcome | undefined => {
      const row =
        result.status !== "refused" || noUser
          ? undefined
          : result.diagnostics.find(
              (row) =>
                row.code === "KST_ASSEMBLY_RECORD_MISSING" &&
                (row.repair?.id === "replace-assembly-record" ||
                  row.repair?.id === "detach-assembly"),
            );
      const id = row?.repair?.params?.id;
      if (row === undefined || !isText(id)) return undefined;
      trace.result = resultSummary(result);
      const repairs: readonly ("replace" | "detach")[] =
        row.repair!.id === "replace-assembly-record" ? ["replace", "detach"] : ["detach"];
      const labels = {
        replace: "Restore the last accepted record",
        detach: "Detach the assembly and keep its parts",
      };
      // The form's own Cancel cancels.
      return finish(
        `The record of assembly ${id} is missing; choose a repair`,
        { kind: "pending" },
        pickQuestion(
          `The record of assembly ${id} is missing. ${
            repairs.length === 1
              ? "It cannot be restored from accepted history. Detach the assembly and keep every part as a template instance?"
              : "Restore the last accepted record, or detach the assembly and keep every part as a template instance?"
          }`,
          repairs.map((key) => ({ key, label: labels[key] })),
          {
            format: PENDING_FORMAT,
            kind: "assembly-repair",
            fingerprint: basisPrint(observed),
            id,
            repairs: [...repairs],
          },
        ),
      );
    };
    /** Repair, partial, dirty-draft and approval questions: the answer acts on the stored change, fills or draft; nothing is re-asked. */
    const answerDirect = async (
      state: Exclude<ClassifierPendingState, { kind: "tie" | "missing-slot" }>,
      key: string,
    ): Promise<ClassifierTurnOutcome> => {
      const unknown = (): never =>
        refuse(classifierStale("unreadable", `"${key}" is not an option of this question`));
      switch (state.kind) {
        case "instance-repair":
        case "shared-slot":
        case "element-scope":
        case "edit-targets":
        case "collection-fields":
          return refuse(classifierStale("unreadable", "the question's catalog was not read"));
        case "element-approval": {
          if (key === "reject") return finish("Rejected; nothing was saved", { kind: "done" });
          if (key !== "approve") return unknown();
          signal.throwIfAborted();
          const result = await mutateElement(
            host,
            target,
            input.sessionId,
            state.nfEdit,
            state.confirmation,
            observed.basis,
          );
          return settle(
            result,
            { operation: "nf-edit", nfEdit: state.nfEdit },
            {
              saved: "Saved after approval",
              interpretations: state.interpretations,
              ...(state.confirmation === undefined ? {} : { reapproval: true as const }),
              ...(state.note === undefined ? {} : { note: state.note }),
            },
          );
        }
        case "set-approval": {
          if (key === "reject") return finish("Rejected; nothing was saved", { kind: "done" });
          if (key !== "approve") return unknown();
          signal.throwIfAborted();
          const result = await mutateSet(
            host,
            target,
            input.sessionId,
            state.entries,
            state.confirmation,
            observed.basis,
          );
          return settle(
            result,
            { operation: "application-write", entries: state.entries },
            {
              saved: "Saved after approval",
              interpretations: state.interpretations,
              reapproval: true,
              ...(state.note === undefined ? {} : { note: state.note }),
            },
          );
        }
        case "assembly-repair": {
          if (!state.repairs.some((repair) => repair === key)) return unknown();
          signal.throwIfAborted();
          if (key === "detach") {
            const assemblyMutation = { id: state.id };
            const result = await mutateAssembly(
              host,
              target,
              input.sessionId,
              assemblyMutation,
              undefined,
              observed.basis,
              "catalog-assembly-detach",
            );
            return settle(
              result,
              { operation: "catalog-assembly-detach", assemblyMutation },
              {
                saved: `Detached assembly ${state.id}; every part is kept as a template instance`,
                interpretations: [],
              },
            );
          }
          const assemblyMutation: AssemblyMutation = {
            id: state.id,
            repair: { kind: "replace" },
          };
          const result = await mutateAssembly(
            host,
            target,
            input.sessionId,
            assemblyMutation,
            undefined,
            observed.basis,
          );
          // A record accepted history cannot restore leaves the detach, asked the same way.
          return (
            assemblyRecordQuestion(result) ??
            settle(
              result,
              { operation: "catalog-assembly-update", assemblyMutation },
              {
                saved: `Restored the record of assembly ${state.id}; its parts are unchanged. Send the request again to change it`,
                interpretations: [],
              },
            )
          );
        }
        case "instance-approval":
        case "assembly-approval": {
          if (key !== "approve" && key !== "reject") return unknown();
          // A detach's first submission left its marker edit in the working draft: Reject discards that draft, and Approve is its Accept.
          const held = isDetachApproval(state);
          signal.throwIfAborted();
          if (key === "reject") {
            const dropped = held ? await discard(host, target, input.sessionId) : undefined;
            if (dropped !== undefined && dropped.status !== "discarded")
              return refuse(refusedSave(dropped));
            // Only a held detach's Cancel reaches here.
            return finish(
              `${cancelled ? "Dropped the question" : "Rejected"}; ${held ? "the detach was discarded and nothing was saved" : "nothing was saved"}`,
              { kind: "done", ...(cancelled ? { dropped: true as const } : {}) },
            );
          }
          const submission =
            state.kind === "instance-approval"
              ? { operation: state.operation, instanceMutation: state.instanceMutation }
              : { operation: state.operation, assemblyMutation: state.assemblyMutation };
          const result = held
            ? await accept(host, target, input.sessionId, state.confirmation)
            : state.kind === "instance-approval"
              ? await mutateInstance(
                  host,
                  target,
                  input.sessionId,
                  state.instanceMutation,
                  state.confirmation,
                  observed.basis,
                  state.operation,
                )
              : await mutateAssembly(
                  host,
                  target,
                  input.sessionId,
                  state.assemblyMutation,
                  state.confirmation,
                  observed.basis,
                  state.operation,
                );
          return settle(result, submission, {
            saved: "Saved after approval",
            interpretations: state.interpretations,
            reapproval: true,
            ...(state.fingerprint.catalog === undefined
              ? {}
              : { catalog: state.fingerprint.catalog }),
          });
        }
        case "partial": {
          if (key === "discard")
            return finish("Discarded the part that could be built; nothing was kept", {
              kind: "done",
            });
          if (key !== "keep") return unknown();
          signal.throwIfAborted();
          const wrote = await mutate(host, target, input.sessionId, state.fills, {
            draftOnly: true,
          });
          trace.result = resultSummary(wrote);
          if (wrote.status !== "drafted") return refuse(refusedSave(wrote));
          return finish(
            `Kept as a working draft, not saved: ${(wrote.templates ?? []).map(outcomeName).join(", ")}`,
            { kind: "done" },
          );
        }
        case "dirty-draft":
          if (key === "keep-editing")
            return finish("Kept editing; the working draft was not saved", { kind: "done" });
          if (key !== "accept") return unknown();
          signal.throwIfAborted();
          return settle(
            await accept(host, target, input.sessionId),
            { operation: "accept-draft" },
            { saved: "Accepted the working draft", interpretations: state.interpretations },
          );
        case "collection":
          // Its answer needs the catalog the question was asked over (`resume`).
          return refuse(classifierStale("unreadable", "the question's catalog was not read"));
        case "approval": {
          if (key === "reject") return finish("Rejected; nothing was saved", { kind: "done" });
          if (key !== "approve") return unknown();
          // A new collection's approvals carry a catalog and are answered by `resume`.
          if (state.operation === "collection-and-page" || state.collection !== undefined)
            return refuse(classifierStale("unreadable", "the question's catalog was not read"));
          signal.throwIfAborted();
          const confirmation = {
            assessmentId: state.confirmation.assessmentId,
            reasons: state.confirmation.reasons,
          };
          const result =
            state.operation === "accept-draft"
              ? await accept(host, target, input.sessionId, confirmation)
              : await mutate(host, target, input.sessionId, state.fills, { confirmation });
          return settle(
            result,
            state.operation === "accept-draft"
              ? { operation: "accept-draft" }
              : { operation: "catalog-instance-create-set", fills: state.fills },
            {
              saved: "Saved after approval",
              ...(state.fingerprint.catalog === undefined
                ? {}
                : { catalog: state.fingerprint.catalog }),
              interpretations: state.interpretations,
              reapproval: true,
            },
          );
        }
      }
    };

    // A pick or confirm answer answers the newest pending question (the host checked its turn and
    // kind) as the option key resuming reads; an input form's `{ value }` is resumed by the
    // collection flow or as an edit's targets. If the head or the draft changed since the question, it is stale; a question
    // that needs no catalog (the draft's Accept) is answered without one.
    const answered =
      input.answer === undefined
        ? undefined
        : input.pending === null || input.pending.turnId !== input.answer.turnId
          ? refuse(
              classifierStale("superseded", "the question is no longer the conversation's newest"),
            )
          : {
              key: cancelled
                ? CONFIRM_REJECT
                : "value" in input.answer.answer
                  ? { value: input.answer.answer.value }
                  : (answerKey(input.pending.pending.form, input.answer.answer) ??
                    refuse(
                      classifierStale("unreadable", "the answer does not fit this question's form"),
                    )),
              state: pendingState(input.pending),
            };
    if (answered !== undefined) {
      const changed = basisChanged(answered.state.fingerprint, observed);
      if (changed !== undefined)
        return refuse(
          classifierStale(
            changed,
            `the ${changed === "head" ? "saved head" : "working draft"} changed since the question`,
          ),
        );
      if (
        answered.state.fingerprint.catalog === undefined &&
        answered.state.kind !== "tie" &&
        answered.state.kind !== "missing-slot"
      ) {
        return typeof answered.key === "string"
          ? answerDirect(answered.state, answered.key)
          : refuse(classifierStale("unreadable", "the answer does not fit this question's form"));
      }
    }

    // A draft whose head moved cannot take fills; say so before asking the classifier anything.
    if (observed.draft.invalidated) {
      return refuse(
        target.kind === "program"
          ? staleHead(
              target.programId,
              observed.basis.kind === "program" ? observed.basis.head : null,
            )
          : coded(
              "KST_SOURCE_TARGET_STALE",
              "user",
              "The project basis moved; reread before filling",
              "reread-source-basis",
              { reason: "expected-hash" },
            ),
      );
    }
    const port = await options.catalog({ target: input.target, observed });
    if ("refused" in port) {
      const refused = catalogRefused(port);
      // A held history-sourced start refuses every catalog read, before anything is written: its
      // agent repairs it. The reason is the hold's message, as an uncovered request's is its own.
      if (input.route === "classifier-then-agent" && heldHistoryStart(refused))
        return finish(
          `Handed to Pi: ${refused.message}`,
          handoffNext({
            original: input.message,
            ...(input.generation === undefined
              ? {}
              : { instructions: input.generation.instructions, runLine: input.generation.runLine }),
            interpretations: [],
            reason: refused.message,
            target: input.target,
            basis: observed.basis,
            draft: observed.draft,
            wrote: false,
          }),
        );
      return refuse(refused);
    }
    opened.push(port);
    const catalog = withClassifierRecipesV1(port, host, target, input.sessionId, observed);
    const pool = await buildClassifierConstructionPool(
      catalog,
      options.client.configuration.maxChoiceOptions,
    );
    if ("refused" in pool) return refuse(catalogRefused(pool));
    trace.constructions = pool.constructions.map((construction) => ({
      id: construction.id,
      label: traceText(constructionLabel(construction)),
    }));
    const exported = [
      ...new Set(
        observed.files.flatMap((file) =>
          [...file.source.matchAll(EXPORTED)].map((match) => match[1]!),
        ),
      ),
    ];
    let catalogPrint: string | undefined;
    /** The schema facts as the turn's questions offer them: the construction pool. */
    const catalogDigest = (): string => (catalogPrint ??= digest(pool.constructions));
    const exists = observed.basis.kind === "project" || observed.basis.intent === "update";

    /**
     * The application graph of a project turn, read once: after the direct-response paths and the
     * catalog, at the attachment's observed basis, which is checked before any field is used. Round
     * 1's overview and the scope round share it; a read that fails runs the turn without either,
     * and says why.
     */
    let pageTable: RoutePageTableV1 | undefined;
    /** The Router table's pages and menu labels, read once for the turn: the scope nodes' labels and the page question share them. */
    const routePageTable = (semantic: SourceFactsV1): RoutePageTableV1 =>
      (pageTable ??= routePagesV1(semantic));
    const routePages = (): readonly RoutePageV1[] =>
      observed.semantic === undefined ? [] : routePageTable(observed.semantic).pages;
    let graphRead: Promise<ClassifierGraphRead> | undefined;
    const readGraph = (): Promise<ClassifierGraphRead> =>
      (graphRead ??= readClassifierGraph({
        host,
        target,
        attachmentKey: input.sessionId,
        observed,
        signal,
        pages: routePages,
      }).then((read) => {
        if ("fallback" in read) recordScopeFallback(trace, read.fallback);
        return read;
      }));

    // A new collection: its questions, its review and its one save.
    type NewCollectionConstruction = ClassifierConstruction & {
      readonly newCollection: NewCollectionV1;
    };
    const collectionPrint = (): ClassifierFingerprint => ({
      ...basisPrint(observed),
      catalog: catalogDigest(),
    });
    const decisionsOf = (
      answers: ReadonlyMap<string, ClassifierAnswer>,
    ): CollectionDecisionsV1 => ({
      choice: (id) => {
        const answer = answers.get(id);
        return answer?.type === "choice" ? decide(answer, rule) : undefined;
      },
      noul: (id) => {
        const answer = answers.get(id);
        return answer?.type === "noul" ? decideNoul(answer.noul, rule) : undefined;
      },
      yes: (id) => {
        const answer = answers.get(id);
        return answer?.type === "noul" ? answer.noul : undefined;
      },
      decide: (yes) => decideNoul(yes, rule),
    });
    /**
     * The next question of a new collection's plan: its fields form, the classifier's layout (the list page's
     * title and detail fields, prefilling the pages form), its pages form, or the review once
     * everything is settled.
     */
    const continueCollection = async (
      construction: NewCollectionConstruction,
      start: CollectionPlanV1,
      request: string,
    ): Promise<ClassifierTurnOutcome> => {
      let plan = start;
      for (;;) {
        const step = nextCollectionStepV1(plan);
        if (step.kind === "layout") {
          const book = new QuestionBook(options.client.configuration.maxChoiceOptions);
          const asked = askCollectionLayoutV1(book, construction.id, plan);
          const ids = Object.values(asked);
          const answers = await ask(
            book,
            ids,
            {
              latest_message: request,
              new_collection: {
                name: plan.name ?? null,
                fields: plan.fields.map((field) => field.name),
              },
            },
            "classifier-collection-layout",
            input,
            trace,
            (refusal) =>
              refuse(classifierControllerFault("over-budget", overBudget(book, refusal))),
          );
          trace.questions.push(
            ...ids.map((id) => {
              const entry = book.entries.get(id)!;
              const answer = answers.get(id);
              return {
                id,
                group: entry.group,
                label: traceText(entry.label),
                type: entry.question.type,
                ...(answer === undefined ? {} : { answer: answerSummary(answer, entry) }),
                used: true,
              };
            }),
          );
          trace.questionCount += ids.length;
          const read = interpretCollectionLayoutV1(asked, decisionsOf(answers), plan);
          if ("unanswered" in read)
            return refuse(
              classifierControllerFault(
                "invalid-answer",
                `the classifier gave no answer for ${book.entries.get(read.unanswered)!.label}`,
              ),
            );
          plan = read.plan;
          continue;
        }
        const interpretations = collectionInterpretationsV1(plan);
        trace.interpretations = interpretations.map((line) => traceText(line));
        if (step.kind === "review") {
          const named = plan as CollectionPlanV1 & { readonly name: string };
          let fills: readonly SourceTargetTemplateSetEntryV1[];
          if (named.blueprint !== undefined)
            fills = [collectionBlueprintFillV1({ ...named, blueprint: named.blueprint })];
          else {
            const made = await collectionFillsV1(
              named,
              construction,
              observed.files.map((file) => file.path),
              catalog.pageFiles?.bind(catalog),
            );
            fills = [made.collection, ...made.pages];
          }
          return finish(
            `Asked to review the new collection ${named.name}`,
            { kind: "pending" },
            confirmQuestion(
              `Review the new collection ${named.name}`,
              traceText(collectionReviewV1(named, construction.newCollection.targets), 16 * 1024),
              {
                format: PENDING_FORMAT,
                kind: "approval",
                operation: "collection-and-page",
                fingerprint: { ...collectionPrint() },
                fills: fills as unknown as JsonValue,
                interpretations,
                collection: { plan: named, request } as unknown as JsonValue,
              },
            ),
          );
        }
        const existing = construction.newCollection.targets;
        const question =
          step.kind === "fields"
            ? "Name the new collection and its fields"
            : plan.blueprint === undefined
              ? `Choose the page of ${plan.name}`
              : `Choose the fields ${plan.blueprint.name} uses`;
        return finish(
          `Asked: ${question}`,
          { kind: "pending" },
          inputQuestion(
            question,
            step.kind === "fields"
              ? collectionFieldsFormV1(plan, existing)
              : collectionPagesFormV1(plan),
            {
              format: PENDING_FORMAT,
              kind: "collection",
              request,
              fingerprint: { ...collectionPrint() },
              plan: plan as unknown as JsonValue,
              step: step.kind,
              existing: [...existing],
              interpretations,
            },
            step.kind === "fields" ? step.note : undefined,
          ),
        );
      }
    };
    /** The construction a resumed plan belongs to: its blueprint, or the `Collection` preset. */
    const newCollection = (plan: CollectionPlanV1): NewCollectionConstruction =>
      (pool.constructions.find(
        (construction) =>
          construction.newCollection !== undefined &&
          construction.blueprint?.name === plan.blueprint?.name,
      ) as NewCollectionConstruction | undefined) ??
      refuse(classifierStale("schema", "the building blocks no longer offer a new collection"));
    /** A new collection's form answer; the host checked it (`checkClassifierFormValue`), so issues here refuse. */
    const answerCollection = async (
      state: Extract<ClassifierPendingState, { kind: "collection" }>,
      value: JsonValue,
    ): Promise<ClassifierTurnOutcome> => {
      const next = answerCollectionStepV1(state.plan, state.step, state.existing, value);
      if ("issues" in next)
        return refuse(
          classifierStale(
            "unreadable",
            `the form's values do not pass its check (expected ${next.issues[0]!.expected})`,
          ),
        );
      return continueCollection(newCollection(next.plan), next.plan, state.request);
    };
    /**
     * Approve of a new collection's review, or of its gate approval: the collection and its pages
     * save as one create set, whose pages are formed against the schema the
     * collection adds. A name the save refuses as taken (KST_COLLECTION_DECLARATIONS_INVALID duplicate-collection, KST_DATABASE_IDENTIFIER_INVALID), or for a blueprint as
     * an existing collection it cannot borrow (KST_BLUEPRINT_COLLECTION_MISMATCH), re-shows the fields form once.
     */
    const saveCollection = async (
      state: Extract<ClassifierPendingState, { kind: "approval" }> & {
        readonly collection: ReviewedCollection;
      },
    ): Promise<ClassifierTurnOutcome> => {
      const { plan, request } = state.collection;
      const confirmation =
        state.operation === "collection-and-page"
          ? undefined
          : { assessmentId: state.confirmation.assessmentId, reasons: state.confirmation.reasons };
      signal.throwIfAborted();
      const result = await mutate(
        host,
        target,
        input.sessionId,
        state.fills,
        confirmation === undefined ? {} : { confirmation },
      );
      trace.interpretations = state.interpretations.map((line) => traceText(line));
      // KST_COLLECTION_DECLARATIONS_INVALID also refuses other collection declaration faults: only its duplicate-collection reason is a taken name.
      const taken =
        result.status === "refused"
          ? result.diagnostics.find(
              (row) =>
                (row.code === "KST_COLLECTION_DECLARATIONS_INVALID" &&
                  row.repair?.params?.reason === "duplicate-collection") ||
                row.code === "KST_DATABASE_IDENTIFIER_INVALID" ||
                (plan.blueprint !== undefined && row.code === "KST_BLUEPRINT_COLLECTION_MISMATCH"),
            )
          : undefined;
      if (taken !== undefined) {
        trace.result = resultSummary(result);
        if (plan.taken !== undefined) return refuse(taken as unknown as ClassifierDiagnostic);
        // The fields form again, with a note; the check refuses the taken name.
        const { name, ...rest } = plan;
        return continueCollection(
          newCollection(plan),
          { ...rest, taken: name, fieldsDone: false },
          request,
        );
      }
      const pages = state.fills.length - 1;
      // A blueprint's create: its assembly with the created parts by name; a collection part may have borrowed an existing collection.
      const created = result.templates?.[0];
      const borrowed =
        plan.blueprint !== undefined &&
        created !== undefined &&
        "parts" in created &&
        created.parts.some((part) => "state" in part);
      const names = (result.templates ?? []).map(outcomeName).join(", ");
      const what =
        plan.blueprint === undefined
          ? `the collection ${plan.name}${pages === 0 ? "" : pages === 1 ? " and its page" : " and its pages"}`
          : `${plan.blueprint.name} ${borrowed ? "over the existing" : "with the new"} collection ${plan.name}`;
      return settle(
        result,
        {
          operation: "catalog-instance-create-set",
          fills: state.fills,
          collection: state.collection,
        },
        {
          saved: `Created ${what}${names === "" ? "" : ` (${names})`}.`,
          catalog: catalogDigest(),
          interpretations: state.interpretations,
          ...(confirmation === undefined ? {} : { reapproval: true as const }),
        },
      );
    };

    /**
     * Resume `state` with `key` fixed (an option key, or an input form's value), unless the basis or
     * the schema changed since the question.
     */
    const resume = async (
      state: ClassifierPendingState,
      key: string | { readonly value: JsonValue },
      reply?: { readonly answer: ClassifierAnswer; readonly record: ClassifierPendingRecord },
    ): Promise<ClassifierTurnOutcome> => {
      const changed =
        basisChanged(state.fingerprint, observed) ??
        (state.fingerprint.catalog !== undefined && state.fingerprint.catalog !== catalogDigest()
          ? ("schema" as const)
          : undefined);
      if (changed !== undefined) {
        return refuse(
          classifierStale(
            changed,
            changed === "schema"
              ? "the building blocks or the schema changed since the question"
              : `the ${changed === "head" ? "saved head" : "working draft"} changed since the question`,
          ),
        );
      }
      // An input form takes only a value, and a value answers only an input form. A collection's
      // places step is a form when it offers a switch and a confirmation when it offers none.
      const valued =
        state.kind === "collection" ||
        state.kind === "edit-targets" ||
        (state.kind === "collection-fields" && (state.step === "rows" || state.offered.length > 0));
      if (valued !== (typeof key !== "string")) {
        return refuse(
          classifierStale("unreadable", "the answer does not fit this question's form"),
        );
      }
      if (state.kind === "collection-fields") {
        // The host checked a form's value (`checkClassifierFormValue`), so issues here refuse. The answer
        // is kept under the collection's key, and the turn replays to the next step or the save.
        const unfit = (expected: string): never =>
          refuse(
            classifierStale(
              "unreadable",
              `the form's values do not pass its check (expected ${expected})`,
            ),
          );
        const held = state.edit.editFields ?? {};
        const replay = (answer: ClassifierFieldsAnswer) =>
          evaluate({
            message: state.request,
            pending: null,
            prior: state.decisions,
            ...state.edit,
            editFields: { ...held, [state.target]: answer },
          });
        if (state.step === "rows") {
          const { value } = key as { readonly value: JsonValue };
          const checked = answerCollectionRowsV1(state.existing, state.taken, value);
          if ("issues" in checked) return unfit(checked.issues[0]!.expected);
          return replay({ collection: state.collection, rows: value });
        }
        if (typeof key === "string") {
          // The confirmation's Reject is the step's cancel: nothing was changed, and nothing is handed on.
          if (key === CONFIRM_REJECT)
            return finish("Cancelled; no field was added and nothing was changed", {
              kind: "done",
              dropped: true,
            });
          if (key !== CONFIRM_APPROVE)
            return refuse(
              classifierStale("unreadable", `"${key}" is not an option of this question`),
            );
          return replay({ ...held[state.target]!, places: [] });
        }
        const read = readPlacesAnswer(state.offered, key.value);
        if ("issues" in read) return unfit(read.issues[0]!.expected);
        return replay({ ...held[state.target]!, places: read.on });
      }
      if (state.kind === "edit-targets") {
        // The host checked the answer (`checkClassifierFormValue`), so issues here refuse. The picks replay
        // the turn as its targets; "something not listed" leaves the classifier there, beside a pick too.
        const read = readTargetsAnswer(state.offered, (key as { readonly value: JsonValue }).value);
        if ("issues" in read)
          return refuse(
            classifierStale(
              "unreadable",
              `the form's values do not pass its check (expected ${read.issues[0]!.expected})`,
            ),
          );
        // On the form of a tied target question, whose decision is its tied keys, "something not
        // listed" alone is that question's "none of these": the turn replays from there, on to
        // the component question when the shortlist leaves elements out. What the form offered is
        // declined for that replay, and no state stores it: every state after the replay has a
        // chosen target or ends the request.
        // A tied target question of any tier reads the same way: its "none" widens to the next tier.
        // An unsure "none" on the project-wide question asks the form too, before the component
        // question, and its decision stays "none".
        const page = {
          ...(state.editPage === undefined ? {} : { editPage: state.editPage }),
          ...(state.editWidened === true ? { editWidened: true as const } : {}),
          ...(state.editGraph === undefined ? {} : { editGraph: state.editGraph }),
        };
        // The scoped candidate round's form: "something not
        // listed" reruns the candidate round over every candidate; the widened form starts with the switches the user turned on.
        if (read.notListed && state.editScoped === true) {
          return evaluate({
            message: state.request,
            pending: null,
            prior: state.decisions,
            ...page,
            editWidened: true,
            ...(read.picks.length === 0 ? {} : { editOn: read.picks }),
          });
        }
        // A page tier's pick whose look-alike form the user declines widens the same way. The
        // form names its tier: other tiers' answers in the decisions (a tie the page answer set aside) are not it.
        const tied = state.editTier;
        if (read.notListed && read.picks.length === 0 && tied !== undefined) {
          return evaluate({
            message: state.request,
            pending: null,
            prior: { ...state.decisions, [tied]: EDIT_NONE },
            editDeclined: state.offered,
            ...page,
          });
        }
        return evaluate({
          message: state.request,
          pending: null,
          prior: state.decisions,
          editTargets: read.picks,
          editPicked: true,
          ...(read.notListed ? { editUnlisted: true as const } : {}),
          ...page,
        });
      }
      if (typeof key !== "string")
        return answerCollection(
          state as Extract<ClassifierPendingState, { kind: "collection" }>,
          key.value,
        );
      if (state.kind === "instance-repair") {
        if (key === "replace")
          return evaluate({
            message: state.request,
            pending: null,
            prior: state.decisions,
            editRepair: "replace",
            ...state.edit,
          });
        if (key !== "detach")
          return refuse(classifierStale("unreadable", "the repair named no option"));
        const instanceMutation = { id: state.id };
        signal.throwIfAborted();
        const result = await mutateInstance(
          host,
          target,
          input.sessionId,
          instanceMutation,
          undefined,
          observed.basis,
          "catalog-instance-detach",
        );
        return settle(
          result,
          { operation: "catalog-instance-detach", instanceMutation },
          {
            saved:
              "Detached the template instance; its source is kept and the requested change was not made",
            catalog: catalogDigest(),
            interpretations: [],
          },
        );
      }
      if (state.kind === "shared-slot") {
        const repair = state.editRepair === undefined ? {} : { editRepair: state.editRepair };
        // This part only: the same edit, sent with `override`.
        if (key === "part")
          return evaluate({
            message: state.request,
            pending: null,
            prior: state.decisions,
            ...repair,
            ...state.edit,
            editOverride: { ...state.edit.editOverride, [state.target]: true },
          });
        if (key !== "assembly" || state.assemblyParam === undefined)
          return refuse(classifierStale("unreadable", "the question named no such option"));
        // The whole assembly: the same request as an edit of the parameter, whose value and review are asked anew.
        // A target chosen among the candidates has its questions under its own ids. The single path's
        // conflict answers are numbered and are dropped; among several targets a conflict answer is
        // kept: it is under its own assembly's target and address, this target had none as an
        // instance update, and its change does not alter another assembly's update.
        const id = (base: string): string =>
          state.edit.editTargets === undefined ? base : editTargetQuestionId(state.target, base);
        const kept = Object.fromEntries(
          Object.entries(state.decisions).filter(
            ([asked]) =>
              !asked.startsWith(id("edit-value-")) &&
              !/^(?:edit-conflict-|review\d+-)/u.test(asked),
          ),
        );
        return evaluate({
          message: state.request,
          pending: null,
          prior: { ...kept, [id("edit-slot")]: state.assemblyParam },
          ...state.edit,
        });
      }
      if (state.kind === "element-scope") {
        // One of several things left as it is drops the whole request: its changes are saved
        // together or not at all. A value is changed only on its own.
        if (key === "leave")
          return finish(
            state.subject === "value"
              ? "Left the value as it is; nothing was changed"
              : state.edit.editTargets !== undefined && state.edit.editTargets.length > 1
                ? "Left the element as it is; none of the request's changes was made"
                : "Left the element as it is; nothing was changed",
            { kind: "done" },
          );
        if (key !== "all")
          return refuse(classifierStale("unreadable", "the question named no such option"));
        return evaluate({
          message: state.request,
          pending: null,
          prior: state.decisions,
          ...state.edit,
          editScope: { ...state.edit.editScope, [state.target]: "all" },
        });
      }
      if (state.kind === "approval" && key === "approve" && state.collection !== undefined)
        return saveCollection({ ...state, collection: state.collection });
      if (state.kind !== "tie" && state.kind !== "missing-slot") return answerDirect(state, key);
      // Replay the question's turn from its recorded decisions with this answer fixed. The user's
      // "nothing" on a review's part-not-done tie settles the review: its next step is read as
      // "nothing missing" in this replay and every later one.
      const review = /^(review\d+)-leftover$/u.exec(state.question)?.[1];
      const settled =
        review !== undefined && key === REVIEW_NOTHING
          ? { [`${review}-next`]: REVIEW_NOTHING }
          : {};
      return evaluate({
        message: state.request,
        prior: { ...state.decisions, [state.question]: key, ...settled },
        pending: state.answering ?? null,
        ...(state.editRepair === undefined ? {} : { editRepair: state.editRepair }),
        ...state.edit,
        ...(reply === undefined ? {} : { reply }),
      });
    };

    /**
     * Round 1, interpretation, review, placement and the result. `prior` holds the
     * decisions of a resumed question's turn: they are reused, and only questions that turn never
     * asked are sent to the classifier. `pending` is the newest record's question, offered to a typed reply.
     */
    const evaluate = async (plan: {
      readonly message: string;
      readonly prior?: Readonly<Record<string, ClassifierDecision>>;
      readonly editRepair?: "replace";
      /** Template instances whose shared slot changes in that part only (KST_ASSEMBLY_SHARED_PARAM_SLOT), by candidate key. */
      readonly editOverride?: Readonly<Record<string, true>>;
      /** Elements and values that change in every place they appear (the `element-scope` question's answer), by candidate key. */
      readonly editScope?: Readonly<Record<string, "all">>;
      /** The things the edit changes, chosen by the turn this one resumes or picked in the user's form: neither is asked again. */
      readonly editTargets?: ClassifierEditTargets;
      /** The user's form says the request also changes something that is not listed. */
      readonly editUnlisted?: true;
      /** The user picked `editTargets` in the form, not the classifier. */
      readonly editPicked?: true;
      /** The candidates a tied target question's form offered and the user declined: this replay offers none of them, and the element it settles on is a chosen target. */
      readonly editDeclined?: readonly string[];
      /** The add-fields forms answered so far, by collection candidate key. */
      readonly editFields?: Readonly<Record<string, ClassifierFieldsAnswer>>;
      /** The page context the resumed question was asked with. */
      readonly editPage?: string;
      /** The scoped candidate round's form was answered "something not listed": no scope this turn (`ClassifierEditAnswers.editWidened`). */
      readonly editWidened?: true;
      /** The switches the user turned on beside that "something not listed": the widened form starts with them on. */
      readonly editOn?: readonly string[];
      /** Whether the resumed turn's targeting read the application graph (`ClassifierEditAnswers.editGraph`). */
      readonly editGraph?: boolean;
      readonly pending: ClassifierAnswering | null;
      /** A typed reply's answer to the question being resumed (shown in the trace). */
      readonly reply?: {
        readonly answer: ClassifierAnswer;
        readonly record: ClassifierPendingRecord;
      };
    }): Promise<ClassifierTurnOutcome> => {
      const { message } = plan;
      /**
       * The page context of this request: a new request's own, else the one its resumed
       * question was asked with; a replay of a question asked without one has none, whatever page a
       * typed reply carries.
       */
      const pageId = plan.prior === undefined ? input.page?.candidates.snapshotId : plan.editPage;
      /** What every state that replays this turn keeps of its context: the page, and whether its targeting read the graph (`graphMode`). */
      const replayContext = (): { readonly editPage?: string; readonly editGraph?: boolean } => ({
        ...(pageId === undefined ? {} : { editPage: pageId }),
        ...(graphMode === undefined ? {} : { editGraph: graphMode }),
      });
      const spans = buildClassifierSpanPool(message, options.spans);
      trace.spans = {
        count: spans.spans.length,
        omitted: spans.omitted,
        numbers: spans.numbers.length,
        dates: spans.dates.length,
      };
      const bare = {
        latest_message: message,
        conversation: input.conversation.entries.map((entry) => ({ ...entry })),
        ...(input.conversation.omitted === 0
          ? {}
          : { earlier_messages_omitted: input.conversation.omitted }),
        program: {
          target: input.target,
          exists,
          modules: observed.files.map((file) => file.path),
          exports: exported,
        },
        building_blocks: pool.constructions.map(
          (construction) =>
            `${constructionLabel(construction)}: ${describeConstruction(construction)}`,
        ),
        ...(plan.pending === null
          ? {}
          : { pending_question: pendingQuestionView(withSentValues(plan.pending)) }),
      };
      // The application's overview rides in every state of the turn, a resumed question's included.
      // It is cut to a quarter of the room the state leaves under the state-plus-question limit,
      // and to `APPLICATION_OVERVIEW_MAX_BYTES`.
      const graph = target.kind === "project" ? await readGraph() : undefined;
      /**
       * Whether this turn's targeting reads the graph: a new turn's read decides; a replay follows
       * the turn it resumes, whatever the read gives now (`targetingGraph`). The overview above is
       * state, not targeting: it is the read's whenever it succeeds.
       */
      const graphMode =
        graph === undefined ? undefined : (plan.editGraph ?? !("fallback" in graph));
      const room =
        2 *
        (options.client.configuration.maxStateAndQuestionTokens -
          estimateClassifierTokens(JSON.stringify(bare)));
      const application =
        graph === undefined || "fallback" in graph
          ? undefined
          : classifierApplicationOverviewV1(
              graph.index,
              graph.nodes,
              Math.min(APPLICATION_OVERVIEW_MAX_BYTES, Math.floor(room / 4)),
            );
      const state = application === undefined ? bare : { ...bare, application };

      // Round 1. The book is rebuilt identically for a resumed question (same basis, message and catalog).
      const book = new QuestionBook(options.client.configuration.maxChoiceOptions);
      const kindId = kindQuestion(book, plan.pending !== null);
      const leftoverId = leftoverQuestion(book, spans);
      const members = pool.constructions.map((construction) => ({
        construction,
        id: memberQuestion(book, construction),
      }));
      const asked = new Map<string, Asked[]>(
        pool.constructions.map((construction) => [
          construction.id,
          askSlots(book, construction, construction.slots, spans, "", childListPositions),
        ]),
      );
      const slotIds = (construction: ClassifierConstruction, from = asked.get(construction.id)!) =>
        questionIds(from);
      const answerId =
        plan.pending !== null
          ? pendingAnswerQuestion(book, plan.pending.pending)
          : plan.reply !== undefined
            ? pendingAnswerQuestion(book, plan.reply.record.pending)
            : undefined;
      const firstIds = [
        kindId,
        leftoverId,
        ...(plan.pending === null ? [] : [answerId!]),
        ...members.map((member) => member.id),
      ];
      // A RouteParam's slots follow its placement, so round 1 never asks them speculatively.
      const allIds = [
        ...firstIds,
        ...pool.constructions
          .filter((construction) => construction.routeParam === undefined)
          .flatMap((construction) => slotIds(construction)),
      ];
      const answers = new Map<string, ClassifierAnswer>();
      /** RouteParam constructions placed first, by construction id. */
      const routePlaced = new Map<string, RoutePlaced>();
      const merge = (more: ReadonlyMap<string, ClassifierAnswer>): void => {
        for (const [id, answer] of more) answers.set(id, answer);
      };
      /** A resumed turn's recorded decisions for `ids` (questions are added as the replay reaches them). */
      const recall = (ids: Iterable<string>): void => {
        if (plan.prior === undefined) return;
        for (const id of ids) {
          const decision = plan.prior[id];
          const entry = book.entries.get(id);
          if (decision !== undefined && entry !== undefined && !answers.has(id))
            answers.set(id, decisionAnswer(entry.question.type, decision, rule));
        }
      };
      const used = new Set<string>(
        answerId === undefined || plan.reply === undefined ? [] : [answerId],
      );
      const reader = {
        rule,
        get(id: string) {
          used.add(id);
          return answers.get(id);
        },
      };
      const questionRow = (id: string): TraceQuestion => {
        const entry = book.entries.get(id)!;
        const answer = answers.get(id);
        return {
          id,
          group: entry.group,
          label: traceText(entry.label),
          type: entry.question.type,
          ...(answer === undefined ? {} : { answer: answerSummary(answer, entry) }),
          used: used.has(id),
        };
      };
      /** The questions asked: sent this turn, or recalled from a resumed question's turn. Speculative ones a split round never sent are left out. */
      const recordQuestions = (): void => {
        const ids = [...book.entries.keys()].filter((id) => answers.has(id));
        trace.questions = ids.slice(0, TRACE_MAX_QUESTIONS).map(questionRow);
        trace.questionCount = ids.length;
        if (ids.length > TRACE_MAX_QUESTIONS) trace.truncated = true;
      };
      const failed = (diagnostic: ClassifierDiagnostic): never => {
        recordQuestions();
        return refuse(diagnostic);
      };
      /**
       * The graph the scope round and a named page's closure read: a new turn's read; a replay
       * of a turn that ran without the graph runs without it too, traced as `replay`; one whose turn
       * read it and cannot read it again refuses, as an answer given in that scope cannot be read in another.
       */
      const targetingGraph = async (): Promise<ClassifierGraphRead> => {
        if (plan.editGraph === false) {
          recordScopeFallback(trace, { reason: "replay" });
          return { fallback: { reason: "replay" } };
        }
        const read = await readGraph();
        if ("fallback" in read && plan.editGraph === true)
          return failed(
            classifierStale(
              "unreadable",
              "the application graph the question was asked with cannot be read again",
            ),
          );
        return read;
      };
      /**
       * What a handoff says the user asked. A turn that resumes an answered question hands over the
       * request the question was asked for: an option's label is no request, and a typed reply is
       * given beside the request, not in its place.
       */
      const requested =
        plan.prior === undefined
          ? { original: input.message }
          : {
              original: message,
              ...(input.answer !== undefined || input.pending === null
                ? {}
                : { reply: { asked: askedOf(input.pending.pending), text: input.message } }),
            };
      /** Beyond what the classifier can be asked: `classifier-only` refuses; `classifier-then-agent` hands the request to Pi, writing nothing. */
      const beyondClassifier = (diagnostic: ClassifierDiagnostic): never => {
        recordQuestions();
        if (input.route === "classifier-only") refuse(diagnostic);
        throw new Ended(
          finish(
            `Handed to Pi: ${diagnostic.message}`,
            handoffNext({
              ...requested,
              interpretations: trace.interpretations,
              reason: diagnostic.message,
              target: input.target,
              basis: observed.basis,
              draft: observed.draft,
              wrote: false,
              ...(input.generation === undefined
                ? {}
                : {
                    instructions: input.generation.instructions,
                    runLine: input.generation.runLine,
                  }),
            }),
          ),
        );
      };
      const unfit = (refusal: ClassifierPackRefusal): never =>
        beyondClassifier(classifierControllerFault("over-budget", overBudget(book, refusal)));
      const askAll = async (
        ids: readonly string[],
        stateNow: unknown,
        purpose: string,
      ): Promise<void> => merge(await ask(book, ids, stateNow, purpose, input, trace, unfit));
      if (plan.prior !== undefined) {
        recall(book.entries.keys());
        if (plan.reply !== undefined) answers.set(answerId!, plan.reply.answer);
      } else {
        // One request when every question fits it; otherwise membership first, then only the chosen constructions' slots.
        const whole = pack(book, allIds, state, input);
        if ("chunks" in whole && whole.chunks.length === 1)
          merge(await send(book, whole.chunks, whole.state, "classifier-round-1", input, trace));
        else await askAll(firstIds, state, "classifier-round-1-membership");
      }
      /** Slot answers of `constructions` not asked yet, in construction order. */
      const ensureSlots = async (
        constructions: readonly ClassifierConstruction[],
        purpose: string,
        stateNow: unknown,
        idsOf: (construction: ClassifierConstruction) => readonly string[] = slotIds,
      ): Promise<void> => {
        const missing = (construction: ClassifierConstruction) => {
          recall(idsOf(construction));
          return idsOf(construction).filter((id) => !answers.has(id));
        };
        const batched = constructions.flatMap(missing);
        if (batched.length > 0) await askAll(batched, stateNow, purpose);
      };

      /** Position choices precede selected items' slots, including resumed and review branches. */
      const ensureChildren = async (
        constructions: readonly ClassifierConstruction[],
        purpose: string,
        stateNow: unknown,
        from: (construction: ClassifierConstruction) => readonly Asked[] = (construction) =>
          asked.get(construction.id)!,
      ): Promise<void> => {
        for (let round = 0; ; round += 1) {
          input.signal.throwIfAborted();
          const before = book.entries.size;
          for (const construction of constructions)
            await resolveSelectedChildren(
              book,
              construction,
              from(construction),
              spans,
              reader,
              childListPositions,
            );
          if (book.entries.size === before) return;
          if (round >= childSlotRounds) {
            beyondClassifier(
              classifierUncovered(
                "unfillable-slot",
                null,
                `selected children exceed ${childSlotRounds} question expansion rounds; nothing was saved`,
              ),
            );
          }
          await ensureSlots(constructions, `${purpose}-items`, stateNow, (construction) =>
            questionIds(from(construction)),
          );
        }
      };

      /**
       * The edit round of a typed reply that edits an open `input` form: the classifier's answers to
       * `formEditQuestions` applied on top of the sent values (else the saved ones), and the same question
       * asked again with the edited values. What the classifier left undecided is named in the note;
       * questions that fit no classifier request leave the values as they were and ask the user to edit the
       * form, never handing off to Pi.
       */
      const editForm = async (record: ClassifierAnswering): Promise<ClassifierTurnOutcome> => {
        const form = record.pending.form as ClassifierInputFormV1;
        const values = record.values ?? form.values;
        const edit = formEditQuestions(book, form, values, message, spans);
        // A chat edit changes only the open form; the pages form cannot take field changes.
        const formState = ownClassifierPendingState(record.pending.state);
        const fieldsId =
          formState?.kind === "collection" && formState.step === "pages"
            ? book.addAs("form-edit-fields", "form-edit", "fields change", {
                type: "noul",
                instructions:
                  "Does the latest message ask to change the new collection's fields (add, remove or rename a field, or change a field's kind or values)?",
              })
            : undefined;
        const ids = [...edit.ids, ...(fieldsId === undefined ? [] : [fieldsId])];
        const reshow = (next: JsonValue, notes: readonly string[]): ClassifierTurnOutcome => {
          recordQuestions();
          // The fields form's note on a name the save refused is read from its state and kept;
          // an earlier edit's note is not.
          const step =
            formState?.kind === "collection" && formState.step === "fields"
              ? nextCollectionStepV1(formState.plan)
              : undefined;
          const refused = step?.kind === "fields" ? step.note : undefined;
          const note = [refused, ...notes]
            .filter((line): line is string => line !== undefined)
            .join(" ");
          const { note: _prior, ...pending } = record.pending;
          return finish(
            `Edited the form: ${record.pending.question}`,
            { kind: "pending" },
            {
              ...pending,
              form: { ...form, values: next },
              ...(note === "" ? {} : { note: traceText(note) }),
            },
          );
        };
        recall(ids);
        const unasked = ids.filter((id) => !answers.has(id));
        if (unasked.length > 0) {
          const editState = {
            latest_message: message,
            pending_question: pendingQuestionView({ ...record.pending, form: { ...form, values } }),
          };
          const packed = pack(book, unasked, editState, input);
          if ("unfit" in packed)
            return reshow(values, [
              "The change is too large for the classifier to read; edit the form directly.",
            ]);
          merge(
            await send(book, packed.chunks, packed.state, "classifier-form-edit", input, trace),
          );
        }
        for (const id of ids) used.add(id);
        const decisions = decisionsOf(answers);
        const applied = edit.apply(decisions);
        const undecided = [...applied.undecided];
        const notes: string[] = [];
        if (fieldsId !== undefined) {
          const asked = decisions.noul(fieldsId);
          if (asked === "yes")
            notes.push("Fields cannot change at this step; cancel and send the request again.");
          else if (asked !== "no") undecided.push("whether the message changes the fields");
        }
        if (applied.skipped.length > 0)
          notes.unshift(`Not applied: ${applied.skipped.join("; ")}; edit the form directly.`);
        if (undecided.length > 0)
          notes.unshift(`Could not decide ${undecided.join("; ")}; edit the form directly.`);
        else if (!applied.changed && notes.length === 0)
          notes.push("The message changes nothing in this form; edit it directly.");
        return reshow(applied.values, notes);
      };
      /**
       * A typed reply to the `targets` form: the classifier says of each
       * listed thing whether the reply names it, and the form is asked again with those switches on
       * and the others off. A reply that names none of them leaves the switches as they were. The
       * reply never chooses the targets: the user submits the form.
       */
      const replyTargets = async (record: ClassifierAnswering): Promise<ClassifierTurnOutcome> => {
        const form = record.pending.form as ClassifierInputFormV1;
        const asked = targetsReplyQuestions(book, form);
        const ids = asked.map((row) => row.id);
        /** The switches the reply was sent with, else the form's own. */
        const values = record.values ?? form.values;
        const reshow = (next: JsonValue, note: string | undefined): ClassifierTurnOutcome => {
          recordQuestions();
          const { note: _prior, ...pending } = record.pending;
          return finish(
            `Asked again: ${record.pending.question}`,
            { kind: "pending" },
            {
              ...pending,
              form: { ...form, values: next },
              ...(note === undefined ? {} : { note: traceText(note) }),
            },
          );
        };
        recall(ids);
        const unasked = ids.filter((id) => !answers.has(id));
        if (unasked.length > 0) {
          const replyState = {
            latest_message: message,
            pending_question: pendingQuestionView(record.pending),
          };
          const packed = pack(book, unasked, replyState, input);
          if ("unfit" in packed)
            return reshow(
              values,
              "The reply is too large for the classifier to read; set the switches directly.",
            );
          merge(
            await send(book, packed.chunks, packed.state, "classifier-form-targets", input, trace),
          );
        }
        const read = asked.map((row) => {
          const answer = reader.get(row.id);
          return {
            ...row,
            answer: answer?.type === "noul" ? decideNoul(answer.noul, rule) : ("tie" as const),
          };
        });
        const on = read.filter((row) => row.answer === "yes").map((row) => row.key);
        const unsure = read
          .filter((row) => row.answer === "tie")
          .map((row) => book.entries.get(row.id)!.label);
        const undecided =
          unsure.length === 0
            ? undefined
            : `Could not decide whether the reply names ${unsure.join("; ")}; set the switches directly.`;
        if (on.length === 0)
          return reshow(
            values,
            undecided ?? "The reply names none of the listed things; set the switches directly.",
          );
        return reshow({ [TARGETS_FIELD]: on }, undecided);
      };
      /**
       * A typed reply to the `places` form: which places
       * show the new fields is the user's to set, so the form is asked again as it was, with the
       * switches the reply was sent with, else its own.
       */
      const replyPlaces = (record: ClassifierAnswering): ClassifierTurnOutcome => {
        const form = record.pending.form as ClassifierInputFormV1;
        recordQuestions();
        const { note: _prior, ...pending } = record.pending;
        return finish(
          `Asked again: ${record.pending.question}`,
          { kind: "pending" },
          {
            ...pending,
            form: { ...form, values: record.values ?? form.values },
            note: "A typed reply does not change this form; set the switches directly.",
          },
        );
      };

      // Request kind.
      const kindAnswer = reader.get(kindId);
      if (kindAnswer?.type !== "choice")
        return failed(
          classifierControllerFault("invalid-answer", "the classifier gave no request kind"),
        );
      const kindDecision = decide(kindAnswer, rule);
      const problems: ClassifierProblem[] = [];
      let uncovered: ClassifierDiagnostic | undefined;
      if ("tie" in kindDecision) {
        // Asked before anything else: what the message is decides whether its other answers count.
        const kindLabels: Record<string, string> = {
          new: "A new request",
          edit: "Change something that already exists",
          unsupported: "Not a change to the program",
          answer: `An answer to: ${plan.pending?.pending.question ?? "the question"}`,
          cancel: "Drop the question",
        };
        problems.push({
          kind: "tie",
          question: kindId,
          label: "request kind",
          required: true,
          options: kindDecision.tie.map((key) => ({ key, label: kindLabels[key] ?? key })),
        });
      } else if (kindDecision.pick === "answer" || kindDecision.pick === "cancel") {
        // Only a typed reply to the newest question is offered these; a replayed turn's question is gone.
        if (plan.pending === null)
          return failed(
            classifierStale("superseded", "the question this message answered is no longer open"),
          );
        if (kindDecision.pick === "cancel") {
          recordQuestions();
          return finish("Dropped the question; nothing was built", { kind: "done", dropped: true });
        }
        const reply = reader.get(answerId!);
        if (reply?.type !== "choice")
          return failed(
            classifierControllerFault(
              "invalid-answer",
              "the classifier gave no answer to the pending question",
            ),
          );
        const replyDecision = decide(reply, rule);
        recordQuestions();
        if ("tie" in replyDecision) {
          // The reply does not say which: the same question again, with the same saved state.
          return finish(
            `Asked again: ${plan.pending.pending.question}`,
            { kind: "pending" },
            plan.pending.pending,
          );
        }
        if (replyDecision.pick === FORM_EDIT) {
          const { form } = plan.pending.pending;
          const step = form.kind === "input" ? form.step : undefined;
          return step === "targets"
            ? replyTargets(plan.pending)
            : step === "places"
              ? replyPlaces(plan.pending)
              : editForm(plan.pending);
        }
        return resume(pendingState(plan.pending), replyDecision.pick, {
          answer: reply,
          record: plan.pending,
        });
      } else if (input.mode === "generation" && plan.pending !== null) {
        // A reply to a run's question that is not an answer supersedes it:
        // nothing is built or recorded, and the host runs the message as a chat turn after the run.
        recordQuestions();
        return finish(`Superseded the question: ${plan.pending.pending.question}`, {
          kind: "superseded",
          message: input.answer === undefined ? input.message : message,
        });
      } else if (kindDecision.pick === "unsupported") {
        uncovered = classifierUncovered(
          "unsupported",
          null,
          "the message does not ask to build or change this program",
        );
      }

      if (!("tie" in kindDecision) && kindDecision.pick === "edit") {
        if (observed.draft.dirty)
          return failed(
            coded(
              "KST_WORKING_DRAFT_PENDING",
              "user",
              "Settle the working draft before editing an element, a template instance or an assembly",
              "settle-working-draft",
              { tool: "application_write", pendingCount: observed.files.length },
            ),
          );
        const unavailable = (detail: string): never =>
          beyondClassifier(classifierUncovered("unfillable-slot", null, detail));
        // The things the edit changes: a resumed turn's, else chosen below once more than one is named. Every question asked after that keeps them.
        let targets = plan.editTargets;
        /** What the user has settled about this edit, for the state of each question asked from here. */
        const editAnswers = (): { readonly [key: string]: JsonValue } => ({
          ...(targets === undefined ? {} : { editTargets: [...targets] }),
          ...(plan.editPicked === true ? { editPicked: true } : {}),
          ...(plan.editScope === undefined ? {} : { editScope: { ...plan.editScope } }),
          ...(plan.editOverride === undefined ? {} : { editOverride: { ...plan.editOverride } }),
          ...(plan.editFields === undefined
            ? {}
            : { editFields: plan.editFields as unknown as JsonValue }),
          ...replayContext(),
          ...(plan.editWidened === true ? { editWidened: true } : {}),
        });
        /**
         * A question for the user that is not asked yet. The single path asks it at once. With several
         * targets it waits until every target is checked, so the user is never asked about one
         * target's change and then refused for another's.
         */
        type Asking = { readonly ask: () => ClassifierTurnOutcome };
        const pendingEdit = (
          id: string,
          label: string,
          keys: readonly string[],
          kind: "tie" | "missing-slot" = "tie",
          asked?: string,
        ): ClassifierTurnOutcome => {
          if (keys.length === 0 || keys.length > PENDING_MAX_OPTIONS)
            return unavailable(
              `${keys.length} candidates for ${label} cannot be offered as one question`,
            );
          const offered = keys.map((key) => ({
            key,
            label: traceText(book.entries.get(id)!.labels[key] ?? key, 1024),
          }));
          if (new Set(offered.map((option) => option.label)).size !== offered.length) {
            return beyondClassifier(
              classifierUncovered(
                "unaskable",
                null,
                `two options for ${label} read the same and cannot be told apart; nothing was saved`,
              ),
            );
          }
          recordQuestions();
          if (noUser) {
            if (input.route === "classifier-then-agent")
              return beyondClassifier(classifierUndecided(kind, label));
            return failed(classifierUndecided(kind, label));
          }
          return finish(
            `Asked: ${label}`,
            { kind: "pending" },
            pickQuestion(
              asked ??
                (kind === "tie" ? `Which did you mean for ${label}?` : `Which value for ${label}?`),
              offered,
              {
                format: PENDING_FORMAT,
                kind,
                request: message,
                question: id,
                fingerprint: { ...basisPrint(observed), catalog: catalogDigest() },
                decisions: encodeDecisions(book, answers, rule) as JsonValue,
                ...(plan.editRepair === undefined ? {} : { editRepair: plan.editRepair }),
                ...editAnswers(),
              },
            ),
          );
        };
        /** A Choice of the edit path, read from the book: the classifier's pick among its options, or its tie. */
        const readEdit = (id: string, label: string): Decision => {
          const answer = reader.get(id);
          if (answer?.type !== "choice")
            return failed(
              classifierControllerFault("invalid-answer", `the classifier gave no ${label}`),
            );
          const decision = decide(answer, rule);
          if (!("tie" in decision) && !Object.hasOwn(book.entries.get(id)!.labels, decision.pick))
            return failed(
              classifierControllerFault("invalid-answer", `the classifier named no ${label}`),
            );
          return decision;
        };
        /** Options the classifier could not tell apart are not asked. */
        const distinct = (question: ClassifierChoiceQuestion): void => {
          const criteria = Object.values(question.criteria);
          if (new Set(criteria).size !== criteria.length)
            beyondClassifier(
              classifierUncovered(
                "unaskable",
                null,
                "two of the possible targets read the same and cannot be told apart; nothing was saved",
              ),
            );
        };
        /**
         * A Choice asked in its own request, once the answers it is built from are known. `labels`
         * may name more options than the question holds: a recorded answer is decoded from them
         * and nothing is sent, so only a question classifier is asked has to fit (`unfit` names what did not).
         */
        const decideEdit = async (
          id: string,
          label: string,
          question: ClassifierChoiceQuestion,
          labels: Readonly<Record<string, string>>,
          stateNow: unknown = state,
          unfit?: string,
        ): Promise<Decision> => {
          book.addAs(id, "edit", label, question, labels);
          recall([id]);
          if (!answers.has(id)) {
            if (unfit !== undefined)
              return beyondClassifier(
                classifierUncovered(
                  "unaskable",
                  null,
                  `${unfit} do not fit one classifier question; nothing was saved`,
                ),
              );
            distinct(question);
            await askAll([id], stateNow, `classifier-${id}`);
          }
          return readEdit(id, label);
        };
        const selectEdit = async (
          id: string,
          label: string,
          instructions: string,
          labels: Readonly<Record<string, string>>,
        ): Promise<string | Asking> => {
          if (Object.keys(labels).length === 0) return unavailable(`no ${label} is available`);
          const decision = await decideEdit(
            id,
            label,
            { type: "choice", instructions, criteria: labels },
            labels,
          );
          return "tie" in decision
            ? { ask: () => pendingEdit(id, label, decision.tie) }
            : decision.pick;
        };
        /**
         * The review of a proposed edit (`built`): anything but "nothing missing" writes nothing.
         * Undefined when it approves. `proposed`: the result changes several things, each said as
         * the summary says it, and the review also asks whether it changes something the request
         * did not ask to change. A tie on that shows the user those changes: the answer "no" saves them.
         * `built`: the lines classifier reads, when they say more than the trace's.
         */
        const editReview = async (
          what: string,
          proposed?: readonly string[],
          built: readonly string[] = trace.interpretations,
        ): Promise<ClassifierTurnOutcome | undefined> => {
          const review = reviewQuestions(book, 1, spans, []);
          const unaskedId = proposed === undefined ? undefined : reviewUnaskedQuestion(book, 1);
          const ids = [
            review.leftover,
            review.next,
            ...(unaskedId === undefined ? [] : [unaskedId]),
          ];
          recall(ids);
          const unasked = ids.filter((id) => !answers.has(id));
          if (unasked.length > 0)
            await askAll(unasked, { ...state, built, review_round: 1 }, "classifier-edit-review");
          for (const id of [review.leftover, review.next]) {
            const answer = reader.get(id);
            if (answer?.type !== "choice")
              return failed(
                classifierControllerFault(
                  "invalid-answer",
                  "the classifier gave no edit review answer",
                ),
              );
            const decision = decide(answer, rule);
            if ("tie" in decision) return pendingEdit(id, "edit coverage", decision.tie);
            if (decision.pick !== REVIEW_NOTHING)
              return beyondClassifier(
                classifierUncovered(
                  "leftover",
                  null,
                  `the proposed ${what} does not cover the whole request; nothing was saved`,
                ),
              );
          }
          if (unaskedId !== undefined) {
            const answer = reader.get(unaskedId);
            if (answer?.type !== "noul")
              return failed(
                classifierControllerFault(
                  "invalid-answer",
                  "the classifier gave no edit review answer",
                ),
              );
            const decision = decideNoul(answer.noul, rule);
            if (decision === "tie") {
              // The user answers about the changes as shown, so a list too long to show whole is not asked.
              const shown = proposed!.join("; ");
              if (shown.length > REVIEW_SHOWN_MAX_CHARS)
                return beyondClassifier(
                  classifierUncovered(
                    "unaskable",
                    null,
                    "the proposed changes are too long to show in one question; nothing was saved",
                  ),
                );
              return pendingEdit(
                unaskedId,
                "the proposed changes",
                ["yes", "no"],
                "tie",
                `The request would be saved as these changes: ${shown}. Does this change anything the request did not ask for?`,
              );
            }
            if (decision === "yes")
              return beyondClassifier(
                classifierUncovered(
                  "unasked-change",
                  null,
                  `the proposed ${what} changes something the request does not ask to change; nothing was saved`,
                ),
              );
          }
          return undefined;
        };
        /**
         * An assembly update's override conflicts (KST_ASSEMBLY_OVERRIDE_CONFLICT), as the
         * resolutions to submit the same update with: each conflict with both options is a keep/take
         * Choice under `id`, and one whose address is gone is taken. `changed` says what the update
         * changes; `named` words a line or a label for the trace and the user. A tie is the user's.
         */
        const resolveConflicts = async (
          conflicts: SourceTargetResultV1["diagnostics"],
          changed: string,
          id: (index: number, key: string) => string,
          named: (text: string) => string = (text) => text,
        ): Promise<Record<string, "keep" | "take">> => {
          const resolutions: Record<string, "keep" | "take"> = {};
          const asked: { readonly id: string; readonly key: string }[] = [];
          for (const [index, row] of conflicts.entries()) {
            const at =
              (row.repair as { readonly params?: Readonly<Record<string, unknown>> }).params ?? {};
            if (!isText(at.part) || !isText(at.address) || !Array.isArray(at.options))
              return failed(
                classifierControllerFault(
                  "unexpected-result",
                  "a KST_ASSEMBLY_OVERRIDE_CONFLICT conflict names no address",
                ),
              );
            const key = `${at.part}:${at.address}`;
            const offered = at.options.filter(
              (option): option is "keep" | "take" => option === "keep" || option === "take",
            );
            if (offered.length === 1) {
              // Only `take` when the address is gone: the part's edit there is removed, and the summary says so.
              resolutions[key] = offered[0]!;
              trace.interpretations.push(
                named(`${key}: ${offered[0]!}${offered[0] === "take" ? " (removed)" : ""}`),
              );
              continue;
            }
            const labels = {
              keep: `keep the edit at ${key}`,
              take: `take the new value at ${key}`,
            };
            const question = id(index, key);
            asked.push({
              key,
              id: book.entries.has(question)
                ? question
                : book.addAs(
                    question,
                    "edit",
                    `conflict at ${key}`,
                    {
                      type: "choice",
                      instructions: `Changing ${changed} conflicts with an earlier edit of part ${at.part} at ${at.address}. Does the latest request keep that edit or take the value the change gives?`,
                      criteria: {
                        keep: `Keep the earlier edit at ${at.address}`,
                        take: `Take the value the change of ${changed} gives at ${at.address}`,
                      },
                    },
                    labels,
                  ),
            });
          }
          recall(asked.map((row) => row.id));
          const unasked = asked.filter((row) => !answers.has(row.id)).map((row) => row.id);
          if (unasked.length > 0)
            await askAll(
              unasked,
              { ...state, built: trace.interpretations },
              "classifier-edit-conflicts",
            );
          for (const { id: question, key } of asked) {
            const answer = reader.get(question);
            if (answer?.type !== "choice")
              return failed(
                classifierControllerFault(
                  "invalid-answer",
                  `the classifier gave no answer for the conflict at ${key}`,
                ),
              );
            const decision = decide(answer, rule);
            if ("tie" in decision)
              throw new Ended(pendingEdit(question, named(`the conflict at ${key}`), decision.tie));
            if (decision.pick !== "keep" && decision.pick !== "take")
              return failed(
                classifierControllerFault(
                  "invalid-answer",
                  `the classifier named no resolution for ${key}`,
                ),
              );
            resolutions[key] = decision.pick;
            trace.interpretations.push(named(`${key}: ${decision.pick}`));
          }
          return resolutions;
        };
        const list = await host.instances(target, {
          attachmentKey: input.sessionId,
          query: { kind: "list" },
        });
        if (!sameJson(list.basis, observed.basis))
          return failed(classifierStale("head", "the saved head changed during the instance read"));
        if (list.result.kind === "refused")
          return failed(list.result.diagnostics[0] as ClassifierDiagnostic);
        if (list.result.kind !== "listed")
          return failed(
            classifierControllerFault("unexpected-result", "instance list answered another query"),
          );
        const instances = list.result.instances;

        // Element candidates: JSX elements outside every declaration a
        // template instance owns, in a module the target may write. An element inside an instance is
        // never an option of its own; it is listed in what that instance contains. Nor is an
        // instance's mount: the instance is the one option for it. A catalog that cannot check an
        // edit before its review offers none.
        const semantic = observed.semantic;
        const owned =
          semantic === undefined ||
          catalog.ownedDeclarations === undefined ||
          catalog.elementFacts === undefined ||
          catalog.checkEdit === undefined
            ? undefined
            : await catalog.ownedDeclarations();
        if (owned !== undefined && "refused" in owned) return failed(catalogRefused(owned));
        const jsx =
          semantic === undefined || owned === undefined
            ? []
            : sourceCandidatesV1(semantic, "jsx-site");
        const siteKey = (candidate: SourceCandidateV1): string =>
          "rosterId" in candidate.address ? authoredSiteRefKey(candidate.address.ref) : "";
        const elementRows =
          semantic === undefined || owned === undefined
            ? []
            : semantic.rows.filter((row) => row.row.kind === "element");
        const rowOf = new Map(elementRows.map((row) => [authoredSiteRefKey(row.address.ref), row]));
        const previews =
          semantic === undefined ? undefined : sourceJsxPreviewsV1(semantic, elementRows);
        const moduleOf = new Map(semantic?.modules.map((module) => [module.path, module]));
        const renderedOf = new Map<SourceCandidateV1, string | undefined>();
        const resolution = resolutionCacheV1();
        /**
         * What an element renders as, which groups look-alikes: the catalog component its `as`
         * attribute or its tag names (`elementCatalogComponentV1`: a
         * `<DropdownMenuTrigger as={Button}>` and an `<Action>` of `Button as Action` both render
         * the catalog Button), keyed `karst/catalog#<export>`, else its tag as written. Undefined
         * for a fragment or a non-element.
         */
        const rendersAs = (candidate: SourceCandidateV1): string | undefined => {
          if (renderedOf.has(candidate)) return renderedOf.get(candidate);
          const row = rowOf.get(siteKey(candidate));
          const catalog =
            candidate.kind !== "jsx-site" || candidate.tag === undefined
              ? undefined
              : elementCatalogComponentV1(moduleOf, row, resolution);
          const tag =
            candidate.kind !== "jsx-site" || candidate.tag === undefined
              ? undefined
              : catalog === undefined
                ? candidate.tag
                : `karst/catalog#${catalog}`;
          renderedOf.set(candidate, tag);
          return tag;
        };
        /** The text an element renders, when its source holds any; `{…}` alone names nothing the user wrote. */
        const textOf = (candidate: SourceCandidateV1): string | undefined => {
          const row = rowOf.get(siteKey(candidate));
          const text = row === undefined ? undefined : previews?.get(row)?.text;
          return text === undefined || text.replace(/\{…\}/gu, "").trim() === "" ? undefined : text;
        };
        const writable = (path: string): boolean =>
          target.kind === "project"
            ? projectNfWritablePathV1(path)
            : programWritablePathV1(ownProgramId(target.programId), path);
        /** The declaration an element's tag names, as far as the facts' imports tell: a local of its module or a named relative import. */
        const tagged = (
          candidate: SourceCandidateV1,
        ): { readonly path: string; readonly name: string } | undefined => {
          if (
            candidate.kind !== "jsx-site" ||
            candidate.head.kind !== "component" ||
            candidate.head.members !== undefined
          )
            return undefined;
          const local = candidate.head.binding;
          const binding = semantic?.modules
            .find((module) => module.path === local.modulePath)
            ?.imports.find((row) => row.local === local.localName);
          const path =
            binding === undefined
              ? local.modulePath
              : binding.target.kind === "project"
                ? binding.target.target
                : null;
          return path === null
            ? undefined
            : { path, name: binding === undefined ? local.localName : binding.imported };
        };
        /** The instance whose declaration an element's tag names. */
        const mounted = (candidate: SourceCandidateV1): string | undefined => {
          const declaration = tagged(candidate);
          return declaration === undefined
            ? undefined
            : owned?.find((row) => row.path === declaration.path && row.name === declaration.name)
                ?.instance;
        };
        const elements: SourceCandidateV1[] = [];
        const held = new Map<string, SourceCandidateV1[]>();
        /** Where each instance is mounted, outside every instance's own declarations. */
        const mounts = new Map<string, SourceCandidateV1[]>();
        for (const candidate of jsx) {
          const row = rowOf.get(siteKey(candidate));
          if (row === undefined || candidate.kind !== "jsx-site") continue;
          const owner = owned?.find(
            (declaration) =>
              declaration.path === row.coverage.path &&
              declaration.index === row.row.occurrencePath[0]?.index,
          );
          if (owner !== undefined) {
            held.set(owner.instance, [...(held.get(owner.instance) ?? []), candidate]);
            continue;
          }
          const mount = mounted(candidate);
          if (mount !== undefined) mounts.set(mount, [...(mounts.get(mount) ?? []), candidate]);
          // A fragment has no property and no single text.
          else if (candidate.tag !== undefined && writable(row.coverage.path))
            elements.push(candidate);
        }
        // Option keys follow the facts' order, so packing and a resumed turn name the same element.
        const elementKeys = new Map(elements.map((candidate, index) => [candidate, `e${index}`]));
        const elementOf = new Map(
          elements.map((candidate) => [elementKeys.get(candidate)!, candidate]),
        );
        const jsxOf = new Map(jsx.map((candidate) => [siteKey(candidate), candidate]));
        // Value candidates: declarations whose literal, or
        // `createSignal` start value, the classifier may change, outside every template instance in a module the
        // target may write; keys follow the facts' order (`d<n>`). A value an instance owns is listed
        // in what that instance contains, as its elements are, so a request naming it takes the
        // instance's slot path, which hands off naming the instance when no slot covers it.
        const declared =
          owned === undefined || catalog.declarationFacts === undefined
            ? { family: [], held: [] }
            : await declarationCandidatesV1(
                sourceCandidatesV1(semantic!, "declaration"),
                (address) => catalog.declarationFacts!(address),
              );
        if ("refused" in declared) return failed(catalogRefused(declared));
        const values = declared.family;
        const valueOf = new Map(values.map((value) => [value.key, value]));
        // One description per element, for the user's options, the review, the scope question and the
        // summary. Elements that would read the same take what tells them apart; the classifier's criteria carry the same fact.
        const plainLabel = (candidate: SourceCandidateV1): string => {
          const text = textOf(candidate);
          return `${text === undefined ? "" : `${JSON.stringify(text)} `}${candidate.label}${candidate.component === undefined ? "" : ` in ${candidate.component.name}`} (${candidate.module.path})`;
        };
        const distinctions = candidateDistinctionsV1({
          candidates: elements,
          all: jsx,
          reads: plainLabel,
        });
        const describe = (candidate: SourceCandidateV1): string => {
          const mark = distinctions.get(candidate) ?? "";
          return `${plainLabel(candidate)}${mark === "" ? "" : `, ${mark}`}`;
        };
        // The JSX candidate at a node handle of the facts' basis: the reverse of the catalog's `nodeOf`,
        // so a move names the elements around the element as the user reads them.
        const handleKey = (path: string, occurrence: readonly number[]): string =>
          `${path}\0${occurrence.join(".")}`;
        const atHandle = new Map(
          elementRows.flatMap((row) => {
            const candidate = jsxOf.get(authoredSiteRefKey(row.address.ref));
            return candidate === undefined
              ? []
              : [
                  [
                    handleKey(
                      row.coverage.path,
                      row.row.occurrencePath.map((step) => step.index),
                    ),
                    { candidate, id: row.row.contentId },
                  ] as const,
                ];
          }),
        );
        const candidateAt = (handle: Required<NfNodeHandleV1>): SourceCandidateV1 | undefined => {
          const found = atHandle.get(handleKey(handle.path, handle.occurrence));
          return found?.id === handle.id ? found.candidate : undefined;
        };
        /** The element and fragment children of the element at `handle`, in source order, by the facts' rows. */
        const childrenAt = (
          handle: Required<NfNodeHandleV1>,
        ): { readonly handle: Required<NfNodeHandleV1>; readonly candidate: SourceCandidateV1 }[] =>
          elementRows
            .flatMap((row) => {
              const occurrence = row.row.occurrencePath.map((step) => step.index);
              const candidate = jsxOf.get(authoredSiteRefKey(row.address.ref));
              return candidate === undefined ||
                row.coverage.path !== handle.path ||
                occurrence.length !== handle.occurrence.length + 1 ||
                !handle.occurrence.every((step, at) => occurrence[at] === step)
                ? []
                : [
                    {
                      handle: {
                        kind: "node" as const,
                        path: handle.path,
                        id: row.row.contentId,
                        occurrence,
                      },
                      candidate,
                    },
                  ];
            })
            .sort(
              (left, right) => left.handle.occurrence.at(-1)! - right.handle.occurrence.at(-1)!,
            );
        /** What an element's tag names, as far as the facts tell before the element is read: a catalog component by its import, a project component, or an intrinsic tag. */
        const tagOf = (candidate: SourceCandidateV1): HostElementTagV1 => {
          if (candidate.kind !== "jsx-site" || candidate.tag === undefined)
            return { kind: "unknown", tag: "<>" };
          const { head, tag } = candidate;
          if (head.kind === "intrinsic") return { kind: "intrinsic", tag: head.tag };
          if (head.kind !== "component" || head.members !== undefined)
            return { kind: "unknown", tag };
          const binding = semantic?.modules
            .find((module) => module.path === head.binding.modulePath)
            ?.imports.find((row) => row.local === head.binding.localName);
          if (binding?.target.kind === "package" && binding.target.target === "karst/catalog")
            return { kind: "catalog", tag, component: binding.imported };
          const declaration = tagged(candidate);
          return declaration !== undefined &&
            semantic?.components.some(
              (row) => row.path === declaration.path && row.name === declaration.name,
            ) === true
            ? { kind: "project", tag, component: declaration }
            : { kind: "unknown", tag };
        };
        // Every element's description by key, not only the packed ones: the shortlist is packed beside the
        // conversation, which a question's fingerprint leaves out, so a recorded pick may name an element the packing now drops.
        const elementLabels = (candidates: readonly SourceCandidateV1[]): Record<string, string> =>
          Object.fromEntries(
            candidates.map((candidate) => [elementKeys.get(candidate)!, describe(candidate)]),
          );
        /** What an instance holds: its elements, with a text on the innermost element that renders it; "" for none. */
        const contains = (id: string): string => {
          const inside = held.get(id) ?? [];
          const outer = new Set(
            inside.flatMap((candidate) =>
              candidate.kind === "jsx-site" &&
              candidate.parent !== null &&
              textOf(candidate) !== undefined
                ? [authoredSiteRefKey(candidate.parent.ref)]
                : [],
            ),
          );
          const entries = [
            ...new Set(
              inside.map((candidate) => {
                const text = outer.has(siteKey(candidate)) ? undefined : textOf(candidate);
                return text === undefined
                  ? candidate.label
                  : `${candidate.label} ${JSON.stringify(text)}`;
              }),
            ),
          ];
          // Its values first: a listing cut short keeps them.
          return traceText(
            [
              ...declared.held.flatMap((row) =>
                row.instance === id ? [`the value ${row.label}`] : [],
              ),
              ...entries,
            ].join(", "),
            EDIT_INSTANCE_LISTING_CHARS,
          );
        };
        // Collection candidates: adding fields is the one
        // change the classifier makes to a collection. A program owns none. Keys follow the
        // read's order, by name.
        const collections =
          target.kind !== "project" || catalog.collections === undefined
            ? []
            : await catalog.collections();
        if ("refused" in collections) return failed(catalogRefused(collections));
        const collectionOf = new Map(
          collections.map((collection, index) => [`col${index}`, collection]),
        );
        /** The collections a new field may link to. */
        const links = collections.map((row) => row.name);
        const declarations =
          collections.length === 0 || catalog.ownedDeclarations === undefined
            ? []
            : (owned ?? (await catalog.ownedDeclarations()));
        if ("refused" in declarations) return failed(catalogRefused(declarations));
        /** Whether template instance `id` owns the collection's declaration: its `Collection` instance, told by the declaration and not by a name. */
        const declares = (id: string, collection: HostCollectionV1): boolean =>
          declarations.some(
            (row) =>
              row.instance === id &&
              row.path === collection.declaration.path &&
              row.index === collection.declaration.index,
          );
        /** Whether template instance `id` holds a place of the collection: a slot that lists its fields. */
        const showsFields = (id: string, collection: HostCollectionV1): boolean =>
          collection.places.some(
            (place) => place.class !== "hand-written" && place.instance === id,
          );
        const collectionDescription = (collection: HostCollectionV1): string =>
          `the collection ${collection.name}` +
          (collection.fields === "unreadable" || collection.fields.length === 0
            ? ""
            : `, which has the fields ${traceText(collection.fields.map((field) => field.name).join(", "), EDIT_INSTANCE_LISTING_CHARS)}`);
        const collectionLabels = Object.fromEntries(
          [...collectionOf].map(([key, collection]) => [
            key,
            `fields of collection ${collection.name}`,
          ]),
        );
        /** A `Collection` instance whose collection is listed is an option for its other slots alone. */
        const otherSettings = (id: string): string =>
          collections.some((collection) => declares(id, collection))
            ? ": its settings other than its fields"
            : "";
        const noTarget = (): never =>
          beyondClassifier(
            classifierUncovered(
              "no-target",
              null,
              `the request names no collection, no template instance${
                values.length === 0 ? " and no element" : ", no element and no value"
              } of this program that the classifier can change; nothing was saved`,
            ),
          );
        if (
          collections.length === 0 &&
          instances.length === 0 &&
          elements.length === 0 &&
          values.length === 0
        )
          return noTarget();
        const { building_blocks: _blocks, ...programState } = state;
        const instanceLabels = Object.fromEntries(
          instances.map((row) => [row.id, `${row.name} (${row.item}) in ${row.path}`]),
        );

        // Page evidence. The page's rows and picks name occurrences in the
        // chat's write basis; each is joined to the candidate it is, by its authored site. An element
        // inside a template instance, or an instance's mount, is that instance. A picked element no
        // edit can target keeps a key of its own (`x<n>`), so a request about it ends with why
        // rather than moving to a similar candidate.
        const instanceOf = new Map<SourceCandidateV1, string>(
          [...held, ...mounts].flatMap(([id, rows]) => rows.map((row) => [row, id] as const)),
        );
        const blocked = new Map<
          string,
          { readonly candidate: SourceCandidateV1; readonly why: string }
        >();
        const roster = semantic?.roster;
        /**
         * Whether a page link's basis is the basis of these facts: the running project release whose
         * accepted head is the facts' head, or this program's exact source basis. Site ids are
         * positional, so a site of another head may name another element.
         */
        const factsBasis = (basis: ObservationSourceBasisV1): boolean =>
          basis.kind === "project"
            ? target.kind === "project" &&
              roster?.revision === 1 &&
              page?.project !== undefined &&
              currentProjectObservationBasisV1(basis, page.project) &&
              sameHeadRef(page.project.head, roster.head)
            : target.kind === "program" &&
              roster !== undefined &&
              roster.revision !== 1 &&
              roster.basis.programId === basis.programId &&
              roster.basis.revisionId === basis.revisionId &&
              roster.basis.sourceId === basis.sourceId;
        const keyOfJsx = (candidate: SourceCandidateV1): string => {
          const key = elementKeys.get(candidate) ?? instanceOf.get(candidate);
          if (key !== undefined) return key;
          const own = `x${jsx.indexOf(candidate)}`;
          if (!blocked.has(own))
            blocked.set(own, {
              candidate,
              why:
                candidate.kind === "jsx-site" && candidate.tag === undefined
                  ? "a fragment has no property and no single text"
                  : !writable(candidate.module.path)
                    ? `this target cannot write ${candidate.module.path}`
                    : "it is not an element classifier can change",
            });
          return own;
        };
        /** A picked element no edit can target, chosen: the request ends with why. */
        const unchangeable = (key: string): never => {
          const { candidate, why } = blocked.get(key)!;
          return beyondClassifier(
            classifierUncovered(
              "unsupported-target",
              null,
              `the selected element ${candidate.label} in ${candidate.module.path} cannot be changed: ${why}; nothing was saved`,
            ),
          );
        };
        const page: ClassifierTurnPageV1 | undefined =
          pageId === undefined
            ? undefined
            : input.page?.candidates.snapshotId === pageId
              ? input.page
              : ((await input.revalidatePage?.(pageId)) ?? failed(pageSnapshotGone(pageId)));
        if (page !== undefined && page.validation.reselect.length > 0)
          return failed(pageReselect(page.validation.reselect));
        // Without element facts the page cannot be joined: its rows go unused, and a pick ends the
        // request rather than being passed over.
        const picks = page?.candidates.picks.filter((pick) => pick.kind === "links") ?? [];
        if (jsx.length === 0 && picks.length > 0)
          return beyondClassifier(
            classifierUncovered(
              "unsupported-target",
              null,
              "the selected element's source cannot be read: this program has no element facts; nothing was saved",
            ),
          );
        const evidence: PageEvidenceV1 | undefined =
          page === undefined || jsx.length === 0
            ? undefined
            : joinPageEvidenceV1(
                page.candidates,
                (occurrence) => {
                  if (!factsBasis(occurrence.basis)) return undefined;
                  const candidate = jsxOf.get(authoredSiteRefKey(occurrence.site));
                  if (
                    candidate?.kind !== "jsx-site" ||
                    candidate.head.kind === "fragment" ||
                    (occurrence.kind === "intrinsic") !== (candidate.head.kind === "intrinsic")
                  )
                    return undefined;
                  return { key: keyOfJsx(candidate) };
                },
                (component) => factsBasis(component.basis),
              );
        // A pick the facts do not hold is not the source it was selected as: it is selected again.
        if (evidence !== undefined && evidence.unjoined.length > 0)
          return failed(pageReselect(evidence.unjoined));
        /** Whether an element is written in a component mounted on the page (a closed dialog included). */
        const onPageComponent = (candidate: SourceCandidateV1): boolean =>
          evidence !== undefined &&
          candidate.component !== undefined &&
          evidence.mounted.has(
            mountedComponentKeyV1(candidate.component.path, candidate.component.name),
          );
        /** What the page showed of a candidate key, and of an instance through what it holds or where it is mounted. */
        const shownOfKey = (key: string): CandidateShownV1 | undefined => {
          if (evidence === undefined) return undefined;
          const shown = evidence.shown.get(key);
          if (shown !== undefined) return shown;
          const element = elementOf.get(key);
          const members =
            element !== undefined
              ? [element]
              : [...(held.get(key) ?? []), ...(mounts.get(key) ?? [])];
          return members.some(onPageComponent)
            ? { texts: [], inViewport: false, mounted: true, selected: false }
            : undefined;
        };
        const shownOf = (candidate: SourceCandidateV1): CandidateShownV1 | undefined => {
          const key = elementKeys.get(candidate) ?? instanceOf.get(candidate);
          return key === undefined ? undefined : shownOfKey(key);
        };

        // The things the request changes. The candidates are every
        // collection, every template instance and every element above, in that order: the inventory
        // the target question ranks and packs from, with nothing left out.
        const componentKey = (path: string, name: string): string => `${path}\0${name}`;
        /** Where each component is used: the elements whose tag names it. */
        const uses = new Map<string, SourceCandidateV1[]>();
        for (const candidate of jsx) {
          const declaration = tagged(candidate);
          if (declaration === undefined) continue;
          const id = componentKey(declaration.path, declaration.name);
          uses.set(id, [...(uses.get(id) ?? []), candidate]);
        }
        /**
         * The element candidates that hold `candidate`'s own: the ones its source is written in, and
         * for a component used in one place only, the element that uses it and what holds that. A
         * component used in several places is not held by any one use: a request that names two
         * uses and a yes for the component's own element would otherwise keep that element alone.
         */
        const enclosing = (candidate: SourceCandidateV1): string[] => {
          const within = new Set<string>();
          const seen = new Set<SourceCandidateV1>();
          for (let at = candidate; at.kind === "jsx-site" && !seen.has(at);) {
            seen.add(at);
            const used =
              at.parent !== null || at.component === undefined
                ? undefined
                : uses.get(componentKey(at.component.path, at.component.name));
            const parent =
              at.parent !== null
                ? jsxOf.get(authoredSiteRefKey(at.parent.ref))
                : used?.length === 1
                  ? used[0]
                  : undefined;
            if (parent === undefined) break;
            const key = elementKeys.get(parent);
            if (key !== undefined) within.add(key);
            at = parent;
          }
          // A recursive component's walk comes back to where it started.
          within.delete(elementKeys.get(candidate) ?? "");
          return [...within];
        };
        const candidates: readonly (EditCandidate & {
          readonly within: readonly string[];
          /** How the focused round names it (`EditFocusCandidate`). */
          readonly focus: Pick<EditFocusCandidate, "kind" | "thing" | "short">;
        })[] = [
          // A collection is one thing to add fields to, and its question asks exactly that. One
          // without a writable owner is listed too: choosing it leaves the classifier.
          ...[...collectionOf].map(([key, collection]) => {
            const description = collectionDescription(collection);
            return {
              key,
              label: collectionLabels[key]!,
              within: [],
              description,
              asks: `Does the latest request ask to add fields to ${description}?`,
              focus: {
                kind: "collection" as const,
                thing: description,
                short: editFocusShortName("collection", collectionLabels[key]!, collection.name),
              },
            };
          }),
          // A template instance is inside the elements that hold any of its mounts.
          ...instances.map((row) => {
            const listing = contains(row.id);
            const label = traceText(instanceLabels[row.id]!, 1024);
            return {
              key: row.id,
              label,
              focus: {
                kind: "instance" as const,
                thing: `the template instance ${label}`,
                short: editFocusShortName("instance", label),
              },
              within: [...new Set((mounts.get(row.id) ?? []).flatMap(enclosing))],
              description:
                `the template instance ${label}${otherSettings(row.id)}${listing === "" ? "" : `, containing ${listing}`}` +
                candidateShownTextV1(shownOfKey(row.id)),
            };
          }),
          ...elements.map((candidate) => {
            // The facts cut an excerpt to a fixed length, so one candidate's question always fits a request.
            const label = traceText(describe(candidate), 1024);
            const thing = `the element ${label}${candidateShownTextV1(shownOf(candidate))}`;
            return {
              key: elementKeys.get(candidate)!,
              label,
              within: enclosing(candidate),
              description: `${thing}, written as:\n${candidate.excerpt}`,
              focus: {
                kind: "element" as const,
                thing,
                short: editFocusShortName("element", label),
              },
            };
          }),
        ];
        // A value is a target of the single path alone: it is no candidate of the several-things
        // questions, but a tied target question's form may list it.
        const valueCandidates = values.map((value) => ({
          key: value.key,
          label: traceText(value.label, 1024),
          within: [] as readonly string[],
          description: value.description,
        }));
        const candidateOf = new Map(
          [...candidates, ...valueCandidates].map((candidate) => [candidate.key, candidate]),
        );
        // What the request spells out.
        const requestWords = lowerWords(message);
        /** Where the request's words hold all of `text`'s words in their order, as `[start, end)` word positions. */
        const spelled = (text: string): readonly (readonly [number, number])[] => {
          const wanted = lowerWords(text);
          return wanted.length === 0
            ? []
            : requestWords.flatMap((_, at) =>
                wanted.every((word, index) => requestWords[at + index] === word)
                  ? [[at, at + wanted.length] as const]
                  : [],
              );
        };
        const spells = (text: string): boolean => spelled(text).length > 0;
        /** An element's text as words the request can spell: `{…}` holds none, and a preview cut short ends in a part of a word. */
        const shownText = (candidate: SourceCandidateV1): string | undefined => {
          const text = textOf(candidate)?.replace(/\{…\}/gu, " ");
          return text?.endsWith("…") === true ? text.slice(0, -1).replace(/\S*$/u, "") : text;
        };
        /** An element's words the request may name it by: its whole rendered text, and the words of the component it is written in. */
        const namesOf = (candidate: SourceCandidateV1): readonly string[] => {
          const text = shownText(candidate);
          return [
            ...(text === undefined ? [] : [text]),
            ...(candidate.component === undefined ? [] : [candidate.component.name]),
          ];
        };
        /** Whether the request spells out an element's whole rendered text or its component's name. */
        const matches = (candidate: SourceCandidateV1): boolean => namesOf(candidate).some(spells);
        /** Whether the request spells out a candidate's own name: a collection's name, or an element's whole rendered text. */
        const spelledOut = (key: string): boolean => {
          const collection = collectionOf.get(key);
          if (collection !== undefined) return spells(collection.name);
          const element = elementOf.get(key);
          const text = element === undefined ? undefined : shownText(element);
          return text !== undefined && spells(text);
        };
        /** Row 5's form: what a count of one the candidate answers did not settle would have asked. */
        let countedOneForm:
          | {
              readonly offered: readonly string[];
              readonly on: readonly string[];
              readonly scoped: boolean;
              /** The yes answers that hold no other yes answer. */
              readonly innermost: readonly string[];
              /** The tied answers. */
              readonly tied: readonly string[];
            }
          | undefined;
        /** On row 5, set with the single path: the innermost yes answers no key of a form accounts for. */
        let rowFiveMissing: ((keys: readonly string[]) => readonly string[]) | undefined;
        /**
         * The user's form: one switch per offered candidate, the `on` ones switched on, and
         * "something not listed". `scoped`: the form lists the scoped candidate round's answers, so
         * "something not listed" reruns that round over every candidate. `tier`: the target question
         * tier whose answer the form lists, whose "none" a "something not listed" alone is.
         * On row 5 every innermost yes answer no listed option accounts for is a switch too,
         * switched on (`rowFiveMissing`), so a single-path form never drops a second target.
         */
        const askTargets = (
          listedKeys: readonly string[],
          listedOn: readonly string[],
          how: { readonly scoped?: boolean; readonly tier?: string } = {},
        ): ClassifierTurnOutcome => {
          const missing = rowFiveMissing?.(listedKeys) ?? [];
          const offered = [...listedKeys, ...missing];
          // More switched on than one request changes starts the form with none on, as the candidate reading does.
          const switched = [...listedOn, ...missing];
          const on = switched.length > EDIT_TARGETS_MAX ? [] : switched;
          const label = "what to change";
          // A list that fits no form leaves the classifier, as a tie with too many options does.
          if (offered.length > PENDING_MAX_OPTIONS)
            return beyondClassifier(
              classifierUncovered(
                "unaskable",
                null,
                `${offered.length} things the request may change are too many to list in one question; nothing was saved`,
              ),
            );
          const listed = offered.map((key) => ({ key, label: candidateOf.get(key)!.label }));
          if (new Set(listed.map((option) => option.label)).size !== listed.length) {
            return beyondClassifier(
              classifierUncovered(
                "unaskable",
                null,
                `two options for ${label} read the same and cannot be told apart; nothing was saved`,
              ),
            );
          }
          recordQuestions();
          if (noUser) {
            if (input.route === "classifier-then-agent")
              return beyondClassifier(classifierUndecided("tie", label));
            return failed(classifierUndecided("tie", label));
          }
          // The options the page joined carry their page occurrences, which the panel highlights.
          const pageTargets = offered.flatMap((key) => {
            const occurrences = evidence?.occurrences.get(key);
            return occurrences === undefined ? [] : [{ key, occurrences }];
          });
          return finish(
            `Asked: ${label}`,
            { kind: "pending" },
            {
              ...inputQuestion(
                `Which of these does the request change? Switch on one to ${EDIT_TARGETS_MAX}.`,
                targetsForm(listed, on),
                {
                  format: PENDING_FORMAT,
                  kind: "edit-targets",
                  request: message,
                  fingerprint: { ...basisPrint(observed), catalog: catalogDigest() },
                  decisions: encodeDecisions(book, answers, rule) as JsonValue,
                  offered: [...offered],
                  ...replayContext(),
                  ...(plan.editWidened === true ? { editWidened: true } : {}),
                  ...(how.scoped === true ? { editScoped: true } : {}),
                  ...(how.tier === undefined ? {} : { editTier: how.tier }),
                },
              ),
              ...(pageTargets.length === 0 ? {} : { pageTargets }),
            },
          );
        };
        /** Whether the focused round was asked: at most once per request. */
        let focusAsked = false;
        /**
         * The focused round before the user's `targets` form of `offered` at a decided `count`: one
         * request of one Choice per innermost listed thing (`editFocusGroups`), read by
         * `readEditFocus`. The targets it settles on, or undefined when the form stands: a second
         * round, a turn the user's "something not listed" widened (its recorded focused answers
         * belong to the scoped form), a form that would not be asked, a listed value, questions
         * that do not fit one request, or answers that do not settle.
         */
        const focused = async (
          offered: readonly string[],
          count: number,
        ): Promise<readonly string[] | undefined> => {
          if (focusAsked || plan.editWidened === true) return undefined;
          focusAsked = true;
          const labels = offered.map((key) => candidateOf.get(key)?.label);
          if (offered.length > PENDING_MAX_OPTIONS || new Set(labels).size !== labels.length)
            return undefined;
          const byKey = new Map<string, EditFocusCandidate>(
            candidates.map((candidate) => [
              candidate.key,
              {
                key: candidate.key,
                ...candidate.focus,
                within: candidate.within,
                shows: [...collectionOf].flatMap(([key, collection]) =>
                  showsFields(candidate.key, collection) || declares(candidate.key, collection)
                    ? [key]
                    : [],
                ),
              },
            ]),
          );
          const groups = editFocusGroups(byKey, offered);
          if (groups === undefined || groups.length === 0) return undefined;
          const ids = groups.map((group) =>
            book.entries.has(group.id)
              ? group.id
              : book.addAs(
                  group.id,
                  "edit",
                  `what the request changes itself: ${candidateOf.get(group.members[0]!)!.label}`,
                  editFocusQuestion(byKey, group),
                ),
          );
          recall(ids);
          const unasked = ids.filter((id) => !answers.has(id));
          if (unasked.length > 0) {
            const packed = pack(book, unasked, programState, input);
            if ("unfit" in packed || packed.chunks.length !== 1) return undefined;
            merge(await send(book, packed.chunks, packed.state, EDIT_FOCUS_PURPOSE, input, trace));
          }
          for (const id of ids) used.add(id);
          const reading = readEditFocus(
            groups,
            answers,
            rule,
            count,
            byKey,
            candidates.map((candidate) => candidate.key),
            new Set(offered.filter((key) => shownOfKey(key)?.selected === true)),
          );
          return reading.kind === "settled" ? reading.targets : undefined;
        };
        /**
         * Elements' keys in a form's order: the ones the request's words match first, then the most
         * of its words shared, then the heavier `weight` (none by default), then source order.
         */
        const byWords = (
          rows: readonly SourceCandidateV1[],
          weight: (row: SourceCandidateV1) => number = () => 0,
        ): string[] => {
          const said = new Set(requestWords);
          const shared = (row: SourceCandidateV1): number =>
            new Set(
              namesOf(row)
                .flatMap(lowerWords)
                .filter((word) => said.has(word)),
            ).size;
          return rows
            .map((row) => ({
              row,
              match: matches(row),
              shared: shared(row),
              weight: weight(row),
              at: Number(elementKeys.get(row)!.slice(1)),
            }))
            .sort(
              (left, right) =>
                Number(right.match) - Number(left.match) ||
                right.shared - left.shared ||
                right.weight - left.weight ||
                left.at - right.at,
            )
            .map(({ row }) => elementKeys.get(row)!);
        };
        /**
         * The other elements that render as a candidate does (`rendersAs`: a
         * `<DropdownMenuTrigger as={Button}>` beside a `<Button>`), but the ones the user declined.
         * `within`: the keys of the page tier that chose the candidate; the page already set aside
         * the rest.
         */
        const alikeOf = (
          candidate: SourceCandidateV1,
          within?: ReadonlySet<string>,
        ): SourceCandidateV1[] => {
          const tag = rendersAs(candidate);
          return tag === undefined
            ? []
            : elements.filter(
                (other) =>
                  other !== candidate &&
                  rendersAs(other) === tag &&
                  plan.editDeclined?.includes(elementKeys.get(other)!) !== true &&
                  (within === undefined || within.has(elementKeys.get(other)!)),
              );
        };
        /**
         * Whether the request names the table cell that is an element or holds it by a text of its
         * row and its column's header (`classifierCellNames`): "the total in the #1042 row".
         */
        const cellNamed = classifierCellNames(
          () =>
            elements.map((element) => {
              const key = elementKeys.get(element)!;
              const rendered = rendersAs(element);
              return {
                key,
                renders:
                  rendered?.startsWith("karst/catalog#") === true
                    ? catalogValues.componentRoots[rendered.slice("karst/catalog#".length)]?.rootTag
                    : rendered,
                text: shownText(element),
                within: candidateOf.get(key)?.within ?? [],
              };
            }),
          spells,
        );
        /**
         * The request's words name the candidate and none of its look-alikes (among `within`'s, when
         * given): its whole text or component, or its table row and column (`cellNamed`).
         */
        const singledOut = (
          candidate: SourceCandidateV1,
          within?: ReadonlySet<string>,
        ): boolean => {
          // A look-alike's name inside the candidate's longer text ("Save" in "Save default") does not name
          // the look-alike; the same words ("Hello" and "Hello") name both. A component's name is no such
          // text: "save button" for SaveButton still names a button showing "Save".
          const text = shownText(candidate);
          const own = text === undefined ? [] : spelled(text);
          const namedBeside = (row: SourceCandidateV1): boolean =>
            namesOf(row)
              .flatMap(spelled)
              .some(
                ([start, end]) =>
                  !own.some(([from, to]) => from <= start && end <= to && end - start < to - from),
              );
          const alike = alikeOf(candidate, within);
          if (matches(candidate) && !alike.some(namedBeside)) return true;
          const byCell = (row: SourceCandidateV1) => cellNamed(elementKeys.get(row)!);
          return byCell(candidate) && !alike.some(byCell);
        };
        /** The look-alike rule's reading of an element (`classifierWordRivals`). */
        const rivalElement = (candidate: SourceCandidateV1) => {
          const key = elementKeys.get(candidate)!;
          return {
            key,
            tag: candidate.kind === "jsx-site" ? candidate.tag : undefined,
            within: candidateOf.get(key)?.within ?? [],
          };
        };
        /**
         * The elements a request word names by their tag that the candidate does not account for
         * (`classifierWordRivals`), among those not declined and, for a page tier's choice, in `within`.
         */
        const wordRivals = (
          candidate: SourceCandidateV1,
          within?: ReadonlySet<string>,
        ): SourceCandidateV1[] => {
          const own = rivalElement(candidate);
          const rendered = rendersAs(candidate);
          return classifierWordRivals(
            message,
            {
              ...own,
              text: shownText(candidate),
              catalog:
                rendered?.startsWith("karst/catalog#") === true
                  ? rendered.slice("karst/catalog#".length)
                  : undefined,
              component: candidate.component?.name,
              holderTags: own.within.flatMap((holder) => {
                const element = elementOf.get(holder);
                return element?.kind === "jsx-site" && element.tag !== undefined
                  ? [element.tag]
                  : [];
              }),
            },
            elements
              .filter((other) => {
                const at = elementKeys.get(other)!;
                return (
                  plan.editDeclined?.includes(at) !== true &&
                  (within === undefined || within.has(at))
                );
              })
              .map(rivalElement),
          ).map((key) => elementOf.get(key)!);
        };
        /**
         * An element the single path settled on and its look-alikes (`alikeOf`), when the request's
         * words do not single it out, and the elements a request word names that it does not
         * (`wordRivals`): the user's form, none switched on, the best word match first. Undefined
         * when it has neither, or the request spells out it and none of its look-alikes and no
         * word names another. A page tier's choice (`within`) has look-alikes only among that
         * tier's candidates, and the form's "something not listed" alone is that tier's "none"
         * (`tier`).
         */
        const askLookAlikes = (
          candidate: SourceCandidateV1,
          within?: ReadonlySet<string>,
          tier?: string,
        ): ClassifierTurnOutcome | undefined => {
          const rivals = wordRivals(candidate, within);
          const alike =
            alikeOf(candidate, within).length === 0 || singledOut(candidate, within)
              ? []
              : alikeOf(candidate, within);
          if (alike.length === 0 && rivals.length === 0) return undefined;
          // On row 5 the switches the form adds take room (`askTargets`): the worst word matches
          // give way, never the element settled on. A list too long by itself still leaves.
          const listed = byWords([candidate, ...new Set([...alike, ...rivals])]);
          const own = elementKeys.get(candidate)!;
          let rest = PENDING_MAX_OPTIONS - (rowFiveMissing?.([own]).length ?? 0) - 1;
          return askTargets(
            listed.length > PENDING_MAX_OPTIONS
              ? listed
              : listed.filter((key) => key === own || rest-- > 0),
            [],
            { ...(tier === undefined ? {} : { tier }) },
          );
        };
        // Scope: which scope nodes of the application
        // projection the request is about, asked with `edit-several`. Without Helm picks, on a
        // project target that has not chosen its targets yet. Every failed graph read runs the turn
        // as it ran before the scope, traced.
        const readScope = async (several: string): Promise<ClassifierScopeRound | undefined> => {
          if (target.kind === "project" && picks.length > 0) {
            setScopeTrace(trace, scopeTrace({ skipped: "helm-picks" }));
            return undefined;
          }
          // `edit-several` and the scope questions make one request, packed as the client packs them.
          const fits = (questions: readonly (readonly [string, ClassifierQuestion])[]): boolean => {
            const packed = packWith(
              programState,
              [[several, book.entries.get(several)!.question], ...questions],
              input,
            );
            return "chunks" in packed && packed.chunks.length === 1;
          };
          const read = await readClassifierScope({
            target,
            graph: targetingGraph,
            message,
            book,
            fits,
          });
          setScopeTrace(trace, read.trace);
          return read.round;
        };
        /**
         * The keys of the template instances whose root node is in `nodes` and of the elements whose
         * enclosing module statement declares one, instances first. Collections and values are the caller's.
         */
        const closureCandidates = (
          index: ApplicationGraphIndexV1,
          nodes: ReadonlySet<ApplicationNodeIdV1>,
        ): string[] => {
          /** The names each module statement declares, by its path and index. */
          const declaredAt = new Map<string, string[]>();
          for (const row of semantic?.rows ?? []) {
            if (row.row.kind !== "declaration" || row.row.occurrencePath.length !== 1) continue;
            const at = `${row.coverage.path}\0${row.row.occurrencePath[0]!.index}`;
            declaredAt.set(at, [
              ...(declaredAt.get(at) ?? []),
              ...row.row.declarations.map((ref) => ref.localName),
            ]);
          }
          const inClosure = elements
            .filter((candidate) => {
              const row = rowOf.get(siteKey(candidate));
              const at = row?.row.occurrencePath[0]?.index;
              return (
                row !== undefined &&
                at !== undefined &&
                index
                  .declared(row.coverage.path, declaredAt.get(`${row.coverage.path}\0${at}`) ?? [])
                  .some((id) => nodes.has(id))
              );
            })
            .map((candidate) => elementKeys.get(candidate)!);
          const roots = new Set(
            index.graph.rows.flatMap((row) =>
              row.generatedBy !== undefined && nodes.has(row.id) ? [row.generatedBy.instance] : [],
            ),
          );
          return [
            ...instances.filter((row) => roots.has(row.id)).map((row) => row.id),
            ...inClosure,
          ];
        };
        /**
         * The candidate keys in scope: every collection, the elements whose enclosing module
         * statement declares a node of the closure, and the template instances whose root node is
         * in it. Undefined when the scope widens to the whole project, which the trace says.
         */
        const scopeKeysOf = (scope: ClassifierScopeRound): ReadonlySet<string> | undefined => {
          const shown = trace.scope!;
          const yes = scopeYes(scope, answers, rule, shown);
          if (plan.editWidened === true) return scopeWidened(shown, "not-listed");
          // A widening the answers decide reads them.
          const widen = (reason: string, node?: string): undefined => {
            for (const row of scope.nodes) used.add(row.question);
            return scopeWidened(shown, reason, node);
          };
          const closure = classifierScopeClosureV1(scope.index, yes);
          if (closure.kind === "widen") return widen(closure.reason, closure.node);
          shown.closure = closure.nodes.size;
          const reached = closureCandidates(scope.index, closure.nodes);
          // The collections answered yes do not count: a closure of no element and no instance narrows nothing.
          if (reached.length === 0) return widen("no-candidate");
          return new Set([...collectionOf.keys(), ...reached]);
        };
        // Asked on its own, before the target question is built: a project with more template
        // instances than one Choice holds still reaches it. The scope questions go with it.
        const editSeveralId = targets === undefined ? editSeveralQuestion(book) : undefined;
        const scope = editSeveralId === undefined ? undefined : await readScope(editSeveralId);
        /** The candidates the scoped tier and the scoped candidate round offer; undefined without a scope. */
        let scopeKeys: ReadonlySet<string> | undefined;
        /** Marks the scope answers read: the scoped tier or the scoped candidate round is asked. */
        const usingScope = (): void => {
          for (const node of scope?.nodes ?? []) used.add(node.question);
        };
        /** The scope stops narrowing for the rest of the turn. */
        const widenScope = (reason: string): void => {
          if (scopeKeys === undefined) return;
          scopeKeys = undefined;
          trace.scope!.widened ??= { reason };
        };
        if (targets === undefined) {
          const severalIds = [editSeveralId!, ...(scope?.nodes ?? []).map((node) => node.question)];
          recall(severalIds);
          const unaskedSeveral = severalIds.filter((id) => !answers.has(id));
          if (unaskedSeveral.length > 0)
            await askAll(unaskedSeveral, programState, "classifier-edit-several");
          if (scope !== undefined) {
            if (scope.nodes.some((node) => answers.get(node.question)?.type !== "noul"))
              return failed(
                classifierControllerFault(
                  "invalid-answer",
                  "the classifier gave no answer for a scope question",
                ),
              );
            scopeKeys = scopeKeysOf(scope);
          }
          const trigger = reader.get(editSeveralId!);
          if (trigger?.type !== "noul")
            return failed(
              classifierControllerFault(
                "invalid-answer",
                "the classifier gave no answer for how many things to change",
              ),
            );
          const severalDecision = decideNoul(trigger.noul, rule);
          if (severalDecision === "tie")
            return pendingEdit(editSeveralId!, "how many things to change", ["yes", "no"]);
          if (severalDecision === "yes") {
            // One yes/no per candidate, each with its own description, and their count: independent
            // questions cannot compare candidates, so the count is the cross-check.
            // Two candidates that read the same would get one answer between them, so neither is asked.
            // With a scope, the round is first asked over the scoped candidates and the ones on the
            // page; no yes and no unsure, or a count above the yes answers, reruns it over every
            // candidate, as the form's "something not listed" does. The answers asked are kept.
            const onPage =
              evidence === undefined || evidence.partial
                ? undefined
                : new Set(
                    candidates.flatMap((candidate) =>
                      shownOfKey(candidate.key) === undefined ? [] : [candidate.key],
                    ),
                  );
            const roundOver = async (over: readonly (typeof candidates)[number][]) => {
              if (new Set(over.map((candidate) => candidate.description)).size !== over.length)
                return beyondClassifier(
                  classifierUncovered(
                    "unaskable",
                    null,
                    "two of the possible targets read the same and cannot be told apart; nothing was saved",
                  ),
                );
              // A rerun asks the questions the scoped round left out and reads the rest again.
              const asked = over.map((candidate) => ({
                candidate,
                id: book.entries.has(`edit-candidate-${candidate.key}`)
                  ? `edit-candidate-${candidate.key}`
                  : editCandidateQuestion(book, candidate),
              }));
              const countId = book.entries.has(EDIT_COUNT_ID)
                ? EDIT_COUNT_ID
                : editCountQuestion(book);
              const ids = [...asked.map((row) => row.id), countId];
              recall(ids);
              const unasked = ids.filter((id) => !answers.has(id));
              if (unasked.length > 0)
                await askAll(unasked, programState, "classifier-edit-candidates");
              const count = readEdit(countId, "number of things to change");
              const decided = asked.map(({ candidate, id }) => {
                const answer = reader.get(id);
                if (answer?.type !== "noul")
                  return failed(
                    classifierControllerFault(
                      "invalid-answer",
                      `the classifier gave no answer for ${candidate.label}`,
                    ),
                  );
                return { candidate, answer: decideNoul(answer.noul, rule), yes: answer.noul };
              });
              /** The candidates that hold a yes answer: a container's words are its inner element's. */
              const holding = new Set(
                decided.flatMap((row) => (row.answer === "yes" ? row.candidate.within : [])),
              );
              const counted =
                "tie" in count
                  ? "unsure"
                  : count.pick === EDIT_COUNT_MORE
                    ? EDIT_COUNT_MORE
                    : EDIT_COUNTS.indexOf(count.pick as (typeof EDIT_COUNTS)[number]) + 1;
              const read = (named: boolean) =>
                readEditTargets(
                  counted,
                  decided.map(({ candidate, answer, yes }) => ({
                    key: candidate.key,
                    answer:
                      named &&
                      answer === "no" &&
                      !holding.has(candidate.key) &&
                      spelledOut(candidate.key)
                        ? ("tie" as const)
                        : answer,
                    yes,
                    picked: shownOfKey(candidate.key)?.selected === true,
                    within: candidate.within,
                    // A page or form that shows a collection, and its `Collection` instance, count with it.
                    shows: [...collectionOf].flatMap(([key, collection]) =>
                      showsFields(candidate.key, collection) || declares(candidate.key, collection)
                        ? [key]
                        : [],
                    ),
                  })),
                );
              // A candidate the request names is offered even when its own answer is no, as an unsure one is,
              // when the answers do not already settle the targets.
              const given = read(false);
              const reading =
                given.kind === "ask" || (given.kind === "leave" && given.why === "none")
                  ? read(true)
                  : given;
              const yes = decided.flatMap((row) =>
                row.answer === "yes" ? [row.candidate.key] : [],
              );
              return {
                count,
                counted,
                reading,
                yes: yes.length,
                // The yes answers that hold no other yes answer: a container's words are its inner element's.
                innermost: yes.filter((key) => !holding.has(key)),
                tied: decided.flatMap((row) => (row.answer === "tie" ? [row.candidate.key] : [])),
              };
            };
            const scoped =
              scopeKeys === undefined
                ? undefined
                : candidates.filter(
                    (candidate) =>
                      scopeKeys!.has(candidate.key) || onPage?.has(candidate.key) === true,
                  );
            let round = await roundOver(scoped ?? candidates);
            if (scoped !== undefined) {
              usingScope();
              const none = round.reading.kind === "leave" && round.reading.why === "none";
              const above = typeof round.counted === "number" && round.counted > round.yes;
              if (none || above) {
                widenScope(none ? "no-candidate-yes" : "count-above-yes");
                round = await roundOver(candidates);
              }
            }
            const { count, reading } = round;
            // The things the user switched on beside the scoped form's "something not listed" are
            // the widened form's, switched on, beside what the rerun offers: the user already chose them.
            const kept = plan.editOn ?? [];
            if (kept.length > 0 && !(reading.kind === "leave" && reading.why === "too-many")) {
              const found =
                reading.kind === "ask"
                  ? reading.offered
                  : reading.kind === "targets"
                    ? reading.targets
                    : [];
              const on = [...new Set([...kept, ...(reading.kind === "ask" ? reading.on : found)])];
              return askTargets(
                [...new Set([...found, ...kept])],
                on.length > EDIT_TARGETS_MAX ? kept : on,
              );
            }
            // A count of one takes the single path's target question instead of the form.
            const countedOne = "pick" in count && count.pick === EDIT_COUNTS[0];
            // A decided count of two or three asks the focused round before the form.
            const settled =
              reading.kind === "ask" && !countedOne && typeof round.counted === "number"
                ? await focused(reading.offered, round.counted)
                : undefined;
            if (settled !== undefined) targets = settled;
            else if (reading.kind === "ask" && !countedOne)
              return askTargets(reading.offered, reading.on, { scoped: scopeKeys !== undefined });
            else if (reading.kind === "ask")
              countedOneForm = {
                offered: reading.offered,
                on: reading.on,
                scoped: scopeKeys !== undefined,
                innermost: round.innermost,
                tied: round.tied,
              };
            if (reading.kind === "leave")
              return reading.why === "none"
                ? noTarget()
                : beyondClassifier(
                    classifierUncovered(
                      "several-targets",
                      null,
                      `the request asks to change more than ${EDIT_TARGETS_MAX} things, and the classifier changes at most ${EDIT_TARGETS_MAX} per request; nothing was saved`,
                    ),
                  );
            else if (reading.kind === "targets") targets = reading.targets;
          }
        } else if (targets.some((key) => blocked.has(key))) {
          return unchangeable(targets.find((key) => blocked.has(key))!);
        } else if (!targets.every((key) => candidateOf.has(key))) {
          return failed(
            classifierStale(
              "unreadable",
              "the question's targets are not among this program's collections, template instances and elements",
            ),
          );
        }
        // A kept form answer belongs to a collection that is one of the targets.
        if (
          plan.editFields !== undefined &&
          !Object.keys(plan.editFields).every(
            (key) => targets?.includes(key) === true && collectionOf.has(key),
          )
        ) {
          return failed(
            classifierStale(
              "unreadable",
              "the question's kept form answers are not for collections among its targets",
            ),
          );
        }
        if (plan.editUnlisted === true)
          return beyondClassifier(
            classifierUncovered(
              "no-target",
              null,
              "the request changes something that is not among the collections, template instances and elements the classifier can change; nothing was saved",
            ),
          );
        /** Two or three things: each gets its own questions below, and the single path's round is not asked. */
        const several = targets !== undefined && targets.length > 1;
        /** The one target the candidate answers or the user's form chose: the target question is not asked. */
        const forced = several ? undefined : targets?.[0];
        // What one target's change takes, for the single path and for each of several targets alike:
        // `about` gives a target's questions their ids and names the target to the user.
        const editState = {
          ...programState,
          changes: [
            ...ELEMENT_EDIT_CAPABILITIES.map((capability) => capability.criterion),
            ...(values.length === 0 ? [] : [DECLARATION_VALUE_CRITERION]),
          ],
        };
        /** A recorded yes/no answer, decided; undefined when unasked. */
        const nouled = (id: string) => {
          const answer = answers.get(id);
          return answer?.type === "noul" ? decideNoul(answer.noul, rule) : undefined;
        };
        // Whether the request asks for a value change, about the whole request: the leftover
        // check counts a value part as listed, so a path that changes no value reads this.
        const valueMember = values.length === 0 ? undefined : askValueMember(book);
        /** The end of a path that changes no value when the request asks for one too: a value changes only on its own. */
        const valueLeft = (): ClassifierTurnOutcome | undefined => {
          if (valueMember === undefined) return undefined;
          const decision = nouled(valueMember);
          if (decision === undefined)
            return failed(
              classifierControllerFault(
                "invalid-answer",
                "the classifier gave no answer for a value change",
              ),
            );
          if (decision === "tie") return pendingEdit(valueMember, "a value change", ["yes", "no"]);
          return decision === "yes"
            ? beyondClassifier(
                classifierUncovered(
                  "several-targets",
                  null,
                  "the request also changes a value written in the code; the classifier changes a value only on its own, not beside other changes; nothing was saved",
                ),
              )
            : undefined;
        };
        type Planner = {
          readonly capability: ElementEditCapability;
          plan(facts: HostElementFactsV1, catalog: HostCatalogValuesV1): ElementEditPlan;
        };
        /** One target's capability questions: every capability's membership and arguments. */
        const askCapabilities = (about: EditQuestionTarget) =>
          ELEMENT_EDIT_CAPABILITIES.map((capability) => ({
            capability,
            member: editCapabilityQuestion(book, capability, about),
            asked: capability.ask(book, spans, about),
          }));
        /**
         * What an element edit needs that no target decides: nothing left over, at least one included
         * capability and its arguments. Read once the target is known and before its facts are, so
         * the user is never asked about a change and then refused for one of these. The form that
         * picks the targets is asked earlier and reads none of them. One of several targets has no
         * leftover question (`leftoverId`): every target's list leaves the other targets' parts over.
         * A tied capability is the user's yes or no unless `editCapabilityTieIsNo` reads it as no;
         * one answered yes or tied whose answers name a variant beside a setting answered yes is
         * left out (`editCapabilityNamesVariant`, `asVariant`) unless `keepVariant`: `planElement`
         * restores it (`otherwise`) when the setting question does not set that variant; `target` is
         * the element the round asks about, read
         * for whether it renders as a catalog component (`rendersAs`). `past`: read on past the first tie, so a capability the answers already include is seen
         * to lack a value before the user is asked about another; the question then carries the
         * planners of the capabilities that are settled.
         */
        type Preflight =
          | (Asking & { readonly planners?: readonly Planner[] })
          | { readonly uncovered: ClassifierDiagnostic }
          | {
              readonly planners: readonly Planner[];
              readonly asVariant?: {
                readonly named: EditNamedVariant;
                otherwise(): Preflight;
              };
            };
        const preflight = (
          round: ReturnType<typeof askCapabilities>,
          about: EditQuestionTarget,
          target: SourceCandidateV1,
          leftoverId?: string,
          past = false,
          keepVariant = false,
        ): Preflight => {
          let open: Asking | undefined;
          if (leftoverId !== undefined) {
            const leftover = readEdit(leftoverId, "edit leftover answer");
            if ("tie" in leftover)
              return { ask: () => pendingEdit(leftoverId, "uncovered part", leftover.tie) };
            if (leftover.pick === LEFTOVER_UNLISTED)
              return {
                uncovered: classifierUncovered(
                  "unlisted-part",
                  null,
                  "a part of the request is outside the changes classifier can make to an element and outside the offered spans",
                ),
              };
            if (leftover.pick !== LEFTOVER_NOTHING)
              return {
                uncovered: classifierUncovered(
                  "leftover",
                  spans.spans[Number(leftover.pick.slice(1))] ?? null,
                  "none of the changes classifier can make to an element does this part; nothing was saved",
                ),
              };
          }
          const decisions: ClassifierEditDecisions = {
            choice: (id) => {
              const answer = reader.get(id);
              return answer?.type === "choice" ? decide(answer, rule) : undefined;
            },
            noul: (id) => {
              const answer = reader.get(id);
              return answer?.type === "noul" ? decideNoul(answer.noul, rule) : undefined;
            },
          };
          const decided = round.map((row) => {
            const answer = reader.get(row.member);
            if (answer?.type !== "noul")
              return failed(
                classifierControllerFault(
                  "invalid-answer",
                  `the classifier gave no answer for ${about.named(row.capability.label)}`,
                ),
              );
            return { row, decision: decideNoul(answer.noul, rule) };
          });
          const yes = new Set(
            decided.flatMap((entry) => (entry.decision === "yes" ? [entry.row.capability.id] : [])),
          );
          const included: (typeof round)[number][] = [];
          const rendered = rendersAs(target);
          const variants = catalogVariants(
            rendered?.startsWith("karst/catalog#") === true
              ? rendered.slice("karst/catalog#".length)
              : undefined,
          );
          let named: EditNamedVariant | undefined;
          for (const { row, decision } of decided) {
            const names =
              decision === "no" || keepVariant
                ? undefined
                : editCapabilityNamesVariant(row.asked, decisions, yes, variants);
            if (names !== undefined) {
              named = names;
              continue;
            }
            if (
              decision === "tie" &&
              !editCapabilityTieIsNo(
                row.capability,
                yes,
                () => rendersAs(target)?.startsWith("karst/catalog#") === true,
                () => row.asked.read(decisions),
              )
            ) {
              const asking = {
                ask: () =>
                  pendingEdit(row.member, about.named(row.capability.label), ["yes", "no"]),
              };
              if (!past) return asking;
              open ??= asking;
            }
            if (decision === "yes") included.push(row);
          }
          if (included.length === 0)
            return (
              open ?? {
                uncovered: classifierUncovered(
                  "no-construction",
                  null,
                  `${about.named("the request asks for none of the changes classifier can make to an element")}; nothing was saved`,
                ),
              }
            );
          // A structural change is the element's whole change: beside another, neither is made.
          const structural = included.find((row) => row.capability.structural !== undefined);
          const said = structural?.capability.structural;
          if (said !== undefined && included.length > 1)
            return {
              uncovered: classifierUncovered(
                "unsupported-target",
                null,
                `${about.named(
                  `the request asks to ${said.verb} the element and also for ${included
                    .filter((row) => row !== structural)
                    .map((row) => row.capability.label)
                    .join(" and ")}; ` + `${said.done} element cannot be changed as well`,
                )}; nothing was saved`,
              ),
            };
          const planners: Planner[] = [];
          for (const row of included) {
            const args = row.asked.read(decisions);
            if (args.kind === "tie") {
              const asking = {
                ask: () => pendingEdit(args.question, about.named(args.label), args.keys),
              };
              if (!past) return asking;
              open ??= asking;
              continue;
            }
            if (args.kind === "missing")
              return {
                uncovered: classifierUncovered(
                  "missing-value",
                  null,
                  `${about.named(args.detail)}; nothing was saved`,
                ),
              };
            if (args.kind === "unanswered")
              return failed(
                classifierControllerFault(
                  "invalid-answer",
                  `the classifier gave no ${about.named(args.label)}`,
                ),
              );
            planners.push({ capability: row.capability, plan: args.plan });
          }
          if (open !== undefined) return { ...open, planners };
          return named === undefined
            ? { planners }
            : {
                planners,
                asVariant: {
                  named,
                  otherwise: () => preflight(round, about, target, leftoverId, past, true),
                },
              };
        };
        type Assessed =
          | { readonly facts: HostElementFactsV1; readonly plans: readonly ElementEditPlan[] }
          | { readonly stop: string };
        const assessed = new Map<SourceCandidateV1, Assessed>();
        /**
         * An element's facts, read once, and what each included capability plans on it; or why it
         * cannot be the target. The options were filtered by the same rules; this read is the authority.
         */
        const assess = async (
          candidate: SourceCandidateV1,
          planners: readonly Planner[],
        ): Promise<Assessed> => {
          const known = assessed.get(candidate);
          if (known !== undefined) return known;
          const facts = await catalog.elementFacts!(
            candidate.address as Parameters<NonNullable<ClassifierCatalogPort["elementFacts"]>>[0],
          );
          if ("refused" in facts)
            return failed(
              classifierControllerFault(
                "unexpected-result",
                `the element read refused: ${facts.refused.map((row) => `${row.code} ${row.message}`).join("; ")}`,
              ),
            );
          const named = describe(candidate);
          const check = (): Assessed => {
            const tag = facts.tag;
            const mount =
              tag.kind !== "project"
                ? undefined
                : owned?.find(
                    (declaration) =>
                      declaration.path === tag.component.path &&
                      declaration.name === tag.component.name,
                  )?.instance;
            if (facts.instance !== undefined)
              return {
                stop: `the element ${named} is inside template instance ${facts.instance}, which the classifier changes only through its slots`,
              };
            if (mount !== undefined)
              return {
                stop: `the element ${named} is template instance ${mount}, which the classifier changes only through its slots`,
              };
            if (!facts.writable)
              return {
                stop: `this target cannot write ${candidate.module.path}, which holds the element ${named}`,
              };
            // A part picked inside a package rendering resolves to the use, and its outer uses
            // render it too: only a change of a use's properties reaches the part; any other
            // change would apply to a whole rendering.
            const key = elementKeys.get(candidate);
            const picked =
              key === undefined
                ? undefined
                : evidence?.picks.find((pick) => pick.part !== null && pick.keys.includes(key));
            const plans: ElementEditPlan[] = [];
            for (const planner of planners) {
              if (
                picked !== undefined &&
                picked.part !== null &&
                !PART_CAPABILITIES.has(planner.capability.id)
              )
                return {
                  stop: `${planner.capability.label} does not apply to the selected <${picked.part}>${picked.text === "" ? "" : ` ${JSON.stringify(picked.text)}`}: it is a part inside the rendering of ${named}, and a change at that use would apply to the whole rendering`,
                };
              const planned = planner.plan(facts, catalogValues);
              if (planned.kind === "unsupported")
                return {
                  stop: `${planner.capability.label} does not apply to the element ${named}: ${planned.detail}`,
                };
              plans.push(planned);
            }
            return { facts, plans };
          };
          const result = check();
          assessed.set(candidate, result);
          return result;
        };
        const unsupported = (detail: string): never =>
          beyondClassifier(
            classifierUncovered("unsupported-target", null, `${detail}; nothing was saved`),
          );
        const unanswerable = (named: string): string =>
          `the element ${named} is not proven to render once, and changing every place it appears needs a user's answer`;
        /**
         * One element's change, settled and checked: the operations of its `nf-edit` (none when it
         * already has every asked value), the lines and notes that say it, and what the done summary
         * says of it (`done`).
         */
        interface ElementPlan {
          readonly named: string;
          readonly facts: HostElementFactsV1;
          readonly operations: SourceTargetNfEditV1["operations"];
          readonly lines: readonly string[];
          readonly notes: readonly string[];
          readonly done: string;
          /** What a plan whose check found nothing to change ends with (a move to where the element is). */
          readonly unchanged?: string;
        }
        /**
         * Why the host's guards or the NF operations do not make an element's change, from a check's
         * or a save's refusal: code of a template instance the change would touch (KST_EDIT_INSIDE_TEMPLATE_INSTANCE, by its
         * `reason`), or a shape or a text the operations do not take (KST_EDIT_OPERATION_REFUSED, KST_SOURCE_OPERATION_INAPPLICABLE), which is
         * Pi's. `subject` names the elements ("the element X"), and `operations` are their change.
         * Undefined for any other refusal.
         */
        const notClassifiers = (
          diagnostics: readonly {
            readonly code: string;
            readonly message: string;
            readonly repair?: { readonly params?: Readonly<Record<string, unknown>> };
          }[],
          subject: string,
          operations: SourceTargetNfEditV1["operations"],
        ): string | undefined => {
          const inside = diagnostics.find(
            (row) => row.code === "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
          );
          if (inside !== undefined) {
            const instance = `template instance ${String(inside.repair?.params?.instance)}`;
            const removing = operations.some((operation) => operation.kind === "jsx.remove");
            switch (inside.repair?.params?.reason) {
              case "reference":
                return `${subject} is, or is inside, the reference to ${instance}, whose update rewrites it; the classifier changes the instance only through its slots`;
              case "holds":
                return `${removing ? `removing ${subject} would also remove` : `this change of ${subject} would also replace`} ${instance}, which the classifier changes only through its slots`;
              case "carried":
                return `moving ${subject} would also move or export code of ${instance}, which the classifier changes only through its slots`;
              default:
                return `${subject} is inside ${instance}, which the classifier changes only through its slots`;
            }
          }
          const shape = diagnostics.find(
            (row) =>
              row.code === "KST_EDIT_OPERATION_REFUSED" ||
              row.code === "KST_SOURCE_OPERATION_INAPPLICABLE",
          );
          if (shape === undefined) return undefined;
          const reason = shape.repair?.params?.reason;
          const owners = new Set(
            operations.map((operation) =>
              "target" in operation ? JSON.stringify(operation.target) : operation.kind,
            ),
          ).size;
          return `the host cannot make this change to ${subject}: ${
            typeof reason === "string" && Object.hasOwn(NF_REFUSAL_REASONS, reason)
              ? NF_REFUSAL_REASONS[reason]!(owners > 1 ? SEVERAL_SUBJECTS : ONE_SUBJECT)
              : shape.message
          }`;
        };
        /**
         * A check's refusal: a change the host foresees it does not make leaves the classifier, and a
         * moved basis or a host fault is the turn's. Any other refusal answers what the controller
         * built, so it is the controller's fault.
         */
        const checkRefused = (
          diagnostics: Extract<HostEditCheckV1, { readonly kind: "refused" }>["diagnostics"],
          subject: string,
          operations: SourceTargetNfEditV1["operations"],
        ): never => {
          const why = notClassifiers(diagnostics, subject, operations);
          if (why !== undefined) return unsupported(why);
          const first = diagnostics[0];
          if (first === undefined)
            return failed(
              classifierControllerFault(
                "unexpected-result",
                `the check of the change of ${subject} refused without a diagnostic`,
              ),
            );
          if (first.code === "KST_SOURCE_TARGET_STALE" || first.fault !== "user")
            return failed(first as unknown as ClassifierDiagnostic);
          return failed(
            classifierControllerFault("unexpected-result", `${first.code}: ${first.message}`),
          );
        };
        /** What a check says of the declarations an edit leaves unread, which stay in the source; undefined for none. */
        const unreadNote = (
          unread: Extract<HostEditCheckV1, { readonly kind: "checked" }>["unreferenced"],
        ): string | undefined => {
          if (unread.length === 0) return undefined;
          const names = (row: (typeof unread)[number]): string =>
            row.names.length === 1
              ? row.names[0]!
              : `${row.names.slice(0, -1).join(", ")} and ${row.names.at(-1)!}`;
          return (
            `After this change nothing reads ${unread.map((row) => `${names(row)} in ${row.component === undefined ? row.path : `${row.component} (${row.path})`}`).join(", or ")}; ` +
            `${unread.flatMap((row) => row.names).length === 1 ? "it stays" : "they stay"} in the source.`
          );
        };
        /** The scope a check of an element's edit runs with: the user's answer, else every place unless it renders once (the save's after the change-all question). */
        const checkScope = (key: string, planned: ElementPlan): "all" | undefined =>
          plan.editScope?.[key] ?? (planned.facts.renderScope.scope === "once" ? undefined : "all");
        /**
         * A move's plan as its check found it: a move to where the element is changes nothing and
         * says so; a move to another module says what it did with the declarations it reads.
         */
        const moveChecked = (
          planned: ElementPlan,
          changed: boolean,
          carried: readonly NfMovedDeclarationV1[],
        ): ElementPlan => {
          if (!changed)
            return {
              ...planned,
              operations: [],
              notes: ["It is already there, so nothing changes."],
              done: "already there",
              unchanged: MOVE_UNCHANGED,
            };
          const note = movedDeclarationsNote(carried);
          return note === undefined ? planned : { ...planned, notes: [...planned.notes, note] };
        };
        /**
         * Check mode, before the review: the
         * element's `nf-edit` run as its save runs it, with the scope the save sends once the user
         * agrees to change every place (asked after the review). A refusal the host foresees ends the
         * request here, as at the save (`checkRefused`); the declarations it leaves unread are said,
         * and stay in the source. An unchanged edit is still submitted: the save says so, but for a
         * move (`moveChecked`).
         */
        const checkElement = async (
          candidate: SourceCandidateV1,
          planned: ElementPlan,
        ): Promise<ElementPlan> => {
          if (planned.operations.length === 0) return planned;
          const scope = checkScope(elementKeys.get(candidate)!, planned);
          const checked = await catalog.checkEdit!({
            nfEdit: { operations: planned.operations, ...(scope === undefined ? {} : { scope }) },
          });
          if (checked.kind === "refused")
            return checkRefused(
              checked.diagnostics,
              `the element ${planned.named}`,
              planned.operations,
            );
          const note = unreadNote(checked.unreferenced);
          const noted =
            note === undefined ? planned : { ...planned, notes: [...planned.notes, note] };
          return planned.operations[0]?.kind === "jsx.move"
            ? moveChecked(noted, checked.changed, checked.operations?.[0]?.declarations ?? [])
            : noted;
        };
        /**
         * Where a move puts the element: the classifier's answer among its parent's children, as
         * the user reads them, or somewhere else; then the element it goes into, among those that
         * can hold it (the page's tiers first, as for targets), and the position there. A tie is
         * the user's. A place the move cannot take is unsupported before anything is checked or
         * reviewed. A move into another parent says the element starts fresh; a reorder says
         * nothing about state.
         */
        const planMove = async (
          candidate: SourceCandidateV1,
          facts: HostElementFactsV1,
          about: EditQuestionTarget,
        ): Promise<Asking | Exclude<ElementEditPlan, { readonly kind: "ask" | "move" }>> => {
          const { holder } = facts;
          if (holder.kind === "other")
            return failed(
              classifierControllerFault(
                "unexpected-result",
                "a move was planned for an element no JSX element or fragment holds",
              ),
            );
          const at = (handle: Required<NfNodeHandleV1>): SourceCandidateV1 =>
            candidateAt(handle) ??
            failed(
              classifierControllerFault(
                "unexpected-result",
                `the facts hold no element at ${handle.path} ${handle.occurrence.join(".")}`,
              ),
            );
          const unknownPlace = (): never =>
            beyondClassifier(
              classifierUncovered(
                "missing-value",
                null,
                `${about.named("the request does not say where the element goes")}; nothing was saved`,
              ),
            );
          const placeLabel = about.named("where the element goes");
          /** The classifier's position among `positions`, and `more` options; a tie is the user's. */
          const choose = async (
            id: string,
            instructions: string,
            positions: readonly MovePosition[],
            more: Readonly<Record<string, { readonly criterion: string; readonly label: string }>>,
            stateNow: unknown,
            container: string,
          ): Promise<string | Asking> => {
            const criteria: Record<string, string> = {
              ...Object.fromEntries(positions.map((row) => [row.key, row.criterion])),
              ...Object.fromEntries(Object.entries(more).map(([key, row]) => [key, row.criterion])),
              [EDIT_NONE]: "None of these: the request does not say where the element goes",
            };
            const labels = {
              ...Object.fromEntries(positions.map((row) => [row.key, row.where])),
              ...Object.fromEntries(Object.entries(more).map(([key, row]) => [key, row.label])),
              [EDIT_NONE]: "not stated",
            };
            const decision = await decideEdit(
              id,
              placeLabel,
              { type: "choice", instructions, criteria },
              labels,
              stateNow,
              Object.keys(criteria).length > options.client.configuration.maxChoiceOptions
                ? `the places among the elements of ${container}`
                : undefined,
            );
            return "tie" in decision
              ? { ask: () => pendingEdit(id, placeLabel, decision.tie) }
              : decision.pick;
          };
          const parent = at(holder.parent);
          const parentNamed = describe(parent);
          const own = handleKey(facts.element.path, facts.element.occurrence);
          const siblings = holder.children.flatMap((handle, index) =>
            handleKey(handle.path, handle.occurrence) === own
              ? []
              : [{ index, handle, named: describe(at(handle)) }],
          );
          // The start and the end are places even beside text alone.
          const here = movePositions(siblings, parentNamed);
          const ELSEWHERE = "elsewhere";
          const picked = await choose(
            about.id("edit-move-position"),
            `The latest request moves one element (see element) that ${parentNamed} holds (see parent). Where does it go?`,
            here,
            {
              [ELSEWHERE]: {
                criterion: `Somewhere else: into another element, out of ${parentNamed}`,
                label: "somewhere else",
              },
            },
            { ...editState, element: candidate.excerpt, parent: parent.excerpt },
            parentNamed,
          );
          if (typeof picked !== "string") return picked;
          if (picked === EDIT_NONE) return unknownPlace();
          if (picked !== ELSEWHERE) {
            const position = here.find((row) => row.key === picked)!;
            return {
              kind: "structural",
              line: `move the element ${position.where}`,
              done: `moved ${position.where}`,
              operation: {
                kind: "jsx.move",
                target: facts.element,
                parent: holder.parent,
                placement: position.placement,
              },
            };
          }

          // The element it goes into: one that holds content and shows it once,
          // but the element itself and its parent. The user's picks come first, each picked
          // element that cannot hold it with why; then the page's; then every one.
          const ownKey = elementKeys.get(candidate);
          const parentKey = elementKeys.get(parent);
          const within = (row: SourceCandidateV1): boolean => {
            const site = rowOf.get(siteKey(row))!;
            const occurrence = site.row.occurrencePath.map((step) => step.index);
            return (
              site.coverage.path === facts.element.path &&
              facts.element.occurrence.every((step, index) => occurrence[index] === step)
            );
          };
          const into = elements.filter(
            (row) =>
              row !== parent &&
              !within(row) &&
              moveIntoTag(tagOf(row), catalogValues) === undefined,
          );
          const intoKeys = new Set(into.map((row) => elementKeys.get(row)!));
          /** Why the element cannot go into a picked candidate that is not among `into`. */
          const cannot = new Map<string, { readonly label: string; readonly why: string }>();
          type IntoTier = { readonly id: string; readonly keys?: ReadonlySet<string> };
          const tiers: IntoTier[] = [];
          if (evidence !== undefined) {
            const picks = new Set(
              evidence.picks
                .flatMap((pick) => pick.keys)
                .filter((key) => key !== ownKey && key !== parentKey),
            );
            for (const key of picks) {
              if (intoKeys.has(key)) continue;
              const element = elementOf.get(key);
              const why =
                blocked.get(key)?.why ??
                (element !== undefined
                  ? moveIntoTag(tagOf(element), catalogValues)
                  : instanceLabels[key] !== undefined
                    ? "it is a template instance, which the classifier changes only through its slots"
                    : undefined);
              const label =
                element !== undefined
                  ? describe(element)
                  : blocked.get(key) !== undefined
                    ? `${blocked.get(key)!.candidate.label} in ${blocked.get(key)!.candidate.module.path}`
                    : instanceLabels[key];
              if (why !== undefined && label !== undefined) cannot.set(key, { label, why });
            }
            const offered = new Set(
              [...picks].filter((key) => intoKeys.has(key) || cannot.has(key)),
            );
            if (offered.size > 0)
              tiers.push({ id: about.id("edit-move-into-selected"), keys: offered });
            if (!evidence.partial) {
              const onPage = new Set([...intoKeys].filter((key) => shownOfKey(key) !== undefined));
              if (onPage.size > 0)
                tiers.push({ id: about.id("edit-move-into-on-page"), keys: onPage });
            }
          }
          if (into.length > 0) tiers.push({ id: about.id("edit-move-into") });
          const intoLabel = about.named("the element it moves into");
          const intoLabels = {
            ...Object.fromEntries(into.map((row) => [elementKeys.get(row)!, describe(row)])),
            ...Object.fromEntries([...cannot].map(([key, row]) => [key, row.label])),
            [EDIT_NONE]: "none of these",
          };
          const instructions = `The latest request moves one element (see element) out of ${parentNamed} into another element. Which element does it go into?`;
          const none = "None of these: the element goes into something not listed";
          const intoState = { ...editState, element: candidate.excerpt };
          let chosen: SourceCandidateV1 | undefined;
          for (const tier of tiers) {
            const listed = into.filter(
              (row) => tier.keys === undefined || tier.keys.has(elementKeys.get(row)!),
            );
            const refused = Object.fromEntries(
              [...cannot]
                .filter(([key]) => tier.keys?.has(key) === true)
                .map(([key, row]) => [
                  key,
                  `${row.label}, which the element cannot go into (${row.why})`,
                ]),
            );
            const question: ClassifierChoiceQuestion = {
              type: "choice",
              instructions,
              criteria: { ...refused, [EDIT_NONE]: none },
            };
            const packed = orderAndPackCandidates({
              description: message,
              candidates: listed,
              key: (row) => elementKeys.get(row)!,
              distinctions,
              budget: {
                limits: options.client.configuration,
                state: modelState(withoutOverview(intoState), input),
                id: tier.id,
                // Under a chosen target the book names it in the instructions it sends.
                question: {
                  ...question,
                  instructions: book.instructionsFor(tier.id, question.instructions),
                },
              },
              ...(evidence === undefined ? {} : { shown: shownOf }),
            });
            const decision = await decideEdit(
              tier.id,
              intoLabel,
              {
                ...question,
                criteria: {
                  ...Object.fromEntries(
                    packed.options.map((option) => [option.key, option.criterion]),
                  ),
                  ...refused,
                  [EDIT_NONE]: none,
                },
              },
              intoLabels,
              intoState,
            );
            if ("tie" in decision)
              return { ask: () => pendingEdit(tier.id, intoLabel, decision.tie) };
            if (decision.pick !== EDIT_NONE) {
              const refusal = cannot.get(decision.pick);
              if (refusal !== undefined)
                return {
                  kind: "unsupported",
                  detail: `it cannot go into ${refusal.label}: ${refusal.why}`,
                };
              chosen = elementOf.get(decision.pick);
              break;
            }
            // "None" of every element, some of which did not fit the question, is not an answer about them.
            if (tier.keys === undefined && packed.rest.length > 0)
              return beyondClassifier(
                classifierUncovered(
                  "unaskable",
                  null,
                  `${into.length} elements the element could move into do not fit one classifier question; nothing was saved`,
                ),
              );
          }
          if (chosen === undefined)
            return beyondClassifier(
              classifierUncovered(
                "no-target",
                null,
                `${about.named("the request moves the element into something that is not among the elements classifier can move it into")}; nothing was saved`,
              ),
            );
          const target = await catalog.elementFacts!(
            chosen.address as Parameters<NonNullable<ClassifierCatalogPort["elementFacts"]>>[0],
          );
          if ("refused" in target)
            return failed(
              classifierControllerFault(
                "unexpected-result",
                `the element read refused: ${target.refused.map((row) => `${row.code} ${row.message}`).join("; ")}`,
              ),
            );
          const targetNamed = describe(chosen);
          // The intrinsic elements around the destination, innermost first, and inside the moved element, for the content model.
          const ancestors: (string | undefined)[] = [];
          for (let up = chosen; up.kind === "jsx-site" && up.parent !== null;) {
            const next = jsxOf.get(authoredSiteRefKey(up.parent.ref));
            if (next === undefined) break;
            ancestors.push(
              next.kind === "jsx-site" && next.head.kind === "intrinsic"
                ? next.head.tag
                : undefined,
            );
            up = next;
          }
          const inside = elementRows.flatMap((row) => {
            const occurrence = row.row.occurrencePath.map((step) => step.index);
            const below = jsxOf.get(authoredSiteRefKey(row.address.ref));
            return below?.kind !== "jsx-site" ||
              below.head.kind !== "intrinsic" ||
              row.coverage.path !== facts.element.path ||
              occurrence.length <= facts.element.occurrence.length ||
              !facts.element.occurrence.every((step, index) => occurrence[index] === step)
              ? []
              : [below.head.tag];
          });
          const why = moveIntoUnsupported(
            facts,
            target,
            targetNamed,
            { ancestors, inside },
            catalogValues,
          );
          if (why !== undefined) return { kind: "unsupported", detail: why };
          // An empty element takes it without a question.
          let where: string | undefined;
          let placement: Extract<
            SourceTargetNfEditV1["operations"][number],
            { readonly kind: "jsx.move" }
          >["placement"] = { kind: "last" };
          if (target.content.kind !== "none") {
            const positions = movePositions(
              childrenAt(target.element).map((row, index) => ({
                index,
                handle: row.handle,
                named: describe(row.candidate),
              })),
            );
            const position = await choose(
              about.id("edit-move-at"),
              `The latest request moves one element (see element) into ${targetNamed} (see into). Where in it does it go?`,
              positions,
              {},
              { ...intoState, into: chosen.excerpt },
              targetNamed,
            );
            if (typeof position !== "string") return position;
            if (position === EDIT_NONE) return unknownPlace();
            ({ where, placement } = positions.find((row) => row.key === position)!);
          }
          const placed = `into ${targetNamed}${where === undefined ? "" : `, ${where}`}`;
          return {
            kind: "structural",
            line: `move the element ${placed}`,
            done: `moved ${placed}`,
            note: MOVE_STARTS_FRESH,
            operation: {
              kind: "jsx.move",
              target: facts.element,
              parent: target.element,
              placement,
            },
          };
        };
        /**
         * One element's change from every included capability (`ready`), checked against the
         * element's facts: the follow-up questions the round's answers leave open, then the fold,
         * then the host's check (`checkElement`) unless the caller checks it with others (`check`).
         * A structural plan is the element's whole change.
         */
        const planElement = async (
          candidate: SourceCandidateV1,
          ready: Preflight,
          about: EditQuestionTarget,
          check = true,
        ): Promise<Asking | ElementPlan> => {
          if ("uncovered" in ready) return beyondClassifier(ready.uncovered);
          if ("ask" in ready) {
            // The capabilities already settled are checked against the element before the user is
            // asked about another. The check is of some planners only, so it is not kept.
            if (ready.planners !== undefined) {
              const checked = await assess(candidate, ready.planners);
              assessed.delete(candidate);
              if ("stop" in checked) return unsupported(checked.stop);
            }
            return ready;
          }
          const named = describe(candidate);
          const checked = await assess(candidate, ready.planners);
          if ("stop" in checked) return unsupported(checked.stop);
          const { facts, plans } = checked;
          // A run nobody can answer hands this off before the classifier is asked anything more.
          if (facts.renderScope.scope !== "once" && noUser) return unsupported(unanswerable(named));

          // What the round's answers leave open about this element, in one more request.
          const follow = plans.filter(
            (planned): planned is ElementEditAsk => planned.kind === "ask",
          );
          for (const planned of follow)
            book.addAs(planned.id, "edit", planned.label, planned.question, planned.labels);
          recall(follow.map((planned) => planned.id));
          const unaskedFollow = follow
            .filter((planned) => !answers.has(planned.id))
            .map((planned) => planned.id);
          if (unaskedFollow.length > 0)
            await askAll(
              unaskedFollow,
              { ...editState, element: candidate.excerpt },
              "classifier-edit-element",
            );
          /** The ids of the element's included capabilities but the one at `index`. */
          const othersOf = (index: number): ReadonlySet<string> =>
            new Set(
              ready.planners.filter((_, other) => other !== index).map((row) => row.capability.id),
            );
          /**
           * A follow-up's picks with the questions they lead to (`elementEditPicks`), each asked in
           * its own request about the element once the one before it is answered; or the user's
           * question on the first tie, or on a pick the user confirms (`confirm`), which is
           * recorded as a tie between the options offered. A resumed turn's recorded answer is confirmed:
           * it is the user's, or a pick this check already let through.
           */
          const settle = async (
            first: ElementEditAsk,
            others: ReadonlySet<string>,
          ): Promise<Asking | readonly ElementEditPick[]> => {
            for (;;) {
              const read = elementEditPicks(
                first,
                (asking) =>
                  answers.has(asking.id) ? readEdit(asking.id, asking.label) : undefined,
                others,
                (asking) => plan.prior?.[asking.id] !== undefined,
              );
              if ("tie" in read) {
                if (read.confirm === true)
                  answers.set(read.tie.id, decisionAnswer("choice", read.keys, rule));
                return {
                  ask: () => pendingEdit(read.tie.id, about.named(read.tie.label), read.keys),
                };
              }
              if ("picks" in read) return read.picks;
              const { id, label, question, labels } = read.unasked;
              book.addAs(id, "edit", label, question, labels);
              recall([id]);
              if (!answers.has(id))
                await askAll(
                  [id],
                  { ...editState, element: candidate.excerpt },
                  "classifier-edit-element",
                );
            }
          };
          // A capability left out for the variant its answers name stays out only when a setting
          // question sets that variant; otherwise it is restored and read as the preflight reads it.
          if (ready.asVariant !== undefined) {
            const index = ready.planners.findIndex((row) => row.capability.id === "prop");
            const setting = plans[index];
            if (setting?.kind === "ask") {
              const picks = await settle(setting, othersOf(index));
              if ("ask" in picks) return picks;
              const named = ready.asVariant.named;
              if (!picks.some(({ plan, key }) => editVariantPicked(named, plan.setting?.(key)))) {
                assessed.delete(candidate);
                return planElement(candidate, ready.asVariant.otherwise(), about, check);
              }
            }
          }
          let change = NO_ELEMENT_CHANGE;
          // The preflight lets a structural plan through alone.
          let structural: Extract<ElementEditPlan, { readonly kind: "structural" }> | undefined;
          const lines: string[] = [];
          const notes: string[] = [];
          for (const [index, planned] of plans.entries()) {
            let parts: Exclude<ElementEditPlan, { readonly kind: "ask" }>[];
            if (planned.kind !== "ask") parts = [planned];
            else {
              const others = othersOf(index);
              const picks = await settle(planned, others);
              if ("ask" in picks) return picks;
              parts = picks
                .filter(({ plan, key }) => plan.redundant?.(key, others) !== true)
                .map(({ plan, key }) => plan.answer(key));
            }
            const refused = (detail: string): never =>
              unsupported(
                `${ready.planners[index]!.capability.label} does not apply to the element ${named}: ${detail}`,
              );
            for (let settled of parts) {
              if (settled.kind === "move") {
                const placed = await planMove(candidate, facts, about);
                if ("ask" in placed) return placed;
                settled = placed;
              }
              if (settled.kind === "unsupported") return refused(settled.detail);
              if (settled.kind === "structural") structural = settled;
              else if (settled.kind === "ready") {
                // A contribution may refuse what an earlier capability set: the same stop as a failed check.
                const next = settled.apply(change);
                if ("kind" in next) return refused(next.detail);
                change = next;
              }
              lines.push(settled.line);
              if (settled.note !== undefined && !notes.includes(settled.note))
                notes.push(settled.note);
            }
          }
          const planned: ElementPlan = {
            named,
            facts,
            lines,
            notes,
            ...(structural === undefined
              ? { operations: lowerElementChange(facts, change), done: lines.join(", ") }
              : { operations: [structural.operation], done: structural.done }),
          };
          return check ? checkElement(candidate, planned) : planned;
        };
        /**
         * Not proven to render once: the user says whether every place changes. Asked last, so the
         * user is never asked about a change the review then refuses. The answer is kept under the
         * element's candidate key (`key`).
         */
        const scopeQuestion = (
          key: string,
          { named, facts, lines }: ElementPlan,
        ): ClassifierTurnOutcome => {
          recordQuestions();
          if (noUser) return unsupported(unanswerable(named));
          // One of several things left as it is drops the whole request, and the question says so.
          return finish(
            "Asked whether to change every place the element appears",
            { kind: "pending" },
            pickQuestion(
              `The element ${named} ${facts.renderScope.scope === "repeated" ? "appears" : "may appear"} in more than one place. ` +
                `This change (${lines.join(", ")}) applies to every place it appears. Change all, or leave it?` +
                (several ? " Leaving it makes none of the request's other changes either." : ""),
              [
                { key: "all", label: "Change all" },
                { key: "leave", label: several ? "Leave it and change nothing" : "Leave it" },
              ],
              {
                format: PENDING_FORMAT,
                kind: "element-scope",
                request: message,
                target: key,
                subject: "element",
                fingerprint: { ...basisPrint(observed), catalog: catalogDigest() },
                decisions: encodeDecisions(book, answers, rule) as JsonValue,
                ...editAnswers(),
              },
            ),
          );
        };

        /**
         * A refused element edit, a single one or an entry of a change set, as the host's own guards
         * decide it: an element inside a template instance (KST_EDIT_INSIDE_TEMPLATE_INSTANCE), one the host cannot prove
         * renders once (KST_EDIT_SCOPE_AMBIGUOUS), which is the same question to the user under the element's
         * candidate key (`key`), and a shape or a text the NF operations do not take (KST_EDIT_OPERATION_REFUSED,
         * KST_SOURCE_OPERATION_INAPPLICABLE), which is Pi's. Undefined for any other result.
         */
        const elementRefused = (
          result: SourceTargetResultV1,
          key: string,
          planned: ElementPlan,
        ): ClassifierTurnOutcome | undefined => {
          if (result.status !== "refused") return undefined;
          const why = notClassifiers(
            result.diagnostics,
            `the element ${planned.named}`,
            planned.operations,
          );
          const repeated =
            plan.editScope?.[key] === undefined
              ? result.diagnostics.find((row) => row.code === "KST_EDIT_SCOPE_AMBIGUOUS")
              : undefined;
          if (why !== undefined || repeated !== undefined) trace.result = resultSummary(result);
          if (why !== undefined) return unsupported(why);
          if (repeated !== undefined) return scopeQuestion(key, planned);
          return undefined;
        };

        /**
         * One template instance's change, settled: the update of the instance, or of its assembly
         * when the request changes a parameter. `slot` and `params` are what the shared-slot
         * question reads: the changed slot's address and the parameters the slot question offered.
         */
        interface InstancePlan {
          readonly name: string;
          readonly changed: string;
          readonly lines: readonly string[];
          readonly submission: Extract<
            Submission,
            | { readonly instanceMutation: InstanceMutation }
            | { readonly assemblyMutation: AssemblyMutation }
          >;
          /** The assembly the instance is a part of. */
          readonly assembly?: string;
          readonly slot?: string;
          readonly params: readonly string[];
          /** A slot's change as one write into the instance's recorded fills: a set that also writes a collection's place into the instance merges the two. */
          readonly fill?: {
            readonly path: readonly (string | number)[];
            readonly value: SourceTargetTemplateFillValueV1;
          };
        }
        /**
         * The slot path: which slot of the template instance `chosen`, or which parameter of its
         * assembly, the request changes, and to what value. The answer to a shared slot's question
         * is read under the instance's candidate key, which is `chosen`.
         *
         * `beside`: the chosen collections the instance holds a place of. Those places are the
         * places step's, so their slots are not offered, and the request may name the instance only
         * as such a place: that answer (`shows`) makes it no target. "No slot covers this" still
         * ends the request.
         */
        const planInstance = async (
          chosen: string,
          about: EditQuestionTarget,
          beside: readonly HostCollectionV1[] = [],
        ): Promise<
          | (Asking & { readonly assembly?: string; readonly updates?: string })
          | InstancePlan
          | { readonly shows: true }
        > => {
          const read = await host.instances(target, {
            attachmentKey: input.sessionId,
            query: { kind: "read", id: chosen },
          });
          if (!sameJson(read.basis, observed.basis))
            return failed(
              classifierStale("head", "the saved head changed during the instance read"),
            );
          if (read.result.kind === "refused")
            return failed(read.result.diagnostics[0] as ClassifierDiagnostic);
          if (read.result.kind !== "read")
            return failed(
              classifierControllerFault(
                "unexpected-result",
                "instance read answered another query",
              ),
            );
          const instance = read.result.instance;
          const fills = instanceSlotFillsV1(instance.record.fills);
          const rootTemplate = instanceTemplateRefV1(instance.record.item);
          const rootViews = await catalog.read(rootTemplate, fills);
          if ("refused" in rootViews) return failed(catalogRefused(rootViews));
          type EditSlot = {
            readonly template: SourceTargetTemplateRefV1;
            readonly address: string;
            readonly path: readonly (string | number)[];
            readonly label: string;
            readonly view: ClassifierCatalogSlot;
          };
          const slots: EditSlot[] = [];
          /** A list slot the request may add items to: a toolbar's or a row's actions. */
          type ListSlot = {
            readonly template: SourceTargetTemplateRefV1;
            readonly address: string;
            readonly path: readonly (string | number)[];
            readonly prefix: string;
            readonly slot: string;
            readonly label: string;
          };
          const lists: ListSlot[] = [];
          const collect = (
            template: SourceTargetTemplateRefV1,
            own: SourceTargetTemplateFillsV1,
            path: readonly (string | number)[],
            prefix: string,
          ): void => {
            // Root reads specialize children with the recorded parent's collection and visible bindings.
            for (const view of rootViews) {
              if (!view.id.startsWith(prefix)) continue;
              const local = view.id.slice(prefix.length);
              if (!local.includes("/") && view.kind === "child-list") {
                lists.push({
                  template,
                  address: view.id,
                  path: [...path, local],
                  prefix,
                  slot: local,
                  label: `add items to ${view.id} (${templateName(template)})${view.doc === undefined ? "" : `: ${view.doc}`}`,
                });
              }
              if (
                local.includes("/") ||
                view.kind === "scope-binding" ||
                view.kind === "child-template" ||
                view.kind === "child-list"
              )
                continue;
              slots.push({
                template,
                address: view.id,
                path: [...path, local],
                label: `${view.id} (${templateName(template)})${view.doc === undefined ? "" : `: ${view.doc}`}`,
                view: { ...view, id: local },
              });
            }
            for (const [name, value] of Object.entries(own)) {
              if (value.kind === "child-template")
                collect(value.template, value.fills, [...path, name, "fills"], `${prefix}${name}/`);
              else if (value.kind === "child-list")
                for (const [index, child] of value.items.entries()) {
                  collect(
                    child.template,
                    child.fills,
                    [...path, name, "items", index, "fills"],
                    `${prefix}${name}[${index}]/`,
                  );
                }
            }
          };
          collect(rootTemplate, fills, [], "");
          // A member also offers its assembly's parameters, read from the assembly record; the
          // collection stays (KST_COLLECTION_UPDATE_NOT_ADDITIVE). A replaced part
          // takes no assembly update, and a member whose assembly record is missing offers none.
          // A diverged instance offers none either: when its update conflicts with its hand edits, the replace repair
          // replays the slot question, and a replaced instance takes no assembly update, so both askings offer the same slots.
          const diverged = instance.status.integrity === "diverged";
          const membership =
            plan.editRepair === undefined && !diverged && instance.assembly?.record === undefined
              ? instance.assembly
              : undefined;
          const assemblyRead =
            membership === undefined
              ? undefined
              : await host.assemblies(target, {
                  attachmentKey: input.sessionId,
                  query: { kind: "assembly-read", id: membership.id },
                });
          if (assemblyRead !== undefined && !sameJson(assemblyRead.basis, observed.basis))
            return failed(
              classifierStale("head", "the saved head changed during the assembly read"),
            );
          const group =
            assemblyRead?.result.kind === "assembly" ? assemblyRead.result.assembly : undefined;
          const blueprint = group?.blueprint.name;
          const groupRead =
            group === undefined || catalog.readBlueprint === undefined
              ? undefined
              : await catalog.readBlueprint(group.blueprint.name, group.params);
          const params =
            groupRead === undefined || "refused" in groupRead
              ? []
              : blueprintParamSlots(
                  groupRead.params,
                  options.client.configuration.maxChoiceOptions,
                  (param) => param.kind === "collection",
                  true,
                ).filter((slot) => slot.kind !== "unfillable");
          // One of several targets that needs a repair first leaves the classifier: a change set's entries carry
          // none. That is a part whose assembly's record is missing. No slot decides it, so it is read
          // before the slot is asked of anyone. Hand edits need no repair first: the update merges with them,
          // and only a conflict the save reports leaves.
          if (several && instance.assembly?.record === "missing") {
            return beyondClassifier(
              classifierUncovered(
                "several-targets",
                null,
                `template instance ${instanceLabels[chosen] ?? chosen} (${chosen}) needs a repair first (the record of its assembly ${instance.assembly.id} is missing), ` +
                  "which a request that changes several things cannot carry; nothing was saved",
              ),
            );
          }
          // A question left open still says which assembly the instance is a part of: an update of that assembly beside it is a collision whatever the answer.
          // The slot question that offers "nothing of its own" is the exception: that answer makes the
          // instance no target, so its open question names no assembly and the replay checks the collision with the answer.
          const partOf = instance.assembly === undefined ? {} : { assembly: instance.assembly.id };
          // A slot keeps the key of its position among all the instance's slots, offered or not.
          const places = new Set(
            beside.flatMap((collection) =>
              collection.places.flatMap((place) =>
                place.class !== "hand-written" && place.instance === chosen ? [place.address] : [],
              ),
            ),
          );
          const slotKey = await selectEdit(
            about.id("edit-slot"),
            about.named("changed slot"),
            // The single path's state does not name the instance, so the question does.
            `Which slot of the template instance ${instanceLabels[chosen] ?? instance.root.name} does the latest request ask to change?`,
            {
              ...Object.fromEntries(
                slots.flatMap((slot, index) =>
                  places.has(slot.address) ? [] : [[`s${index}`, slot.label]],
                ),
              ),
              ...Object.fromEntries(lists.map((list, index) => [`l${index}`, list.label])),
              ...Object.fromEntries(
                params.map((param, index) => [
                  `p${index}`,
                  `parameter ${param.slot} of ${blueprint}${param.doc === null ? "" : `: ${param.doc}`}`,
                ]),
              ),
              ...(beside.length === 0 ? {} : { [EDIT_SLOT_SHOWS]: EDIT_SLOT_SHOWS_LABEL }),
              [EDIT_NONE]:
                "No slot covers this: the request asks to change something none of these slots sets",
            },
          );
          if (typeof slotKey !== "string")
            return beside.length === 0 ? { ...slotKey, ...partOf } : slotKey;
          if (slotKey === EDIT_SLOT_SHOWS) return { shows: true };
          // No raw edit inside a template instance, clean or diverged: the change is Pi's, before any repair is asked.
          if (slotKey === EDIT_NONE)
            return beyondClassifier(
              classifierUncovered(
                "no-covering-slot",
                null,
                `no slot of template instance ${instanceLabels[chosen] ?? chosen} (${chosen}) makes the change the request asks for; nothing was saved`,
              ),
            );
          const param = slotKey.startsWith("p") ? params[Number(slotKey.slice(1))]! : undefined;
          const list = slotKey.startsWith("l") ? lists[Number(slotKey.slice(1))]! : undefined;
          const slot =
            param === undefined && list === undefined
              ? slots[Number(slotKey.slice(1))]!
              : undefined;
          const changed =
            list !== undefined
              ? list.label
              : param === undefined
                ? slot!.label
                : `parameter ${param.slot}`;
          const recorded = list === undefined ? undefined : instanceSlotValueV1(fills, list.path);
          const existing = recorded?.kind === "child-list" ? recorded.items : [];
          let construction: ClassifierConstruction | undefined;
          if (param !== undefined) {
            construction = {
              id: "c0",
              template: rootTemplate,
              name: blueprint!,
              description: null,
              roles: [],
              fixed: {},
              slots: [param],
            };
          } else if (list !== undefined) {
            // The new items are read after the recorded ones and shown to the pool from index 0.
            const head = `${list.address}[`;
            const shift = (id: string): string | undefined => {
              if (!id.startsWith(head)) return id;
              const index = /^(\d+)\]/u.exec(id.slice(head.length));
              if (index === null || Number(index[1]) < existing.length) return undefined;
              return `${head}${Number(index[1]) - existing.length}${id.slice(head.length + index[1]!.length)}`;
            };
            const shifted: ClassifierCatalogPort = {
              ...catalog,
              read: async (_template, partial, where) => {
                const views = await catalog.read(rootTemplate, partial, where);
                return "refused" in views
                  ? views
                  : views.flatMap((view) => {
                      const id = shift(view.id);
                      return id === undefined
                        ? []
                        : [
                            {
                              ...view,
                              id,
                              dependsOn: view.dependsOn.flatMap((other) => shift(other) ?? []),
                            },
                          ];
                    });
              },
            };
            const appended = (own: Readonly<Record<string, ClassifierFill>>) => {
              const added = own[list.slot];
              return withInstanceSlotValueV1(fills, list.path, {
                kind: "child-list",
                items: [...existing, ...(added?.kind === "child-list" ? added.items : [])],
              } as SourceTargetTemplateFillValueV1) as Readonly<Record<string, ClassifierFill>>;
            };
            const made = await listAdditionConstruction(
              shifted,
              rootTemplate,
              rootViews,
              list.prefix,
              list.slot,
              appended,
              `${instance.root.name} ${list.address}`,
              options.client.configuration.maxChoiceOptions,
            );
            if ("refused" in made) return failed(catalogRefused(made));
            construction = made;
          } else {
            const at = slot!;
            // The existing slot enumerator sees the recorded upstream fills and only the selected slot.
            const selectedCatalog: ClassifierCatalogPort = {
              list: async () => [
                {
                  template: at.template,
                  description: null,
                  slots: [{ id: at.view.id, kind: at.view.kind, required: true }],
                },
              ],
              read: async (_template, partial, where) => {
                const next = partial[at.view.id];
                const views = await catalog.read(
                  rootTemplate,
                  next === undefined ? fills : withInstanceSlotValueV1(fills, at.path, next),
                  where,
                );
                return "refused" in views
                  ? views
                  : views
                      .filter((view) => view.id === at.address)
                      .map((view) => ({ ...view, id: at.view.id, required: true, dependsOn: [] }));
              },
              expressionSlot: (template, id, upstream) =>
                at.path.length === 1
                  ? catalog.expressionSlot(template, id, upstream)
                  : Promise.resolve(undefined),
            };
            const selectedPool = await buildClassifierConstructionPool(
              selectedCatalog,
              options.client.configuration.maxChoiceOptions,
            );
            if ("refused" in selectedPool) return failed(catalogRefused(selectedPool));
            construction = selectedPool.constructions[0];
          }
          if (construction === undefined || construction.slots.length === 0)
            return unavailable(`the changed slot ${changed} is not enumerable`);
          const edited = construction;
          const valueQuestions = book.within(about.id("edit-value"), () =>
            askSlots(book, edited, edited.slots, spans, "", childListPositions),
          );
          await ensureSlots(
            [edited],
            "classifier-edit-value",
            { ...state, instance: instance.root.name, changed_slot: changed },
            () => questionIds(valueQuestions),
          );
          await ensureChildren([edited], "classifier-edit-value", state, () => valueQuestions);
          const interpreted: Interpreted = {
            fills: { ...edited.fixed },
            interpretations: [],
            problems: [],
          };
          interpretSlots(book, reader, valueQuestions, interpreted);
          // As in a construction, an optional slot the request gives nothing for keeps the template's default.
          const problem = interpreted.problems.find(
            (candidate) =>
              candidate.kind !== "missing" || candidate.required || candidate.options.length > 0,
          );
          if (problem !== undefined) {
            if (
              problem.kind === "uncovered" ||
              problem.question === null ||
              problem.options.length === 0
            )
              return unavailable(
                `the changed slot ${changed} cannot be answered from this request`,
              );
            const { question, options: offered, kind } = problem;
            // A parameter whose value is still open is already an update of the assembly, whatever the value.
            return {
              ...partOf,
              ...(param === undefined ? {} : { updates: group!.id }),
              ask: () =>
                pendingEdit(
                  question,
                  about.named(changed),
                  offered.map((option) => option.key),
                  kind === "tie" ? "tie" : "missing-slot",
                ),
            };
          }
          let value = interpreted.fills[param?.slot ?? list?.slot ?? slot!.view.id];
          if (list !== undefined) {
            if (value?.kind !== "child-list" || value.items.length === 0)
              return unavailable(`the request names no item to ${changed}`);
            value = {
              kind: "child-list",
              items: [
                ...existing,
                ...withChildKeysV1(value.items as readonly SourceTargetTemplateChildV1[], fills),
              ],
            } as ClassifierFill;
          }
          if (value === undefined || (param !== undefined && value.kind !== "literal"))
            return unavailable(`the changed slot ${changed} has no selected value`);
          const planned = {
            name: instance.root.name,
            changed,
            lines: interpreted.interpretations,
            params: params.map((row) => row.slot),
            ...(instance.assembly === undefined ? {} : { assembly: instance.assembly.id }),
          };
          // A parameter changes the assembly by its own id; a slot changes this template instance.
          if (param !== undefined) {
            return {
              ...planned,
              submission: {
                operation: "catalog-assembly-update",
                assemblyMutation: {
                  id: group!.id,
                  params: {
                    [param.slot]: (value as Extract<typeof value, { kind: "literal" }>).value,
                  },
                },
              },
            };
          }
          const at = list ?? slot!;
          const changedFills = withInstanceSlotValueV1(
            fills,
            at.path,
            value as SourceTargetTemplateFillValueV1,
          );
          const rootSlot = at.path[0] as string;
          return {
            ...planned,
            slot: at.address,
            fill: { path: at.path, value: value as SourceTargetTemplateFillValueV1 },
            submission: {
              operation: "catalog-instance-update",
              instanceMutation: {
                id: chosen,
                fills: { [rootSlot]: changedFills[rootSlot]! },
                ...(plan.editOverride?.[chosen] === undefined ? {} : { override: true as const }),
                ...(plan.editRepair === undefined
                  ? {}
                  : { repair: { kind: "replace" as const, discardEdits: true as const } }),
              },
            },
          };
        };
        /**
         * A diverged instance's update merges with its hand edits. The refusals of hand edits it cannot keep, whose
         * repairs are replace (discarding the edits) or detach: a conflict (KST_TEMPLATE_INSTANCE_DIVERGED) and a
         * member deleted by hand (KST_TEMPLATE_INSTANCE_MEMBER_MISSING).
         */
        const handEditRefusal = (
          result: SourceTargetResultV1,
        ): SourceTargetResultV1["diagnostics"][number] | undefined =>
          result.status !== "refused"
            ? undefined
            : result.diagnostics.find(
                (row) =>
                  row.code === "KST_TEMPLATE_INSTANCE_DIVERGED" ||
                  row.code === "KST_TEMPLATE_INSTANCE_MEMBER_MISSING",
              );
        /** What the hand edits do to the update (`handEditRefusal`), naming the slots whose code both change (`params.conflicts`). */
        const divergedPhrase = (diverged: SourceTargetResultV1["diagnostics"][number]): string => {
          if (diverged.code === "KST_TEMPLATE_INSTANCE_MEMBER_MISSING")
            return "hand edits that removed one of its declarations";
          const conflicts = diverged.repair?.params?.conflicts;
          const rows = Array.isArray(conflicts) ? conflicts : [];
          const slots = [
            ...new Set(
              rows.flatMap((row) =>
                isRecord(row) && isText(row.slot) ? [row.slot as string] : [],
              ),
            ),
          ];
          if (rows.length === 0) return "hand edits this update cannot keep";
          return `hand edits that change the same code as this update${
            slots.length === 0 ? "" : ` (slot${slots.length === 1 ? "" : "s"} ${slots.join(", ")})`
          }`;
        };
        /**
         * The update of instance `id` refused its hand edits (`handEditRefusal`, `diverged`): the user picks
         * the repair. Replace replays the request with `repair: {kind: "replace", discardEdits: true}`; detach
         * keeps the code as ordinary source and does not make the change.
         */
        const instanceRepairQuestion = (
          id: string,
          result: SourceTargetResultV1,
          diverged: SourceTargetResultV1["diagnostics"][number],
        ): ClassifierTurnOutcome => {
          recordQuestions();
          trace.result = resultSummary(result);
          // A run nobody can answer ends with the refusal, which names both repairs, on either route: a
          // draft-only handoff turn runs neither.
          if (noUser) return refuse(diverged as unknown as ClassifierDiagnostic);
          const phrase = divergedPhrase(diverged);
          // The form's own Cancel cancels.
          return finish(
            "The instance has hand edits this update cannot keep; choose a repair",
            { kind: "pending" },
            pickQuestion(
              `This instance has ${phrase}. Replace it with the template's code, discarding every hand edit, and make this update? Or detach it, keeping its source as ordinary code, without this update?`,
              [
                { key: "replace", label: "Replace and discard edits" },
                { key: "detach", label: "Detach and keep source" },
              ],
              {
                format: PENDING_FORMAT,
                kind: "instance-repair",
                request: message,
                id,
                fingerprint: { ...basisPrint(observed), catalog: catalogDigest() },
                decisions: encodeDecisions(book, answers, rule) as JsonValue,
                ...editAnswers(),
              },
            ),
          );
        };
        /**
         * A slot a parameter other parts also read feeds (KST_ASSEMBLY_SHARED_PARAM_SLOT, `shared`): the user says whether the
         * change is the whole assembly's (the same request as that parameter's edit) or this part's
         * alone (`override`). The answer is kept under the instance's candidate key (`key`).
         */
        const sharedSlotQuestion = (
          key: string,
          planned: InstancePlan,
          result: SourceTargetResultV1,
          shared: SourceTargetResultV1["diagnostics"][number],
        ): ClassifierTurnOutcome => {
          recordQuestions();
          trace.result = resultSummary(result);
          // A run nobody can answer ends with the refusal, on either route: nobody can say whose change it is.
          if (noUser) return refuse(shared as unknown as ClassifierDiagnostic);
          const at = shared.repair?.params ?? {};
          // The parameters an assembly update can change, the ones it cannot (they name its collection), and the other parts that read them.
          const open = texts(at.params) ? at.params : [],
            fixed = texts(at.unchangeable) ? at.unchangeable : [],
            readers = texts(at.parts) ? at.parts : [];
          const names = [...open, ...fixed];
          // The whole-assembly choice is offered when one parameter feeds the slot and the classifier can ask its value.
          const offered =
            open.length === 1 && fixed.length === 0 ? planned.params.indexOf(open[0]!) : -1;
          const parameters =
            names.length === 1
              ? `parameter ${names[0]}`
              : names.length === 0
                ? "parameters"
                : `parameters ${names.join(", ")}`;
          const others =
            readers.length === 1
              ? `part ${readers[0]}`
              : readers.length === 0
                ? "the other parts"
                : `parts ${readers.join(", ")}`;
          const filled = `Slot ${planned.slot} of ${planned.name} is filled from the assembly's ${parameters}, which ${others} also ${readers.length === 1 ? "reads" : "read"}.`;
          // Only this part: say why the assembly cannot take the change, and that the other parts keep the parameter's value.
          const absent =
            fixed.length > 0
              ? `${fixed.join(", ")} ${fixed.length === 1 ? "names" : "name"} the assembly's collection, which an assembly update keeps, so the whole assembly cannot take this change. `
              : names.length > 1
                ? "The change takes more than one parameter, so it is not offered for the whole assembly here. "
                : names.length === 1
                  ? `A value for parameter ${names[0]} cannot be chosen in this question, so it is not offered for the whole assembly here. `
                  : "";
          return finish(
            `The slot is shared across the assembly; ${offered < 0 ? "confirm changing it in this part only" : "choose where to change it"}`,
            { kind: "pending" },
            pickQuestion(
              `${filled} ${
                offered >= 0
                  ? "Change it for the whole assembly, or in this part only?"
                  : `${absent}Changing it in this part only leaves ${others} with the ${names.length > 1 ? "parameters' values" : "parameter's value"}. Change it in this part only?`
              }`,
              [
                ...(offered < 0 ? [] : [{ key: "assembly", label: "The whole assembly" }]),
                { key: "part", label: "Only this part" },
              ],
              {
                format: PENDING_FORMAT,
                kind: "shared-slot",
                request: message,
                target: key,
                fingerprint: { ...basisPrint(observed), catalog: catalogDigest() },
                decisions: encodeDecisions(book, answers, rule) as JsonValue,
                ...(offered < 0 ? {} : { assemblyParam: `p${offered}` }),
                ...(plan.editRepair === undefined ? {} : { editRepair: plan.editRepair }),
                ...editAnswers(),
              },
            ),
          );
        };

        /**
         * What the classifier read of a request to add fields to one collection: the rows and the
         * named places its forms open with, the names its new fields may not take, the plain change
         * (`said`: what the trace, a handoff and a question to the user carry) and the one line the
         * classifier's review reads.
         */
        interface CollectionPlan {
          readonly read: HostCollectionV1;
          readonly fields: readonly string[];
          readonly taken: readonly string[];
          /** The places asked about: their keys (`p<n>`, by position in the read's places) and what a question says of each. */
          readonly offered: readonly { readonly key: string; readonly description: string }[];
          readonly prefill: CollectionAddPrefillV1;
          readonly said: string;
          readonly line: string;
        }
        /**
         * One collection target: the checks no answer changes, then its prefill request. The
         * prefill asks the user nothing: every tie leaves its part to the forms.
         */
        const planCollection = async (
          collection: HostCollectionV1,
          about: EditQuestionTarget,
        ): Promise<CollectionPlan> => {
          const named = `collection ${collection.name}`;
          // The forms are mandatory, so a run nobody can answer adds no field, and the classifier
          // is asked nothing more for it.
          if (noUser)
            return unsupported(
              `adding fields to ${named} takes a user's answers in its forms, and this run has no user`,
            );
          // An owner that cannot be written: no field is asked for a collection no save can change.
          if (collection.fields === "unreadable")
            return unsupported(`the fields of ${named} cannot be read`);
          const { owner } = collection;
          if (
            owner.kind === "none" &&
            owner.reason === "needs-repair" &&
            owner.repair !== undefined
          ) {
            return beyondClassifier(
              classifierUncovered(
                "unsupported-target",
                null,
                `${named} cannot take new fields until assembly ${owner.assembly} is repaired: ` +
                  `${owner.repair.cause}; nothing was saved`,
                owner.repair,
              ),
            );
          }
          if (owner.kind === "none")
            return unsupported(
              owner.reason === "template-instance"
                ? `${named} is declared inside template instance ${owner.instance}, where the classifier cannot add fields to it`
                : `${named} cannot take new fields until ${owner.assembly !== undefined ? `assembly ${owner.assembly}` : owner.instance !== undefined ? `template instance ${owner.instance}` : "its owner"} is repaired`,
            );
          // A link `owner` also stores `ownerId`, which no new field may be named.
          const taken = [
            ...new Set(
              collection.fields.flatMap((field) => [
                field.name,
                templateStoredKeyV1(field.name, field.descriptor) ?? field.name,
              ]),
            ),
          ];
          // The places that can be offered: a stored list, and a record list on its default
          // columns. Keys follow the read's order.
          const offered = collection.places.flatMap((place, index) =>
            place.class === "stored" || place.class === "default-list"
              ? [{ key: `p${index}`, description: collectionPlaceDescription(place) }]
              : [],
          );
          const asked = book.within(about.id("fields"), () =>
            askCollectionAddV1(
              book,
              "edit",
              collection.name,
              collectionPhrasesV1(spans.spans, message),
              [collection.name, ...taken],
              links,
              offered,
              collectionDefaultValuesV1(spans),
            ),
          );
          const ids = [
            ...asked.phrases.flatMap((phrase) => [
              phrase.member,
              phrase.kind,
              phrase.required,
              phrase.default,
            ]),
            ...asked.places.map((place) => place.id),
          ];
          recall(ids);
          const unasked = ids.filter((id) => !answers.has(id));
          if (unasked.length > 0)
            await askAll(
              unasked,
              {
                ...programState,
                collection: {
                  name: collection.name,
                  fields: collection.fields.map((field) => field.name),
                },
              },
              "classifier-edit-fields",
            );
          for (const id of ids) used.add(id);
          const read = interpretCollectionAddV1(
            asked,
            decisionsOf(answers),
            links,
            options.client.configuration.maxChoiceOptions,
            message,
          );
          if ("unanswered" in read)
            return failed(
              classifierControllerFault(
                "invalid-answer",
                `the classifier gave no answer for ${about.named(book.entries.get(read.unanswered)!.label)}`,
              ),
            );
          // No field found: the target has no change.
          if (read.prefill.rows.length === 0)
            return beyondClassifier(
              classifierUncovered(
                "no-construction",
                null,
                `the request names no new field to add to ${named}; nothing was saved`,
              ),
            );
          const said = `${collection.name}: adds the fields ${read.prefill.rows.map((row) => row.name).join(", ")}`;
          return {
            read: collection,
            fields: collection.fields.map((field) => field.name),
            taken,
            offered,
            prefill: read.prefill,
            said,
            line:
              `${said}. ` +
              "The user sets each field's kind, values, whether it is required and its default, and the places that show the fields, in forms that follow.",
          };
        };

        /**
         * The set path. `keys` are its candidate keys in the
         * candidates' order: two or three targets, or one collection, whose save can be several
         * entries. Each target is asked its own questions
         * and checked on its own; a target classifier cannot change ends the request there, and nothing is
         * saved. The settled changes are reviewed once together and saved as one change set.
         */
        const editSet = async (keys: readonly string[]): Promise<ClassifierTurnOutcome> => {
          const chosen = keys.map((key) => candidateOf.get(key)!);
          const selected = (rows: typeof chosen): string[] =>
            rows.map((candidate) =>
              elementOf.has(candidate.key) || collectionOf.has(candidate.key)
                ? traceText(candidate.label, TRACE_LABEL_MAX_CHARS)
                : candidate.key,
            );
          trace.selected = selected(chosen);
          trace.interpretations = chosen.map((candidate) => traceText(`change ${candidate.label}`));
          type Target = {
            readonly candidate: (typeof chosen)[number];
            readonly about: EditQuestionTarget;
          };
          type Adding = Target & { readonly collection: CollectionPlan };
          type Change =
            | (Target & ({ readonly element: ElementPlan } | { readonly instance: InstancePlan }))
            | Adding;
          const changes: Change[] = [];
          let question: Asking | undefined;
          /**
           * The template instances whose change is one of their own slots, or a slot question still
           * open, with the assembly each is a part of; and the collections whose write is their own
           * template instance's.
           */
          const parts: {
            readonly candidate: (typeof chosen)[number];
            readonly assembly?: string;
          }[] = [];
          /**
           * The assemblies the targets update, one id per target: a settled parameter, one whose
           * value is still an open question, or the owner of a collection that gains fields.
           */
          const updated: string[] = [];
          const adding = chosen.flatMap((candidate) => {
            const collection = collectionOf.get(candidate.key);
            return collection === undefined ? [] : [collection];
          });
          /** Pages the request names only as a place to show a chosen collection's new fields: no targets. */
          const shown = new Set<string>();
          /** The targets whose answers include a structural change, settled or still asked, with its verb. */
          const structural: {
            readonly candidate: (typeof chosen)[number];
            readonly verb: string;
          }[] = [];
          for (const candidate of chosen) {
            const about = editQuestionTarget(book, candidate);
            const collection = collectionOf.get(candidate.key);
            if (collection !== undefined) {
              changes.push({
                candidate,
                about,
                collection: await planCollection(collection, about),
              });
              // The collision check counts the collection's owner, so the host's KST_BATCH_CONFLICT does not arrive after the user's forms.
              const { owner } = collection;
              if (owner.kind === "assembly") updated.push(owner.assembly);
              else if (owner.kind === "instance") {
                const assembly = instances.find((row) => row.id === owner.instance)?.assembly?.id;
                parts.push({ candidate, ...(assembly === undefined ? {} : { assembly }) });
              }
              continue;
            }
            const element = elementOf.get(candidate.key);
            if (element === undefined) {
              const planned = await planInstance(
                candidate.key,
                about,
                adding.filter((row) => showsFields(candidate.key, row)),
              );
              if ("shows" in planned) {
                shown.add(candidate.key);
                continue;
              }
              if ("ask" in planned) question ??= planned;
              else changes.push({ candidate, about, instance: planned });
              const updates =
                "ask" in planned
                  ? planned.updates
                  : "assemblyMutation" in planned.submission
                    ? planned.submission.assemblyMutation.id
                    : undefined;
              if (updates !== undefined) updated.push(updates);
              else
                parts.push({
                  candidate,
                  ...(planned.assembly === undefined ? {} : { assembly: planned.assembly }),
                });
              continue;
            }
            // One request per target: its capabilities and their arguments.
            const round = askCapabilities(about);
            const ids = round.flatMap((row) => [row.member, ...row.asked.ids]);
            recall(ids);
            const unasked = ids.filter((id) => !answers.has(id));
            if (unasked.length > 0) await askAll(unasked, editState, "classifier-edit-round");
            const ready = preflight(round, about, element, undefined, true);
            // The set's element edits are checked together once every target is planned.
            const planned = await planElement(element, ready, about, false);
            if ("ask" in planned) question ??= planned;
            else changes.push({ candidate, about, element: planned });
            const verb =
              "planners" in ready
                ? ready.planners?.find((row) => row.capability.structural !== undefined)?.capability
                    .structural?.does
                : undefined;
            if (verb !== undefined) structural.push({ candidate, verb });
          }
          // Collisions the controller can see: two targets whose change is one assembly's, and
          // an assembly beside one of its parts. A target whose question is still open counts on
          // either side, since no answer to it undoes the collision. A page's slot question that
          // offers "nothing of its own" is the exception: that answer makes the page no target, so the
          // page counts as no part until the replay runs this check with the answer. The host's
          // planner finds the rest.
          const twice = updated.find((id, index) => updated.indexOf(id) !== index);
          if (twice !== undefined)
            return beyondClassifier(
              classifierUncovered(
                "several-targets",
                null,
                `two of the things the request changes are changed through assembly ${twice}, which one request updates once; nothing was saved`,
              ),
            );
          const part = parts.find(
            (row) => row.assembly !== undefined && updated.includes(row.assembly),
          );
          if (part !== undefined) {
            // A collection in `parts` is written through its own template instance, which is the part.
            const written = collectionOf.get(part.candidate.key);
            return beyondClassifier(
              classifierUncovered(
                "several-targets",
                null,
                `the request changes assembly ${part.assembly} and also ${
                  written === undefined
                    ? `its part ${part.candidate.label}`
                    : `adds fields to collection ${written.name}, whose template instance is a part of it`
                }, which one request cannot do; nothing was saved`,
              ),
            );
          }
          // A collection whose write is its own template instance's, beside a change of that instance.
          for (const row of changes) {
            if (!("collection" in row)) continue;
            const { name, owner } = row.collection.read;
            const beside =
              owner.kind !== "instance"
                ? undefined
                : parts.find((other) => other.candidate.key === owner.instance);
            if (beside !== undefined)
              return beyondClassifier(
                classifierUncovered(
                  "several-targets",
                  null,
                  `the request adds fields to collection ${name} and also changes its template instance ${beside.candidate.label}, which one request cannot do; nothing was saved`,
                ),
              );
          }
          // A target inside one the request removes or moves: its change would be made to
          // what is gone or elsewhere. A container's `within` names neither the container itself
          // nor a page that only shows fields.
          for (const { candidate: outer, verb } of structural) {
            const inner = chosen.find(
              (other) => !shown.has(other.key) && other.within.includes(outer.key),
            );
            if (inner !== undefined)
              return beyondClassifier(
                classifierUncovered(
                  "several-targets",
                  null,
                  `${inner.label} is inside ${outer.label}, which the request ${verb}, so the two changes cannot be made together; nothing was saved`,
                ),
              );
          }
          // A move into or beside a target the request removes or moves: it would go with that
          // target, or into a place that is gone.
          for (const row of changes) {
            const [operation] = "element" in row ? row.element.operations : [];
            if (operation?.kind !== "jsx.move") continue;
            for (const { candidate: outer, verb } of structural) {
              const taken = changes.find(
                (other): other is Extract<Change, { readonly element: ElementPlan }> =>
                  other.candidate === outer && "element" in other,
              )?.element.facts.element;
              if (outer === row.candidate || taken === undefined) continue;
              const within = (anchor: Required<NfNodeHandleV1>): boolean =>
                anchor.path === taken.path &&
                taken.occurrence.every((step, index) => anchor.occurrence[index] === step);
              const same = (anchor: Required<NfNodeHandleV1>): boolean =>
                within(anchor) && anchor.occurrence.length === taken.occurrence.length;
              const sibling =
                operation.placement.kind === "before" || operation.placement.kind === "after"
                  ? operation.placement.sibling
                  : undefined;
              // A sibling is a child of the parent: inside the target only as the target itself.
              const place = same(operation.parent)
                ? "into"
                : within(operation.parent)
                  ? "to a place inside"
                  : sibling !== undefined && same(sibling)
                    ? "beside"
                    : undefined;
              if (place !== undefined)
                return beyondClassifier(
                  classifierUncovered(
                    "several-targets",
                    null,
                    `${row.candidate.label} would move ${place} ${outer.label}, which the request ${verb}, so the two changes cannot be made together; nothing was saved`,
                  ),
                );
            }
          }
          trace.selected = selected(chosen.filter((candidate) => !shown.has(candidate.key)));
          // Every target is checked: the first open question is the user's, one at a time.
          if (question !== undefined) return question.ask();
          // Check mode over the element edits as the save submits them, each with the scope its
          // check runs with: what one edit does to another (two removals that join a text) is
          // foreseen here, and a refusal is said of the targets whose entries it names.
          const edited = changes.filter(
            (row): row is Extract<Change, { readonly element: ElementPlan }> =>
              "element" in row && row.element.operations.length > 0,
          );
          let unread: string | undefined;
          if (edited.length > 0) {
            const nfEdits = edited.map((row): SourceTargetNfEditV1 => {
              const scope = checkScope(row.candidate.key, row.element);
              return {
                operations: row.element.operations,
                ...(scope === undefined ? {} : { scope }),
              };
            });
            const checked = await catalog.checkEdit!(
              nfEdits.length === 1
                ? { nfEdit: nfEdits[0]! }
                : { batch: nfEdits.map((nfEdit) => ({ kind: "nf-edit", nfEdit })) },
            );
            if (checked.kind === "refused") {
              const collision = checked.diagnostics.find(
                (row) => row.code === "KST_BATCH_CONFLICT",
              );
              if (collision !== undefined) {
                const labels = edited
                  .filter((_, index) => checked.entries?.includes(index))
                  .map((row) => row.candidate.label);
                return beyondClassifier(
                  classifierUncovered(
                    "several-targets",
                    null,
                    `${
                      labels.length < 2
                        ? "two of the things the request changes cannot be changed as one change"
                        : `the changes of ${labels.join(" and ")} cannot be made as one change`
                    }${collisionReason(collision.repair.params?.reason)}; nothing was saved`,
                  ),
                );
              }
              const owners =
                nfEdits.length === 1
                  ? edited
                  : edited.filter((_, index) => checked.entries?.includes(index));
              const named = (owners.length === 0 ? edited : owners).map((row) => row.element.named);
              return checkRefused(
                checked.diagnostics,
                named.length === 1
                  ? `the element ${named[0]!}`
                  : `the elements ${named.join(" and ")}`,
                (owners.length === 0 ? edited : owners).flatMap((row) => row.element.operations),
              );
            }
            unread = unreadNote(checked.unreferenced);
            // A move the check finds in place changes nothing; a move to another module says what the
            // batch did with the declarations it reads, from its own entry of this check.
            for (const [index, row] of edited.entries()) {
              const [operation] = row.element.operations;
              if (operation?.kind !== "jsx.move") continue;
              const entry = checked.entries?.[index];
              const changed = entry?.changed ?? checked.changed;
              const carried =
                (nfEdits.length === 1
                  ? checked.operations?.[0]?.declarations
                  : entry?.declarations) ?? [];
              changes[changes.indexOf(row)] = {
                ...row,
                element: moveChecked(row.element, changed, carried),
              };
            }
          }
          // What the review reads. A collection target is one line of what the classifier read: its
          // kinds, values, required, defaults and places are the user's to confirm in the forms.
          // The review answers for a collection's whole line, so one its state would cut is not asked.
          if (
            changes.some(
              (row) => "collection" in row && row.collection.line.length > TRACE_TEXT_MAX_CHARS,
            )
          )
            return beyondClassifier(
              classifierUncovered(
                "unaskable",
                null,
                "a collection's change is too long for the review to read whole; nothing was saved",
              ),
            );
          /** Every change's lines; a collection's are `collection(row)`. */
          const linesOf = (collection: (row: Adding) => readonly string[]): string[] =>
            [
              ...changes.flatMap((row) =>
                "collection" in row
                  ? collection(row)
                  : [
                      `change ${row.candidate.label}`,
                      ...("element" in row
                        ? [
                            ...row.element.lines.map((line) => `  ${line}`),
                            ...row.element.notes.map((line) => `  note: ${line}`),
                          ]
                        : row.instance.lines.map((line) => `  ${line}`)),
                    ],
              ),
              ...(unread === undefined ? [] : [`note: ${unread}`]),
            ].map((line) => traceText(line));
          // The trace, a handoff and a question to the user carry a collection's plain change. The
          // sentence about the forms that follow is for the classifier's review alone.
          /** A collection's lines once its forms are answered: the fields and places as the user confirmed them. */
          const confirmedLines = new Map<Adding, readonly string[]>();
          const traceLines = (): void => {
            trace.interpretations = linesOf(
              (row) => confirmedLines.get(row) ?? [row.collection.said],
            );
          };
          traceLines();
          // The one review of the combined result, in both directions. It goes before the
          // change-all questions and the collections' forms, so the user is never asked about a
          // change the review then refuses.
          /** One thing's change as the summary and the review's question to the user say it. */
          const said = (row: Change): string =>
            "collection" in row
              ? row.collection.said
              : "element" in row
                ? `${row.candidate.label}: ${row.element.lines.join(", ")}`
                : `${"assemblyMutation" in row.instance.submission ? `assembly ${row.instance.submission.assemblyMutation.id}` : row.candidate.label}: ${row.instance.lines.join(", ")}`;
          // Targets the user picked are not asked about as unasked changes: "the card title" names one
          // where the user may pick two, and each target's own round keeps another's change off it.
          const reviewed = await editReview(
            "set of changes",
            plan.editPicked === true ? undefined : changes.map(said),
            linesOf((row) => [row.collection.line]),
          );
          if (reviewed !== undefined) return reviewed;
          const unscoped = changes.find(
            (row) =>
              "element" in row &&
              row.element.operations.length > 0 &&
              row.element.facts.renderScope.scope !== "once" &&
              plan.editScope?.[row.candidate.key] === undefined,
          );
          if (unscoped !== undefined && "element" in unscoped)
            return scopeQuestion(unscoped.candidate.key, unscoped.element);

          // The forms: per collection target the
          // rows form and then the places step, one collection at a time. They follow the review, and
          // what the user answers is not reviewed again. A kept answer is checked again on every replay.
          /**
           * A collection's forms as answered: its new fields, what each place does with them, the
           * keys of the places switched on, and the value colors a new enum field joins.
           */
          interface Confirmed {
            readonly row: Adding;
            readonly fields: readonly CollectionNewFieldV1[];
            readonly places: readonly CollectionPlaceRow[];
            readonly on: readonly string[];
            readonly derived: Extract<
              HostCollectionFieldPlacesV1,
              { readonly kind: "places" }
            >["derived"];
          }
          const fieldsState = (
            row: Adding,
            step: { readonly [key: string]: JsonValue },
          ): JsonValue => ({
            format: PENDING_FORMAT,
            kind: "collection-fields",
            request: message,
            fingerprint: { ...basisPrint(observed), catalog: catalogDigest() },
            decisions: encodeDecisions(book, answers, rule) as JsonValue,
            target: row.candidate.key,
            collection: row.collection.read.name,
            ...step,
            ...editAnswers(),
          });
          const collectionForms = async (
            row: Adding,
          ): Promise<ClassifierTurnOutcome | Confirmed> => {
            const { read: collection, taken, prefill } = row.collection;
            const named = `collection ${collection.name}`;
            const answer = plan.editFields?.[row.candidate.key];
            if (answer === undefined) {
              recordQuestions();
              // The existing fields are text only; the list closes the question, so a long one is cut there.
              const question = traceText(
                `Which fields should be added to ${named}?${row.collection.fields.length === 0 ? "" : ` It already has: ${row.collection.fields.join(", ")}`}`,
              );
              return finish(
                `Asked: the fields to add to ${named}`,
                { kind: "pending" },
                inputQuestion(
                  question,
                  { ...collectionRowsFormV1(prefill.rows, links), step: "rows" },
                  fieldsState(row, { step: "rows", existing: [...links], taken: [...taken] }),
                ),
              );
            }
            // The candidate key names a collection by its position: a kept answer for another name is not this collection's.
            if (answer.collection !== collection.name)
              return failed(
                classifierStale(
                  "schema",
                  `the form was asked for collection ${answer.collection}, which is no longer the collection under its key`,
                ),
              );
            const checked = answerCollectionRowsV1(links, taken, answer.rows);
            if ("issues" in checked)
              return failed(
                classifierStale(
                  "unreadable",
                  `the kept fields of ${named} do not pass their form's check (expected ${checked.issues[0]!.expected})`,
                ),
              );
            const { fields } = checked;
            const names = fields.map((field) => field.name).join(", ");
            const fieldLines = [
              `${collection.name}: adds the fields ${names}`,
              ...fields.map(
                (field) =>
                  `  field ${field.name}: ${collectionKindLabelV1(field.kind)}` +
                  `${field.kind === "enum" ? ` (${(field.values ?? []).join(", ")})` : ""}${field.required === true ? ", required" : ""}` +
                  `${field.default === undefined ? "" : `, default ${JSON.stringify(field.default)}`}`,
              ),
            ];
            confirmedLines.set(row, fieldLines);
            traceLines();
            if (catalog.collectionFieldPlaces === undefined)
              return failed(
                classifierControllerFault(
                  "catalog-unavailable",
                  `the places of ${named} cannot be read`,
                ),
              );
            const verdicts = await catalog.collectionFieldPlaces(
              collection,
              collectionFieldAddListV1(fields),
            );
            // The form's check passed these fields, so a read that refuses them is not the user's to
            // mend: nothing is saved, and no form is asked over fields the write would refuse.
            if (verdicts.kind === "refused")
              return failed(
                classifierControllerFault(
                  "unexpected-result",
                  `the places of ${named} could not be read for the checked fields (${verdicts.reason}${"field" in verdicts ? `: ${verdicts.field}` : ""}); nothing was saved`,
                ),
              );
            // One row per place, in the collection's order: a prefilled place and a switch name a place by that position.
            const same =
              verdicts.places.length === collection.places.length &&
              verdicts.places.every(({ place }, index) => {
                const known = collection.places[index]!;
                return place.class === "hand-written"
                  ? known.class === "hand-written" && known.module === place.module
                  : known.class !== "hand-written" &&
                      known.instance === place.instance &&
                      known.address === place.address;
              });
            if (!same)
              return failed(
                classifierControllerFault(
                  "unexpected-result",
                  `the places of ${named} were read in another order than the collection lists them; nothing was saved`,
                ),
              );
            const plain = verdicts.places.map(({ place }) => collectionPlaceLabel(place));
            const places: CollectionPlaceRow[] = verdicts.places.map((verdict, index) => ({
              ...verdict,
              key: `p${index}`,
              // Two places that read the same also say where they are.
              label:
                verdict.place.class === "hand-written" ||
                plain.indexOf(plain[index]!) === plain.lastIndexOf(plain[index]!)
                  ? plain[index]!
                  : `${plain[index]!} (${verdict.place.module}, slot ${verdict.place.address})`,
            }));
            // The collection's write would refuse on such a place, one step after the user's answers: the classifier stops here.
            const refusing = places.find((place) => place.verdict === "refuses");
            if (refusing !== undefined)
              return unsupported(
                `adding ${names} to ${named} would refuse on ${refusing.label}: ` +
                  "the steps of its create form are set by hand, and the new inputs would be in none of them",
              );
            const takes = places.filter(
              (place): place is Extract<CollectionPlaceRow, { readonly verdict: "takes" }> =>
                place.verdict === "takes",
            );
            if (answer.places === undefined) {
              // A borrowing assembly's derived list gains them in the same save, by its part's update.
              const follows = places
                .filter((place) => place.verdict === "follows" || place.verdict === "derives")
                .map((place) => place.label);
              const cannot = places.flatMap((place) =>
                place.verdict === "cannot"
                  ? [`${place.label}: ${collectionPlaceCannot(place, fields.length)}`]
                  : [],
              );
              const text = [
                `Adding ${fields.length === 1 ? "the field" : "the fields"} ${names} to ${named}.`,
                ...(follows.length === 0
                  ? []
                  : [
                      `These places follow the collection and gain ${fields.length === 1 ? "it" : "them"} with nothing more to save: ${follows.join("; ")}.`,
                    ]),
                ...(cannot.length === 0
                  ? []
                  : [`These places do not take every new field: ${cannot.join("; ")}.`]),
              ].join(" ");
              const tooLong = (): never =>
                beyondClassifier(
                  classifierUncovered(
                    "unaskable",
                    null,
                    `the places of ${named} are too long to show in one question; nothing was saved`,
                  ),
                );
              recordQuestions();
              if (takes.length === 0) {
                const summary = places.length === 0 ? `${text} No place lists its fields.` : text;
                if (summary.length > CONFIRM_SUMMARY_MAX_CHARS) return tooLong();
                // The form's own Cancel cancels, and so does Reject: nothing else is to choose.
                return finish(
                  `Asked to confirm the fields to add to ${named}`,
                  { kind: "pending" },
                  confirmQuestion(
                    `Add these fields to ${named}?`,
                    summary,
                    fieldsState(row, { step: "places", offered: [] }),
                    { approve: "Add the fields", reject: "Cancel" },
                  ),
                );
              }
              // A list that fits no form leaves the classifier.
              if (takes.length > PENDING_MAX_OPTIONS)
                return beyondClassifier(
                  classifierUncovered(
                    "unaskable",
                    null,
                    `${takes.length} places that can show the new fields of ${named} are too many to list in one question; nothing was saved`,
                  ),
                );
              if (new Set(takes.map((place) => place.label)).size !== takes.length)
                return beyondClassifier(
                  classifierUncovered(
                    "unaskable",
                    null,
                    `two places that can show the new fields of ${named} read the same and cannot be told apart; nothing was saved`,
                  ),
                );
              const question = `${text} Switch on the places that should also show ${fields.length === 1 ? "it" : "them"}.`;
              if (
                question.length > TRACE_TEXT_MAX_CHARS ||
                takes.some((place) => place.label.length > 1024)
              )
                return tooLong();
              // A stored list starts on and a list on its default columns off; a place the request
              // names starts on.
              const on = takes
                .filter(
                  (place) => place.place.class === "stored" || prefill.named.includes(place.key),
                )
                .map((place) => place.key);
              return finish(
                `Asked: the places that show the new fields of ${named}`,
                { kind: "pending" },
                inputQuestion(
                  question,
                  placesForm(
                    takes.map((place) => ({ key: place.key, label: place.label })),
                    on,
                  ),
                  fieldsState(row, { step: "places", offered: takes.map((place) => place.key) }),
                ),
              );
            }
            const on = answer.places;
            if (!on.every((key) => takes.some((place) => place.key === key)))
              return failed(
                classifierStale(
                  "unreadable",
                  `the kept places of ${named} are not places that can take its new fields`,
                ),
              );
            confirmedLines.set(row, [
              ...fieldLines,
              ...takes.map(
                (place) =>
                  `  ${on.includes(place.key) ? "shown in" : "not added to"} ${place.label}`,
              ),
            ]);
            traceLines();
            return { row, fields, places, on, derived: verdicts.derived };
          };
          const confirmed: Confirmed[] = [];
          for (const row of changes) {
            if (!("collection" in row)) continue;
            const step = await collectionForms(row);
            if ("next" in step) return step;
            confirmed.push(step);
          }

          // The save: one change set, built for the whole set now that the
          // last form is answered. The host takes one entry per template instance and one per
          // assembly (KST_BATCH_CONFLICT), so what several targets put into one of either is merged: an entry
          // belongs to every target in its `owners`.
          const collide = (what: string): never =>
            beyondClassifier(
              classifierUncovered(
                "several-targets",
                null,
                `${what}, which one request cannot do; nothing was saved`,
              ),
            );
          type Fill = SourceTargetTemplateFillValueV1;
          type Draft =
            /**
             * An assembly's update: its parameters, part fills by part and override address
             * (`<node>/<slot>`), and the parts it plans again (`replan`).
             */
            | {
                readonly kind: "assembly";
                readonly id: string;
                readonly owners: Change[];
                readonly rank: 0 | 2;
                readonly changes: Omit<AssemblyMutation, "id">;
                readonly at: Map<string, Map<string, Fill>>;
                readonly replan: Set<string>;
              }
            /** An instance's update: `fills` by slot address; `write` holds a collection's own write, `target` is the instance's own change. */
            | {
                readonly kind: "instance";
                readonly id: string;
                readonly owners: Change[];
                write: boolean;
                target?: InstanceMutation;
                readonly fills: Map<
                  string,
                  { readonly value: Fill; readonly path?: readonly (string | number)[] }
                >;
              }
            | {
                readonly kind: "edit";
                readonly owners: Change[];
                readonly rank: 0 | 3;
                readonly entry: SetEntry;
              };
          const drafts: Draft[] = [];
          const assemblyDraft = (
            id: string,
            row: Change,
            rank: 0 | 2,
            changes: Omit<AssemblyMutation, "id">,
          ): Extract<Draft, { readonly kind: "assembly" }> => {
            if (drafts.some((draft) => draft.kind === "assembly" && draft.id === id))
              return collide(
                `two of the things the request changes are changed through assembly ${id}`,
              );
            const draft = {
              kind: "assembly" as const,
              id,
              owners: [row],
              rank,
              changes,
              at: new Map<string, Map<string, Fill>>(),
              replan: new Set<string>(),
            };
            drafts.push(draft);
            return draft;
          };
          const instanceDraft = (
            id: string,
            row: Change,
          ): Extract<Draft, { readonly kind: "instance" }> => {
            let draft = drafts.find(
              (known): known is Extract<Draft, { readonly kind: "instance" }> =>
                known.kind === "instance" && known.id === id,
            );
            if (draft === undefined)
              drafts.push(
                (draft = { kind: "instance", id, owners: [], write: false, fills: new Map() }),
              );
            if (!draft.owners.includes(row)) draft.owners.push(row);
            return draft;
          };
          /** One value per address: two for one address is a collision. */
          const fillAt = <Value>(
            fills: Map<string, Value>,
            address: string,
            value: Value,
            where: string,
          ): void => {
            if (fills.has(address)) collide(`two of the request's changes give ${where} a value`);
            fills.set(address, value);
          };
          /**
           * The entry that holds each target's own write, and each collection's chosen places with
           * the entry that holds each; `replanned`, the part instance an assembly's update plans
           * again in place of the part's own update.
           */
          const written = new Map<Change, Draft>();
          type Placed = {
            readonly label: string;
            readonly draft: Draft;
            readonly replanned?: string;
          };
          const placed = new Map<Change, Placed[]>();
          // Each collection's write, by its owner.
          for (const { row, fields } of confirmed) {
            const { read: collection } = row.collection;
            const { owner } = collection;
            const fault = (detail: string): never =>
              failed(
                classifierControllerFault("unexpected-result", `${detail}; nothing was saved`),
              );
            if (owner.kind === "assembly") {
              // The fields parameter: the recorded list, then the new entries. A recorded entry the
              // declaration no longer holds (a source edit removed it) is left out, as an assembly
              // update leaves it out; given again it would read as a request to put it back.
              if (!Array.isArray(owner.recorded))
                return fault(
                  `parameter ${owner.param} of assembly ${owner.assembly} does not record a list of fields`,
                );
              const declared = owner.recorded.filter((entry) => {
                const name =
                  entry !== null && typeof entry === "object" && !Array.isArray(entry)
                    ? (entry as { readonly name?: unknown }).name
                    : undefined;
                return typeof name !== "string" || row.collection.fields.includes(name);
              });
              written.set(
                row,
                assemblyDraft(owner.assembly, row, 0, {
                  params: {
                    [owner.param]: [
                      ...declared,
                      ...collectionFieldAddListV1(fields),
                    ] as TemplateLiteralJsonV1,
                  },
                }),
              );
            } else if (owner.kind === "instance") {
              // The fields slot: an object keyed by field name. The record sorts its keys, so the declared order is written.
              const { recorded } = owner;
              if (
                Object.keys(recorded).length !== row.collection.fields.length ||
                !row.collection.fields.every((name) => Object.hasOwn(recorded, name))
              ) {
                return fault(
                  `slot ${owner.slot} of template instance ${owner.instance} does not record the fields collection ${collection.name} declares`,
                );
              }
              const value = Object.fromEntries([
                ...row.collection.fields.map((name) => [name, recorded[name]!] as const),
                ...collectionFieldAddListV1(fields).map(
                  ({ name, ...field }) => [name, field] as const,
                ),
              ]);
              const draft = instanceDraft(owner.instance, row);
              draft.write = true;
              fillAt(
                draft.fills,
                owner.slot,
                { value: { kind: "literal", value } as Fill },
                `slot ${owner.slot} of template instance ${owner.instance}`,
              );
              written.set(row, draft);
            } else if (owner.kind === "source") {
              const draft: Draft = {
                kind: "edit",
                owners: [row],
                rank: 0,
                entry: {
                  kind: "nf-edit",
                  nfEdit: {
                    operations: [
                      {
                        kind: "collection.field.add",
                        module: { kind: "module", path: collection.declaration.path },
                        collection: collection.name,
                        fields: collectionFieldAddListV1(fields),
                      },
                    ],
                  } as unknown as SourceTargetNfEditV1,
                },
              };
              drafts.push(draft);
              written.set(row, draft);
            } else return fault(`collection ${collection.name} has no owner a save can write`);
          }
          /** Each borrowing assembly whose parts a derived list or value colors are cleared in: those parts' instances, with their part keys and cleared addresses. */
          const derivedParts = new Map<
            string,
            Map<string, { readonly part: string; readonly addresses: Set<string> }>
          >();
          /**
           * Clears slot `address` in `instance`'s update, which computes it again from the new
           * schema, and returns that update. On a borrowing assembly's part it also records the slot
           * in `derivedParts`, so an update of that assembly replans the part instead.
           */
          const cleared = (
            row: Change,
            at: {
              readonly instance: string;
              readonly address: string;
              readonly assembly?: { readonly id: string; readonly part: string };
            },
          ): Extract<Draft, { readonly kind: "instance" }> => {
            const update = instanceDraft(at.instance, row);
            fillAt(
              update.fills,
              at.address,
              { value: null as unknown as Fill },
              `slot ${at.address} of template instance ${at.instance}`,
            );
            if (at.assembly !== undefined) {
              const { id: assembly, part } = at.assembly;
              let parts = derivedParts.get(assembly);
              if (parts === undefined) derivedParts.set(assembly, (parts = new Map()));
              let held = parts.get(at.instance);
              if (held === undefined)
                parts.set(at.instance, (held = { part, addresses: new Set() }));
              held.addresses.add(at.address);
            }
            return update;
          };
          // Each chosen place, with the value the per-place read gave it. A place switched off is sent as nothing.
          for (const { row, places, on, fields, derived } of confirmed) {
            const { owner, name } = row.collection.read;
            const chosen: Placed[] = [];
            for (const place of places) {
              // A borrowing assembly's derived list that gains a new field: its part's update clears
              // it, so the fill derives it from the new schema, as any later plan of the part would.
              if (
                place.place.class === "derived" &&
                (place.verdict === "derives" ||
                  (place.verdict === "cannot" &&
                    place.reason === "kind" &&
                    place.fields.length < fields.length))
              ) {
                chosen.push({ label: place.label, draft: cleared(row, place.place) });
                continue;
              }
              if (
                place.verdict !== "takes" ||
                !on.includes(place.key) ||
                place.place.class === "hand-written"
              )
                continue;
              const at = place.place;
              const value = { kind: "literal", value: place.value } as unknown as Fill;
              let draft: Draft;
              if (at.assembly !== undefined) {
                // On a part of the owning assembly: an address fill inside that assembly's own entry.
                const owning =
                  owner.kind !== "assembly" || owner.assembly !== at.assembly.id
                    ? undefined
                    : drafts.find(
                        (known): known is Extract<Draft, { readonly kind: "assembly" }> =>
                          known.kind === "assembly" && known.id === at.assembly!.id,
                      );
                if (owning === undefined)
                  return failed(
                    classifierControllerFault(
                      "unexpected-result",
                      `${place.label} is on a part of assembly ${at.assembly.id}, which does not own collection ${name}; nothing was saved`,
                    ),
                  );
                let fills = owning.at.get(at.assembly.part);
                if (fills === undefined) owning.at.set(at.assembly.part, (fills = new Map()));
                fillAt(
                  fills,
                  `${at.node}/${at.slot}`,
                  value,
                  `slot ${at.address} of part ${at.assembly.part} of assembly ${at.assembly.id}`,
                );
                draft = owning;
              } else {
                // Elsewhere: its instance's update, which a change of that instance by another target joins below.
                const update = instanceDraft(at.instance, row);
                fillAt(
                  update.fills,
                  at.address,
                  { value },
                  `slot ${at.address} of template instance ${at.instance}`,
                );
                draft = update;
              }
              chosen.push({ label: place.label, draft });
            }
            placed.set(row, chosen);
            // A new enum field joins the value colors, and a number field with decimals the
            // decimals, of each instance and borrowing part the read lists (`field-colors`,
            // `field-decimals`), as the agent's field add clears them; a blocked one is left.
            for (const at of derived) if (at.blocked !== true) cleared(row, at);
          }
          // The other targets: catalog updates in the candidates' order, then element edits. An element that already has every asked value is no entry.
          for (const row of changes) {
            if (!("instance" in row)) continue;
            const { submission } = row.instance;
            if ("assemblyMutation" in submission) {
              const { id, ...own } = submission.assemblyMutation;
              written.set(row, assemblyDraft(id, row, 2, own));
              continue;
            }
            const draft = instanceDraft(submission.instanceMutation.id, row);
            draft.target = submission.instanceMutation;
            // Merged with a place only: an entry that holds nothing else is the update as planned.
            if (draft.fills.size > 0) {
              if (row.instance.slot === undefined || row.instance.fill === undefined)
                return failed(
                  classifierControllerFault(
                    "unexpected-result",
                    `the change of ${row.candidate.label} names no slot; nothing was saved`,
                  ),
                );
              fillAt(
                draft.fills,
                row.instance.slot,
                row.instance.fill,
                `slot ${row.instance.slot} of template instance ${draft.id}`,
              );
            }
            written.set(row, draft);
          }
          for (const row of changes) {
            if (!("element" in row) || row.element.operations.length === 0) continue;
            const scope = plan.editScope?.[row.candidate.key];
            const draft: Draft = {
              kind: "edit",
              owners: [row],
              rank: 3,
              entry: {
                kind: "nf-edit",
                nfEdit: {
                  operations: row.element.operations,
                  ...(scope === undefined ? {} : { scope }),
                },
              },
            };
            drafts.push(draft);
            written.set(row, draft);
          }
          // A part's update restates fills read from the basis, so it would undo its assembly's update.
          // An assembly update after every collection's write plans the part again instead
          // (`replan`), on the candidate that holds the new fields, so the part derives its lists
          // from the new schema; the part's update is dropped when it only clears those lists or
          // value colors.
          for (const draft of [...drafts]) {
            if (draft.kind !== "assembly") continue;
            for (const [instance, { part, addresses }] of derivedParts.get(draft.id) ?? []) {
              const update = drafts.find(
                (known): known is Extract<Draft, { readonly kind: "instance" }> =>
                  known.kind === "instance" && known.id === instance,
              )!;
              if (
                draft.rank !== 2 ||
                update.write ||
                update.target !== undefined ||
                [...update.fills.keys()].some((address) => !addresses.has(address))
              )
                return collide(
                  `the request changes assembly ${draft.id} and also updates its part ${instance} to show the new fields`,
                );
              draft.replan.add(part);
              for (const row of update.owners)
                if (!draft.owners.includes(row)) draft.owners.push(row);
              drafts.splice(drafts.indexOf(update), 1);
              for (const chosen of placed.values())
                for (const [index, place] of chosen.entries())
                  if (place.draft === update)
                    chosen[index] = { label: place.label, draft, replanned: instance };
            }
          }
          // The fixed order of kinds: each collection's write, the places' instance updates, the
          // other targets' catalog updates, then element edits. A later entry is planned on the
          // candidate that already holds the new fields. An instance's entry stands where its
          // first role puts it: a collection's write, else the instance's own change, else a place.
          const rankOf = (draft: Draft): number =>
            draft.kind !== "instance"
              ? draft.rank
              : draft.write
                ? 0
                : draft.target !== undefined
                  ? 2
                  : 1;
          const ordered = drafts
            .map((draft, index) => ({ draft, index }))
            .sort(
              (left, right) => rankOf(left.draft) - rankOf(right.draft) || left.index - right.index,
            );
          const items: { readonly draft: Draft; readonly entry: SetEntry }[] = [];
          for (const { draft } of ordered) {
            if (draft.kind === "edit") {
              items.push({ draft, entry: draft.entry });
              continue;
            }
            if (draft.kind === "assembly") {
              const partFills = Object.fromEntries(
                [...draft.at].map(([part, fills]) => [part, { at: Object.fromEntries(fills) }]),
              );
              items.push({
                draft,
                entry: {
                  kind: "assembly.update",
                  id: draft.id,
                  changes: {
                    ...draft.changes,
                    ...(draft.at.size === 0 ? {} : { partFills }),
                    ...(draft.replan.size === 0 ? {} : { replan: [...draft.replan] }),
                  },
                },
              });
              continue;
            }
            const { id: _id, fills: planned, ...more } = draft.target ?? { id: draft.id };
            if (draft.fills.size === 0) {
              items.push({
                draft,
                entry: {
                  kind: "instance.update",
                  id: draft.id,
                  changes: { ...(planned === undefined ? {} : { fills: planned }), ...more },
                },
              });
              continue;
            }
            // Every write goes into one copy of the instance's recorded fills, each at its address, so
            // two places under one root slot are one fill. The entry carries the root slots written.
            const read = await host.instances(target, {
              attachmentKey: input.sessionId,
              query: { kind: "read", id: draft.id },
            });
            if (!sameJson(read.basis, observed.basis))
              return failed(
                classifierStale("head", "the saved head changed during the instance read"),
              );
            if (read.result.kind === "refused")
              return failed(read.result.diagnostics[0] as ClassifierDiagnostic);
            if (read.result.kind !== "read")
              return failed(
                classifierControllerFault(
                  "unexpected-result",
                  "instance read answered another query",
                ),
              );
            const written = instanceSlotWritesV1(
              read.result.instance.record.fills,
              [...draft.fills].map(([address, fill]) => ({ address, ...fill })),
            );
            if ("missing" in written)
              return failed(
                classifierControllerFault(
                  "unexpected-result",
                  `template instance ${draft.id} records no slot at ${written.missing}; nothing was saved`,
                ),
              );
            // An update only places ask for leaves an instance whose hand edits it cannot keep as
            // it is, as the agent's field add leaves it; its entry's `blocked` says so.
            const skip =
              !draft.write && draft.target === undefined ? { conflicts: "skip" as const } : {};
            items.push({
              draft,
              entry: {
                kind: "instance.update",
                id: draft.id,
                changes: { fills: written.fills, ...more, ...skip },
              },
            });
          }
          if (items.length === 0) {
            recordQuestions();
            return finish(SET_UNCHANGED, { kind: "done" });
          }
          const labelsOf = (draft: Draft): string[] =>
            draft.owners.map((row) => row.candidate.label);
          const notes = [
            ...changes.flatMap((row) =>
              "element" in row
                ? row.element.notes.map((note) => `${row.candidate.label}: ${note}`)
                : [],
            ),
            ...(unread === undefined ? [] : [unread]),
          ];
          /** Each assembly entry's conflict resolutions so far. */
          const resolved = new Map<Draft, Readonly<Record<string, "keep" | "take">>>();
          // The same set is submitted until it saves or refuses: the host returns the conflicts of one
          // assembly entry per submission, and each resubmission carries every resolution so far.
          for (;;) {
            const entries = items.map(({ draft, entry }) => {
              const own = resolved.get(draft);
              return own === undefined || entry.kind !== "assembly.update"
                ? entry
                : { ...entry, changes: { ...entry.changes, resolutions: own } };
            });
            // One entry left is the single operation it would be on its own.
            const submission = submissionOf(entries);
            signal.throwIfAborted();
            const result = await (submission.operation === "application-write"
              ? mutateSet(
                  host,
                  target,
                  input.sessionId,
                  submission.entries,
                  undefined,
                  observed.basis,
                )
              : submission.operation === "nf-edit"
                ? mutateElement(
                    host,
                    target,
                    input.sessionId,
                    submission.nfEdit,
                    undefined,
                    observed.basis,
                  )
                : "instanceMutation" in submission
                  ? mutateInstance(
                      host,
                      target,
                      input.sessionId,
                      submission.instanceMutation,
                      undefined,
                      observed.basis,
                    )
                  : mutateAssembly(
                      host,
                      target,
                      input.sessionId,
                      submission.assemblyMutation,
                      undefined,
                      observed.basis,
                    ));
            if (result.status === "refused") {
              // Two entries that change one object (KST_BATCH_CONFLICT): the changes collide, and the whole
              // request leaves the classifier.
              const collision = result.diagnostics.find((row) => row.code === "KST_BATCH_CONFLICT");
              if (collision !== undefined) {
                trace.result = resultSummary(result);
                const at = collision.repair?.params?.entries;
                // A merged entry is named by every target that put something in it.
                const labels = [
                  ...new Set(
                    (Array.isArray(at) ? at : []).flatMap((index) =>
                      typeof index === "number" && items[index] !== undefined
                        ? labelsOf(items[index].draft)
                        : [],
                    ),
                  ),
                ];
                const what =
                  labels.length === 0
                    ? "two of the things the request changes cannot be saved as one change"
                    : labels.length === 1
                      ? `the change of ${labels[0]!} cannot be saved with the request's other changes`
                      : `the changes of ${labels.join(" and ")} cannot be saved as one change`;
                return beyondClassifier(
                  classifierUncovered(
                    "several-targets",
                    null,
                    `${what}${collisionReason(collision.repair?.params?.reason)}; nothing was saved`,
                  ),
                );
              }
              // A refusal keeps its meaning for the targets whose entry it names, by the index as
              // submitted: a target's question, its conflicts, or a change that is not the classifier's.
              const refused =
                entries.length === 1
                  ? items[0]
                  : items[
                      result.application?.entries.find((row) => row.outcome === "refused")?.index ??
                        -1
                    ];
              const owners = refused?.draft.owners ?? [];
              const element = owners.find(
                (row): row is Extract<Change, { readonly element: ElementPlan }> =>
                  "element" in row,
              );
              const instance = owners.find(
                (row): row is Extract<Change, { readonly instance: InstancePlan }> =>
                  "instance" in row,
              );
              const conflicts =
                refused?.entry.kind === "assembly.update" &&
                result.diagnostics.length > 0 &&
                result.diagnostics.every(
                  (diagnostic) => diagnostic.code === "KST_ASSEMBLY_OVERRIDE_CONFLICT",
                );
              if (element !== undefined) {
                const asked = elementRefused(result, element.candidate.key, element.element);
                if (asked !== undefined) return asked;
              } else if (
                instance !== undefined &&
                "instanceMutation" in instance.instance.submission
              ) {
                const shared = result.diagnostics.find(
                  (diagnostic) => diagnostic.code === "KST_ASSEMBLY_SHARED_PARAM_SLOT",
                );
                if (shared !== undefined)
                  return sharedSlotQuestion(
                    instance.candidate.key,
                    instance.instance,
                    result,
                    shared,
                  );
                // The update refused hand edits it cannot keep: their repair is not a change set's, so the request leaves.
                const diverged = handEditRefusal(result);
                if (diverged !== undefined) {
                  trace.result = resultSummary(result);
                  const key = instance.candidate.key;
                  return beyondClassifier(
                    classifierUncovered(
                      "several-targets",
                      null,
                      `template instance ${instanceLabels[key] ?? key} (${key}) has ${divergedPhrase(diverged)}, so it needs a repair, ` +
                        "which a request that changes several things cannot carry; nothing was saved",
                    ),
                  );
                }
              } else if (conflicts) {
                const own = resolved.get(refused!.draft) ?? {};
                let more: Record<string, "keep" | "take">;
                if (instance !== undefined) {
                  // The conflicts of this assembly's update, each asked under its target's key and its own address.
                  more = await resolveConflicts(
                    result.diagnostics,
                    instance.instance.changed,
                    (_index, address) => `${instance.about.id("edit-conflict")}-${address}`,
                    instance.about.named,
                  );
                } else {
                  // A collection's write never takes: every conflict keeps the earlier edit, and
                  // the classifier is not asked. Adding a field needs no take, and a take would discard an edit the
                  // request does not mention; a conflict that offers no keep leaves the classifier.
                  more = {};
                  for (const row of result.diagnostics) {
                    const at =
                      (row.repair as { readonly params?: Readonly<Record<string, unknown>> })
                        .params ?? {};
                    if (!isText(at.part) || !isText(at.address) || !Array.isArray(at.options))
                      return failed(
                        classifierControllerFault(
                          "unexpected-result",
                          "a KST_ASSEMBLY_OVERRIDE_CONFLICT conflict names no address",
                        ),
                      );
                    if (!at.options.includes("keep")) {
                      trace.result = resultSummary(result);
                      return unsupported(
                        `adding fields to ${labelsOf(refused!.draft)
                          .map((label) => label.replace(/^fields of /u, ""))
                          .join(
                            " and ",
                          )} conflicts with an earlier edit of part ${at.part} at ${at.address}, which cannot be kept`,
                      );
                    }
                    more[`${at.part}:${at.address}`] = "keep";
                    trace.interpretations.push(traceText(`${at.part}:${at.address}: keep`));
                  }
                }
                if (Object.keys(more).every((address) => Object.hasOwn(own, address))) {
                  return failed(
                    classifierControllerFault(
                      "unexpected-result",
                      `the host repeated a resolved conflict of ${labelsOf(refused!.draft).join(" and ")}`,
                    ),
                  );
                }
                resolved.set(refused!.draft, { ...own, ...more });
                continue;
              }
            }
            recordQuestions();
            // What the summary says of each thing, from the save result: an entry the host found as
            // asked is said so (an element with no change to submit says it in its own line), and a
            // collection says its added fields and each chosen place's outcome.
            const same = (draft: Draft | undefined): boolean =>
              draft !== undefined &&
              submission.operation === "application-write" &&
              (result.application?.entries ?? []).some(
                (row) => row.outcome === "unchanged" && items[row.index]?.draft === draft,
              );
            /**
             * What the update that holds a place did with hand edits it could not keep (`blocked`),
             * or with a part an assembly's update planned again (`replanned`).
             */
            const outcomeOf = (place: Placed): string | undefined => {
              const entry = (result.application?.entries ?? []).find(
                (row) => items[row.index]?.draft === place.draft,
              );
              if (entry?.blocked !== undefined) return "blocked by hand edits";
              if (place.replanned === undefined) return undefined;
              const row = entry?.replanned?.find((part) => part.instance === place.replanned);
              return row?.outcome === "removed"
                ? "removed with its part"
                : row?.outcome === "blocked"
                  ? "blocked by hand edits"
                  : undefined;
            };
            const done = changes.map((row) => {
              if (!("collection" in row))
                return `${"element" in row ? `${row.candidate.label}: ${row.element.done}` : said(row)}${same(written.get(row)) ? " (already so)" : ""}`;
              const { fields } = confirmed.find((settled) => settled.row === row)!;
              const names = fields.map((field) => field.name).join(", ");
              const shown = (placed.get(row) ?? []).map(
                (place) =>
                  `${place.label}: ${outcomeOf(place) ?? (same(place.draft) ? "already so" : "changed")}`,
              );
              return `${row.collection.read.name}: ${same(written.get(row)) ? "already has" : "added"} the fields ${names}${shown.length === 0 ? "" : ` (${shown.join(", ")})`}`;
            });
            return settle(result, submission, {
              saved: `Changed ${done.join("; ")}`,
              catalog: catalogDigest(),
              interpretations: trace.interpretations,
              ...(notes.length === 0 ? {} : { note: notes.join(" ") }),
            });
          }
        };
        // A value written in the code changes on its own: the change set of several things carries
        // none, as a target or as a part of the request the targets' changes leave out.
        if (several && targets!.some((key) => valueOf.has(key)))
          return beyondClassifier(
            classifierUncovered(
              "several-targets",
              null,
              `the classifier changes ${valueOf.get(targets!.find((key) => valueOf.has(key))!)!.name} only on its own, not beside other changes; nothing was saved`,
            ),
          );
        /** `valueLeft` on a path whose round may not have asked whether the request changes a value: recalled, or asked once. */
        const valueAskedLeft = async (): Promise<ClassifierTurnOutcome | undefined> => {
          if (valueMember === undefined) return undefined;
          recall([valueMember]);
          if (!answers.has(valueMember))
            await askAll([valueMember], editState, "classifier-edit-round");
          return valueLeft();
        };
        if (targets !== undefined && (several || collectionOf.has(targets[0]!))) {
          const left = await valueAskedLeft();
          if (left !== undefined) return left;
        }
        // Two or three targets, or one collection the candidate answers or the user's form chose.
        if (targets !== undefined && (several || collectionOf.has(targets[0]!)))
          return editSet(targets);

        // The edit round: the target, every capability's membership and arguments, and the round's own leftover check.
        const budget = (
          id: string,
          question: ClassifierChoiceQuestion,
        ): CandidateChoiceBudgetV1 => ({
          limits: options.client.configuration,
          state: modelState(withoutOverview(editState), input),
          id,
          question: { ...question, instructions: book.instructionsFor(id, question.instructions) },
        });
        const packElements = (
          id: string,
          candidates: readonly SourceCandidateV1[],
          question: ClassifierChoiceQuestion,
        ) =>
          orderAndPackCandidates({
            description: message,
            candidates,
            budget: budget(id, question),
            key: (candidate) => elementKeys.get(candidate)!,
            distinctions,
            ...(evidence === undefined ? {} : { shown: shownOf }),
          });
        const criteriaOf = (packed: {
          readonly options: readonly { readonly key: string; readonly criterion: string }[];
        }): Record<string, string> =>
          Object.fromEntries(packed.options.map((option) => [option.key, option.criterion]));
        // A target chosen among the candidates is named in its questions, as each of several is: the
        // request may name other things, whose changes are not this target's.
        const one =
          forced === undefined
            ? EDIT_ONE_TARGET
            : editQuestionTarget(book, candidateOf.get(forced)!);
        const capabilities = askCapabilities(one);
        // The new value of a value target, asked beside the capabilities while the target is open.
        const valueAsked = values.length === 0 ? undefined : askDeclarationValue(book, spans, one);
        const editLeftoverId = editLeftoverQuestion(book, spans);
        // A chosen template instance takes the slot path, which reads none of these: they are not asked.
        // A chosen element reads no value, and a chosen value no capability.
        const roundIds =
          forced !== undefined && !elementOf.has(forced) && !valueOf.has(forced)
            ? []
            : [
                ...(forced !== undefined && valueOf.has(forced)
                  ? []
                  : capabilities.flatMap((row) => [row.member, ...row.asked.ids])),
                ...(forced !== undefined && elementOf.has(forced) ? [] : (valueAsked?.ids ?? [])),
                ...(valueMember === undefined ? [] : [valueMember]),
                editLeftoverId,
              ];
        /** Elements the project-wide target question could not hold. */
        let unlisted = 0;
        /**
         * The target question `id` over `keys` (every candidate when undefined), with page evidence in its
         * options. A later tier leaves out what the user declined in an earlier tier's tied form.
         */
        const targetQuestionOf = (
          id: string,
          keys: ReadonlySet<string> | undefined,
        ): { readonly question: ClassifierChoiceQuestion; readonly rest: number } => {
          const offers = (key: string): boolean =>
            (keys === undefined || keys.has(key)) && plan.editDeclined?.includes(key) !== true;
          // One option per collection, before the template instances, so a tie's form can hold one.
          const fixed = {
            ...Object.fromEntries(
              [...collectionOf]
                .filter(([key]) => offers(key))
                .map(([key, collection]) => [
                  key,
                  `Add fields to ${collectionDescription(collection)}`,
                ]),
            ),
            ...Object.fromEntries(
              instances
                .filter((row) => offers(row.id))
                .map((row) => {
                  const listing = contains(row.id);
                  return [
                    row.id,
                    `${instanceLabels[row.id]}${otherSettings(row.id)}${listing === "" ? "" : `, a template instance containing ${listing}`}${candidateShownTextV1(shownOfKey(row.id))}`,
                  ];
                }),
            ),
            // Values are never shortlisted: each the tier holds is an option.
            ...Object.fromEntries(
              values
                .filter((value) => offers(value.key))
                .map((value) => [
                  value.key,
                  `${value.description[0]!.toUpperCase()}${value.description.slice(1)}`,
                ]),
            ),
            // A picked element no edit can target: choosing it ends the request with why.
            ...Object.fromEntries(
              [...blocked]
                .filter(([key]) => keys?.has(key) === true && offers(key))
                .map(([key, { candidate, why }]) => [
                  key,
                  `JSX element ${candidate.label} in ${candidate.module.path}${candidate.component === undefined ? "" : ` inside component ${candidate.component.name}`}` +
                    `${candidateShownTextV1(evidence?.shown.get(key))}, which the classifier cannot change (${why}):\n${candidate.excerpt}`,
                ]),
            ),
          };
          const instructions =
            values.length === 0 ? EDIT_TARGET_INSTRUCTIONS : EDIT_TARGET_VALUE_INSTRUCTIONS;
          const offered = packElements(
            id,
            elements.filter((candidate) => offers(elementKeys.get(candidate)!)),
            { type: "choice", instructions, criteria: { ...fixed, [EDIT_NONE]: EDIT_TARGET_NONE } },
          );
          return {
            question: {
              type: "choice",
              instructions,
              criteria: { ...fixed, ...criteriaOf(offered), [EDIT_NONE]: EDIT_TARGET_NONE },
            },
            rest: offered.rest.length,
          };
        };
        /** Every target question decodes any candidate key: a recorded answer is read whatever the tier now offers. */
        const targetLabels = {
          ...collectionLabels,
          ...instanceLabels,
          ...elementLabels(elements),
          ...Object.fromEntries(values.map((value) => [value.key, value.label])),
          ...Object.fromEntries(
            [...blocked].map(([key, { candidate }]) => [
              key,
              `${candidate.label} in ${candidate.module.path}`,
            ]),
          ),
          [EDIT_NONE]: "none of these",
        };
        // The page tiers, asked before the project-wide question: the
        // links of the user's picks (a uniquely resolved pick offers only its own chain, never a
        // look-alike), then the source of the components mounted on the page, ranked by what the page
        // showed. A page whose capture may miss mounted source only ranks the project-wide question.
        type Tier = { readonly id: string; readonly keys?: ReadonlySet<string> };
        /**
         * A page tier's keys with its values: one written in a component that owns an element
         * of the tier, and a module-level one an element of the tier reads. Other values are on the
         * project-wide question alone.
         */
        /** Where an element is written: its module and NF path. */
        const elementSites = (element: SourceCandidateV1): HostDeclarationFactsV1["reads"] => {
          const row = rowOf.get(siteKey(element));
          return row === undefined
            ? []
            : [{ path: row.coverage.path, at: row.row.occurrencePath.map((step) => step.index) }];
        };
        /** Whether a declaration's read is written inside one of `sites`. */
        const readInside = (
          sites: HostDeclarationFactsV1["reads"],
          { path, at }: HostDeclarationFactsV1["reads"][number],
        ): boolean =>
          sites.some(
            (site) =>
              site.path === path &&
              site.at.length <= at.length &&
              site.at.every((index, step) => at[step] === index),
          );
        const withValues = (keys: ReadonlySet<string>): ReadonlySet<string> => {
          const tierElements = [...keys].flatMap((key) => {
            const element = elementOf.get(key);
            return element === undefined ? [] : [element];
          });
          const owners = new Set(
            tierElements.flatMap(({ component }) =>
              component === undefined ? [] : [componentKey(component.path, component.name)],
            ),
          );
          const sites = tierElements.flatMap(elementSites);
          const reads = (read: HostDeclarationFactsV1["reads"][number]) => readInside(sites, read);
          return new Set([
            ...keys,
            ...values.flatMap(({ key, facts: { scope, reads: read } }) =>
              (
                scope.kind === "component"
                  ? owners.has(componentKey(scope.component.path, scope.component.name))
                  : read.some(reads)
              )
                ? [key]
                : [],
            ),
          ]);
        };
        /**
         * The candidates of a page the request names (tier 2): on the application graph, the route's
         * closure with its layout chain; without the graph, or for a page whose route has no node in
         * it (a page row whose children are all unreadable is a layout there), the source its route
         * renders, by static traversal. Undefined when the traversal is incomplete (on the graph: a
         * visited node whose reason can hide an edge it follows) or reaches no element or instance:
         * the next tier follows directly. `trace.scope.page` says which way, and why it widened.
         */
        const namedPageKeys = async (
          named: RoutePageV1,
        ): Promise<ReadonlySet<string> | undefined> => {
          const graph = target.kind === "project" ? await targetingGraph() : undefined;
          let route: ApplicationNodeIdV1 | undefined;
          if (graph !== undefined && "index" in graph) {
            try {
              route = formatApplicationNodeIdV1({ form: "route", fullPath: named.fullPath });
            } catch {
              /* No route node can have it. */
            }
            if (route !== undefined && graph.index.row(route) === undefined) route = undefined;
          }
          const shown = {
            via:
              graph === undefined || "fallback" in graph
                ? ("source" as const)
                : route === undefined
                  ? ("no-route-node" as const)
                  : ("graph" as const),
          };
          const widen = (reason: string, node?: string): undefined => {
            trace.scope = {
              ...(trace.scope ?? scopeTrace()),
              page: {
                ...shown,
                widened: {
                  reason,
                  ...(node === undefined ? {} : { node: traceText(node, TRACE_LABEL_MAX_CHARS) }),
                },
              },
            };
            return undefined;
          };
          let keys: readonly string[];
          if (graph !== undefined && "index" in graph && route !== undefined) {
            const closure = applicationRouteClosureV1(graph.index, route);
            const widening = applicationScopeWideningV1(
              graph.index,
              closure.visited,
              new Set([route]),
            );
            if (widening !== undefined) return widen(widening.reason, widening.node);
            keys = closureCandidates(graph.index, closure.nodes);
          } else {
            const source = routePageSourceV1(semantic!, named);
            if (!source.complete) return widen("incomplete");
            keys = source.candidates.flatMap((candidate) => {
              const own = candidate.kind === "jsx-site" ? jsxOf.get(siteKey(candidate)) : undefined;
              const key =
                own === undefined ? undefined : (elementKeys.get(own) ?? instanceOf.get(own));
              return key === undefined ? [] : [key];
            });
          }
          if (keys.length === 0) return widen("no-candidate");
          trace.scope = { ...(trace.scope ?? scopeTrace()), page: shown };
          return withValues(new Set([...collectionOf.keys(), ...keys]));
        };
        const tiers: Tier[] = [];
        if (forced === undefined && evidence !== undefined) {
          const picked = new Set(evidence.picks.flatMap((pick) => pick.keys));
          if (picked.size > 0)
            tiers.push({ id: EDIT_TARGET_SELECTED_ID, keys: withValues(picked) });
          if (!evidence.partial) {
            const onPage = new Set([
              ...collectionOf.keys(),
              ...[...elementKeys.values(), ...instances.map((row) => row.id)].filter(
                (key) => shownOfKey(key) !== undefined,
              ),
            ]);
            if (onPage.size > collectionOf.size)
              tiers.push({ id: EDIT_TARGET_ON_PAGE_ID, keys: withValues(onPage) });
          }
        }
        // The scoped tier: the closure of the scope nodes
        // answered yes, first when no page tier is, else after a page answer that settles no page.
        const scopedTier: Tier | undefined =
          forced === undefined && scopeKeys !== undefined
            ? { id: EDIT_TARGET_SCOPED_ID, keys: withValues(scopeKeys) }
            : undefined;
        if (scopedTier !== undefined && tiers.length === 0) tiers.push(scopedTier);
        // A replay reads the scope the way its turn did (`targetingGraph`), so a scoped tier it answered is there again.
        tiers.push({ id: EDIT_TARGET_ID });
        // The page question, beside the first target question: the page the user is on, the
        // Router table's pages with their menu labels, and a page not listed.
        const pageQuestion =
          forced !== undefined || semantic === undefined
            ? undefined
            : pageQuestionV1(
                routePageTable(semantic),
                page?.candidates.route,
                options.client.configuration.maxChoiceOptions,
              );
        const firstTier = tiers[0]!;
        const builtTier = (tier: Tier) => {
          const built = targetQuestionOf(tier.id, tier.keys);
          if (tier.keys === undefined) unlisted = built.rest;
          return built;
        };
        if (forced === undefined) {
          const { question: targetQuestion } = builtTier(firstTier);
          book.addAs(firstTier.id, "edit", "what to change", targetQuestion, targetLabels);
          roundIds.unshift(firstTier.id);
          recall([firstTier.id]);
          if (!answers.has(firstTier.id)) distinct(targetQuestion);
          if (pageQuestion !== undefined) {
            book.addAs(EDIT_PAGE_ID, "edit", "page", pageQuestion.question, pageQuestion.labels);
            roundIds.splice(1, 0, EDIT_PAGE_ID);
          }
        }
        recall(roundIds);
        const unaskedRound = roundIds.filter((id) => !answers.has(id));
        if (unaskedRound.length > 0) await askAll(unaskedRound, editState, "classifier-edit-round");
        /**
         * A chosen target's round with the changes it does not claim. Its questions name it, and the
         * single path's round, asked before the user's form, does not. A capability that round answered
         * yes and the target's round did not is unclaimed, a tie included, so the user is never asked a
         * question whose "no" this overrides: "the card title" names no listed title to the classifier,
         * so it asks the text and size of none, though the request asks both. Taken with the single
         * path's arguments, an unclaimed change saves only on the user's approval: a request that names
         * another thing as well ("the title red and the button say Go") puts that thing's change there
         * too.
         */
        const claimed = (round: ReturnType<typeof askCapabilities>, about: EditQuestionTarget) => {
          if (about === EDIT_ONE_TARGET || noUser) return { merged: round, unclaimed: [] };
          // The single path's round is this turn's own when its target question was asked (the
          // element settled on after the user declined a tied form).
          const whole = one === EDIT_ONE_TARGET ? capabilities : askCapabilities(EDIT_ONE_TARGET);
          recall(whole.flatMap((row) => [row.member, ...row.asked.ids]));
          const unclaimed = whole.filter(
            (row, index) =>
              nouled(row.member) === "yes" &&
              nouled(round[index]!.member) !== "yes" &&
              nouled(round[index]!.member) !== undefined,
          );
          return {
            merged: round.map((row, index) =>
              unclaimed.includes(whole[index]!) ? whole[index]! : row,
            ),
            unclaimed,
          };
        };
        /**
         * The element path: one element's change from every included capability (`round`, asked
         * about `about`), checked against the element's facts, reviewed, then submitted as one
         * `nf-edit`; or, with a change the chosen target does not claim, asked of the user to approve.
         * That approval is no gate's: its Approve submits the edit, whose refusal is not read again here.
         */
        const editElement = async (
          candidate: SourceCandidateV1,
          round = capabilities,
          about = one,
        ): Promise<ClassifierTurnOutcome> => {
          const { merged, unclaimed } = claimed(round, about);
          const left = valueLeft();
          if (left !== undefined) return left;
          const planned = await planElement(
            candidate,
            preflight(merged, about, candidate, editLeftoverId),
            about,
          );
          if ("ask" in planned) return planned.ask();
          const { named, facts, operations, lines, notes, done } = planned;
          const key = elementKeys.get(candidate)!;
          const scope = plan.editScope?.[key];
          const note = notes.length === 0 ? undefined : notes.join(" ");
          trace.selected = [traceText(named, TRACE_LABEL_MAX_CHARS)];
          trace.interpretations = [
            `change ${named}`,
            ...lines.map((line) => `  ${line}`),
            ...notes.map((line) => `  note: ${line}`),
          ];
          const reviewed = await editReview("element change");
          if (reviewed !== undefined) return reviewed;
          // The element already has every included change: nothing is submitted, as the host refuses an edit of no operations.
          if (operations.length === 0) {
            recordQuestions();
            return finish(planned.unchanged ?? ELEMENT_UNCHANGED, { kind: "done" });
          }
          if (facts.renderScope.scope !== "once" && scope === undefined)
            return scopeQuestion(key, planned);
          const nfEdit: SourceTargetNfEditV1 = {
            operations,
            ...(scope === undefined ? {} : { scope }),
          };
          if (unclaimed.length > 0) {
            recordQuestions();
            const asked = unclaimed.map((row) => row.capability.label).join(" and ");
            return finish(
              "Asked to approve the change",
              { kind: "pending" },
              confirmQuestion(
                `The classifier read ${asked} in the request, but not as a change of ${named}, which you picked. Change ${named} this way?`,
                lines.join("; "),
                {
                  format: PENDING_FORMAT,
                  kind: "element-approval",
                  fingerprint: basisPrint(observed),
                  nfEdit: nfEdit as unknown as JsonValue,
                  interpretations: [...trace.interpretations],
                  ...(note === undefined ? {} : { note }),
                },
              ),
            );
          }
          signal.throwIfAborted();
          const result = await mutateElement(
            host,
            target,
            input.sessionId,
            nfEdit,
            undefined,
            observed.basis,
          );
          recordQuestions();
          const refused = elementRefused(result, key, planned);
          if (refused !== undefined) return refused;
          return settle(
            result,
            { operation: "nf-edit", nfEdit },
            {
              saved: `Changed ${named}: ${done}`,
              interpretations: trace.interpretations,
              ...(note === undefined ? {} : { note }),
            },
          );
        };

        /**
         * The value path: the round's leftover
         * check and the new value, checked against the declaration's literal kind, then the host's
         * check with the scope the save sends, the review, the change-all question when the
         * change applies in more than one place (asked last, as for an element), and one `nf-edit` of
         * one `expression.replace`. The scope answer is kept under the value's candidate key.
         */
        const editValue = async (
          value: DeclarationCandidateV1,
          about: EditQuestionTarget,
        ): Promise<ClassifierTurnOutcome> => {
          const { key, name: named, facts } = value;
          const leftover = readEdit(editLeftoverId, "edit leftover answer");
          if ("tie" in leftover) return pendingEdit(editLeftoverId, "uncovered part", leftover.tie);
          if (leftover.pick === LEFTOVER_UNLISTED)
            return beyondClassifier(
              classifierUncovered(
                "unlisted-part",
                null,
                "a part of the request is outside the changes classifier can make and outside the offered spans",
              ),
            );
          if (leftover.pick !== LEFTOVER_NOTHING)
            return beyondClassifier(
              classifierUncovered(
                "leftover",
                spans.spans[Number(leftover.pick.slice(1))] ?? null,
                "none of the changes classifier can make does this part; nothing was saved",
              ),
            );
          // A value changes on its own: an element change the request asks as well ends the turn. A
          // value chosen in the user's form reads the single path's round, asked before the form.
          const whole = one === EDIT_ONE_TARGET ? capabilities : askCapabilities(EDIT_ONE_TARGET);
          if (whole !== capabilities) recall(whole.map((row) => row.member));
          for (const row of whole) {
            const decision = nouled(row.member);
            if (decision === "tie")
              return pendingEdit(row.member, row.capability.label, ["yes", "no"]);
            if (decision === "yes")
              return beyondClassifier(
                classifierUncovered(
                  "several-targets",
                  null,
                  `the request also asks for ${row.capability.label}; the classifier changes a value only on its own, not beside other changes; nothing was saved`,
                ),
              );
          }
          const args = valueAsked!.read({
            choice: (id) => {
              const answer = reader.get(id);
              return answer?.type === "choice" ? decide(answer, rule) : undefined;
            },
            noul: (id) => {
              const answer = reader.get(id);
              return answer?.type === "noul" ? decideNoul(answer.noul, rule) : undefined;
            },
          });
          if (args.kind === "tie")
            return pendingEdit(args.question, about.named("the new value"), args.keys);
          if (args.kind === "missing")
            return beyondClassifier(
              classifierUncovered(
                "missing-value",
                null,
                `${about.named(args.detail)}; nothing was saved`,
              ),
            );
          if (args.kind === "unanswered")
            return failed(
              classifierControllerFault(
                "invalid-answer",
                `the classifier gave no ${about.named("new value")}`,
              ),
            );
          const planned = planDeclarationValue(value, args.value);
          if (planned.kind === "unsupported")
            return unsupported(`the value change does not apply to ${named}: ${planned.detail}`);
          const everywhere = declarationChangesEverywhere(facts);
          const operations = planned.operation === undefined ? [] : [planned.operation];
          // A run nobody can answer hands a change of more than one place off before the classifier is asked anything more.
          if (everywhere && noUser && operations.length > 0) {
            return unsupported(
              `the change of ${named} applies in more than one place, and changing every place needs a user's answer`,
            );
          }
          if (operations.length > 0) {
            const checked = await catalog.checkEdit!({
              nfEdit: { operations, ...(everywhere ? { scope: "all" as const } : {}) },
            });
            if (checked.kind === "refused")
              return checkRefused(checked.diagnostics, `the value ${named}`, operations);
          }
          trace.selected = [traceText(value.label, TRACE_LABEL_MAX_CHARS)];
          trace.interpretations = [
            `change ${traceText(value.label, TRACE_LABEL_MAX_CHARS)}`,
            `  ${planned.line}`,
            ...(planned.note === undefined ? [] : [`  note: ${planned.note}`]),
          ];
          const reviewed = await editReview("value change");
          if (reviewed !== undefined) return reviewed;
          if (operations.length === 0) {
            recordQuestions();
            return finish(VALUE_UNCHANGED, { kind: "done" });
          }
          const scope = plan.editScope?.[key];
          const askScope = (): ClassifierTurnOutcome => {
            recordQuestions();
            if (noUser)
              return unsupported(
                `the change of ${named} applies in more than one place, and changing every place needs a user's answer`,
              );
            return finish(
              "Asked whether to change every place the value applies",
              { kind: "pending" },
              pickQuestion(
                declarationScopeText(value, planned.line),
                [
                  { key: "all", label: "Change all" },
                  { key: "leave", label: "Leave it" },
                ],
                {
                  format: PENDING_FORMAT,
                  kind: "element-scope",
                  request: message,
                  target: key,
                  subject: "value",
                  fingerprint: { ...basisPrint(observed), catalog: catalogDigest() },
                  decisions: encodeDecisions(book, answers, rule) as JsonValue,
                  ...editAnswers(),
                },
              ),
            );
          };
          if (everywhere && scope === undefined) return askScope();
          const nfEdit: SourceTargetNfEditV1 = {
            operations,
            ...(scope === undefined ? {} : { scope }),
          };
          signal.throwIfAborted();
          const result = await mutateElement(
            host,
            target,
            input.sessionId,
            nfEdit,
            undefined,
            observed.basis,
          );
          recordQuestions();
          if (result.status === "refused") {
            const why = notClassifiers(result.diagnostics, `the value ${named}`, operations);
            const repeated =
              scope === undefined &&
              result.diagnostics.some((row) => row.code === "KST_EDIT_SCOPE_AMBIGUOUS");
            if (why !== undefined || repeated) trace.result = resultSummary(result);
            if (why !== undefined) return unsupported(why);
            if (repeated) return askScope();
          }
          return settle(
            result,
            { operation: "nf-edit", nfEdit },
            {
              saved: planned.done,
              interpretations: trace.interpretations,
              ...(planned.note === undefined ? {} : { note: planned.note }),
            },
          );
        };

        /**
         * A tied target question is the user's form: one switch per tied candidate in the
         * candidates' order, none switched on; a tie of "none" with elements the request does not
         * single out is `unsureNone`'s form instead. Nothing is checked first: each pick is a chosen
         * target with its own questions, since a tie between two things is likeliest when the
         * request names both, and one that cannot take its change ends the request. "None of
         * these" among the tied keys is no candidate; the form's "something not listed" covers it.
         * The form's state keeps the tied keys as the question's decision, by which its answer
         * knows the target question's form. Undefined when the question's answer ties no
         * candidate.
         */
        const askTie = (
          decision: Decision,
          within?: ReadonlySet<string>,
          tier?: string,
        ): ClassifierTurnOutcome | undefined => {
          if ("pick" in decision) return undefined;
          const tied = [...candidateOf.keys()].filter((key) => decision.tie.includes(key));
          // A tie that leaves one element is settled on it, so its look-alikes (in its tier) are offered beside it.
          const only = tied.length === 1 ? elementOf.get(tied[0]!) : undefined;
          return tied.length === 0
            ? undefined
            : ((only === undefined ? undefined : askLookAlikes(only, within, tier)) ??
                askTargets(tied, [], { ...(tier === undefined ? {} : { tier }) }));
        };

        /**
         * An unsure "none of these" (below `confident`) on the target question, picked or tied with
         * elements only (`tied`): the request may name listed elements the classifier cannot tell apart ("the
         * card title" over fourteen titles, beside an <h2> "Welcome back!"), so the user's form lists
         * the elements of the heaviest tag (the tag each renders as, `rendersAs`), the tied elements' tags, and every other tag the answer
         * weighs within `margin` of the heaviest while the form has room, as a look-alike form does.
         * Elements the request singles out keep their own form: a tie of them is `askTie`'s,
         * and a picked none whose likeliest element is one asks about it alone. Undefined when the
         * answer is sure or weighs no listed element, or when the tags that must be listed exceed one
         * form or two of their elements read the same; the turn then goes on as before. A run nobody
         * can answer is not asked. The form's "something not listed" alone declines it, and the
         * replay's recorded "none" is sure.
         */
        const unsureNone = (
          tied: readonly SourceCandidateV1[],
        ): ClassifierTurnOutcome | undefined => {
          const answer = reader.get(EDIT_TARGET_ID);
          if (
            noUser ||
            answer?.type !== "choice" ||
            (answer.probabilities[EDIT_NONE] ?? 0) >= rule.confident
          )
            return undefined;
          // Elements group by the tag they render as, as look-alikes do.
          const tagOf = rendersAs;
          /** The summed weight of each tag's listed elements, and the likeliest element. */
          const weight = new Map<string, number>();
          let likeliest:
            | { readonly row: SourceCandidateV1; readonly probability: number }
            | undefined;
          for (const [key, probability] of Object.entries(answer.probabilities)) {
            const candidate = elementOf.get(key);
            const tag = candidate === undefined ? undefined : tagOf(candidate);
            if (tag === undefined || probability <= 0) continue;
            weight.set(tag, (weight.get(tag) ?? 0) + probability);
            if (likeliest === undefined || probability > likeliest.probability)
              likeliest = { row: candidate!, probability };
          }
          if (likeliest === undefined) return undefined;
          if (tied.length > 0 ? tied.every((row) => singledOut(row)) : singledOut(likeliest.row))
            return tied.length > 0
              ? undefined
              : askTargets([elementKeys.get(likeliest.row)!], [], { tier: EDIT_TARGET_ID });
          const ranked = [...weight].sort((left, right) => right[1] - left[1]);
          const heaviest = ranked[0]![1];
          const must = new Set([ranked[0]![0], ...tied.flatMap((row) => tagOf(row) ?? [])]);
          const members = (tag: string) =>
            elements.filter(
              (row) =>
                tagOf(row) === tag && plan.editDeclined?.includes(elementKeys.get(row)!) !== true,
            );
          const offered = [...must].flatMap(members);
          // On row 5 the switches the form adds take room (`askTargets`); more options add none.
          const room =
            PENDING_MAX_OPTIONS -
            (rowFiveMissing?.(offered.map((row) => elementKeys.get(row)!)).length ?? 0);
          if (offered.length > room) return undefined;
          for (const [tag, summed] of ranked) {
            if (must.has(tag) || !withinMargin(heaviest - summed, rule)) continue;
            const more = members(tag);
            if (offered.length + more.length <= room) offered.push(...more);
          }
          if (
            offered.length === 0 ||
            new Set(offered.map((row) => candidateOf.get(elementKeys.get(row)!)!.label)).size !==
              offered.length
          )
            return undefined;
          return askTargets(
            byWords(offered, (row) => weight.get(tagOf(row)!) ?? 0),
            [],
            { tier: EDIT_TARGET_ID },
          );
        };
        /**
         * Whether a pick of the target question accounts for candidate `key`'s yes answer: `key` is
         * the pick, holds it, counts with it (a collection and a thing that shows or declares it),
         * or, for a value picked, is an element that reads it, whatever the value's scope.
         */
        const accounts = (pick: string, key: string): boolean => {
          const value = valueOf.get(pick);
          const element = elementOf.get(key);
          const counts = (thing: string, collection: string): boolean => {
            const fields = collectionOf.get(collection);
            return fields !== undefined && (showsFields(thing, fields) || declares(thing, fields));
          };
          return (
            key === pick ||
            candidateOf.get(pick)?.within.includes(key) === true ||
            counts(key, pick) ||
            counts(pick, key) ||
            (value !== undefined &&
              element !== undefined &&
              value.facts.reads.some((read) => readInside(elementSites(element), read)))
          );
        };
        // Row 5: the target question names one thing, so it cannot say that the request names a
        // second. Every form the single path asks lists the innermost yes answers its options do not
        // account for; a declined form has listed them already.
        if (countedOneForm !== undefined && plan.editDeclined === undefined) {
          const { innermost } = countedOneForm;
          rowFiveMissing = (keys) =>
            innermost.filter((key) => !keys.some((listed) => accounts(listed, key)));
        }
        // The target: the one chosen above, else the classifier's, tier by tier; a tie is the user's.
        let chosen = forced;
        /** The keys of the page tier that chose `chosen`; undefined for the project-wide question. */
        let chosenWithin: ReadonlySet<string> | undefined;
        /** The page or scoped tier that chose `chosen`, whose "none" a declined look-alike form is; undefined for the project-wide question. */
        let chosenTier: string | undefined;
        if (forced === undefined) {
          // The page answer wins over the on-page tier: another page, or a page not listed,
          // drops it; that page's own source is asked when its traversal is complete, then the
          // project-wide question. The user's picks stay first: they are explicit. A tied page
          // answer that may name another page drops the on-page tier too.
          const pageDecision =
            pageQuestion === undefined ? undefined : readEdit(EDIT_PAGE_ID, "page");
          const named: PageAnswerV1 | undefined =
            pageDecision === undefined || "tie" in pageDecision
              ? undefined
              : pageQuestion!.answer(pageDecision.pick);
          const elsewhere =
            named === undefined
              ? pageDecision !== undefined &&
                "tie" in pageDecision &&
                pageDecision.tie.some((key) => key !== PAGE_LOADED)
              : named.kind !== "loaded";
          // A pick of the project-wide question asked first stands when that question listed every
          // candidate, as it then offered what a narrower tier lists; the page answer orders only
          // what follows its "none". A question cut to one Choice may have left the named page's
          // meant element out: a pick off that page asks the page's tier, and a different pick there
          // is the user's form of both.
          const wide =
            elsewhere && firstTier.id === EDIT_TARGET_ID
              ? readEdit(EDIT_TARGET_ID, "target")
              : undefined;
          const widePick =
            wide !== undefined && "pick" in wide && wide.pick !== EDIT_NONE ? wide.pick : undefined;
          if (widePick !== undefined && unlisted > 0 && named?.kind === "page") {
            const own = await namedPageKeys(named.page);
            if (own !== undefined && !own.has(widePick)) {
              const tier = { id: EDIT_TARGET_PAGE_ID, keys: own };
              const decision = await decideEdit(
                tier.id,
                "what to change",
                builtTier(tier).question,
                targetLabels,
                editState,
              );
              const other = ("pick" in decision ? [decision.pick] : decision.tie).filter(
                (key) => key !== widePick && candidateOf.has(key),
              );
              if (other.length > 0)
                return askTargets(
                  [...candidateOf.keys()].filter((key) => key === widePick || other.includes(key)),
                  [],
                );
            }
          }
          let order = tiers;
          if (elsewhere && widePick === undefined) {
            // A named page's own source settles the target's tier, and the scope answers go unused.
            const own = named?.kind === "page" ? await namedPageKeys(named.page) : undefined;
            order = [
              ...tiers.filter((tier) => tier.id === EDIT_TARGET_SELECTED_ID),
              ...(own !== undefined
                ? [{ id: EDIT_TARGET_PAGE_ID, keys: own }]
                : scopedTier === undefined
                  ? []
                  : [scopedTier]),
              { id: EDIT_TARGET_ID },
            ];
          }
          for (const tier of order) {
            if (tier === scopedTier) usingScope();
            const decision =
              tier.id === firstTier.id
                ? readEdit(tier.id, "target")
                : await decideEdit(
                    tier.id,
                    "what to change",
                    builtTier(tier).question,
                    targetLabels,
                    editState,
                  );
            // The scoped tier's "none" goes on over every candidate ("none" widens).
            if (tier === scopedTier && "pick" in decision && decision.pick === EDIT_NONE)
              widenScope("none");
            // A page tier's "none" widens to the next tier; only the project-wide question, which
            // lists every element, reads an unsure "none" as elements the classifier cannot tell apart.
            if (
              tier.id === EDIT_TARGET_ID &&
              ("pick" in decision
                ? decision.pick === EDIT_NONE
                : decision.tie.includes(EDIT_NONE) &&
                  decision.tie.every((key) => key === EDIT_NONE || elementOf.has(key)))
            ) {
              const unsure = unsureNone(
                "pick" in decision ? [] : decision.tie.flatMap((key) => elementOf.get(key) ?? []),
              );
              if (unsure !== undefined) return unsure;
            }
            const tiedTarget = askTie(decision, tier.keys, tier.id);
            if (tiedTarget !== undefined) return tiedTarget;
            if ("pick" in decision && decision.pick !== EDIT_NONE) {
              chosen = decision.pick;
              chosenWithin = tier.keys;
              chosenTier = tier.id === EDIT_TARGET_ID ? undefined : tier.id;
              break;
            }
          }
        }
        if (chosen !== undefined && blocked.has(chosen)) return unchangeable(chosen);
        if (chosen === undefined) {
          // "None of these" speaks only for the options shown. Elements left out stay reachable
          // through the component that holds them, but for the ones the user declined.
          const open = elements.filter(
            (candidate) => plan.editDeclined?.includes(elementKeys.get(candidate)!) !== true,
          );
          if (open.length === 0 || unlisted === 0) return noTarget();
          const packedGroups = packCandidateGroups({
            description: message,
            candidates: open,
            text: textOf,
            budget: budget(EDIT_TARGET_COMPONENT_ID, {
              type: "choice",
              instructions: EDIT_COMPONENT_INSTRUCTIONS,
              criteria: { [EDIT_NONE]: EDIT_COMPONENT_NONE },
            }),
          });
          // Keys count through the groups left out, so a recorded answer names its group whatever fits now.
          const groups = [
            ...packedGroups.options.map((option) => ({ key: option.key, item: option.item })),
            ...packedGroups.rest.map((item, index) => ({
              key: `g${packedGroups.options.length + index + 1}`,
              item,
            })),
          ];
          const holder = await decideEdit(
            EDIT_TARGET_COMPONENT_ID,
            "component of the element",
            {
              type: "choice",
              instructions: EDIT_COMPONENT_INSTRUCTIONS,
              criteria: { ...criteriaOf(packedGroups), [EDIT_NONE]: EDIT_COMPONENT_NONE },
            },
            {
              ...Object.fromEntries(
                groups.map((group) => [
                  group.key,
                  group.item.component === undefined
                    ? "outside any component"
                    : `${group.item.component.name} in ${group.item.component.path}`,
                ]),
              ),
              [EDIT_NONE]: "none of these",
            },
            editState,
            packedGroups.rest.length === 0
              ? undefined
              : `${groups.length} components holding elements`,
          );
          if ("pick" in holder && holder.pick === EDIT_NONE) return noTarget();
          // The component classifier picks, or every tied one, so "none" among their elements covers each it did not set aside.
          const keys = "pick" in holder ? [holder.pick] : holder.tie;
          const within = groups
            .filter((group) => keys.includes(group.key))
            .flatMap((group) => group.item.candidates);
          const elementQuestion: ClassifierChoiceQuestion = {
            type: "choice",
            instructions: EDIT_ELEMENT_INSTRUCTIONS,
            criteria: { [EDIT_NONE]: EDIT_TARGET_NONE },
          };
          const listed = packElements(EDIT_TARGET_ELEMENT_ID, within, elementQuestion);
          const element = await decideEdit(
            EDIT_TARGET_ELEMENT_ID,
            "what to change",
            {
              ...elementQuestion,
              criteria: { ...criteriaOf(listed), [EDIT_NONE]: EDIT_TARGET_NONE },
            },
            { ...elementLabels(within), [EDIT_NONE]: "none of these" },
            editState,
            listed.rest.length === 0 ? undefined : `${within.length} elements`,
          );
          const tiedElement = askTie(element);
          if (tiedElement !== undefined) return tiedElement;
          chosen = "pick" in element && element.pick !== EDIT_NONE ? element.pick : noTarget();
        }
        const element = elementOf.get(chosen);
        // An element classifier settled on, not the user's form: one that the request's words do
        // not single out is the user's.
        const alike =
          element !== undefined && plan.editTargets === undefined
            ? askLookAlikes(element, chosenWithin, chosenTier)
            : undefined;
        if (alike !== undefined) return alike;
        // Row 5: the pick stands when it accounts for every innermost yes answer and every tied
        // answer not inside it (a near-yes second target reads as a tie); else the user's form of
        // the round's yes and unsure answers, beside the pick. A declined form set no `rowFiveMissing`.
        if (
          countedOneForm !== undefined &&
          rowFiveMissing !== undefined &&
          (rowFiveMissing([chosen]).length > 0 ||
            countedOneForm.tied.some(
              (key) =>
                !accounts(chosen, key) && candidateOf.get(key)?.within.includes(chosen) !== true,
            ))
        ) {
          const pick = chosen;
          const { offered, on, scoped } = countedOneForm;
          return askTargets(
            [...candidateOf.keys()].filter((key) => key === pick || offered.includes(key)),
            on,
            { scoped },
          );
        }
        // A collection reads none of this round's capability answers and neither leftover check: its
        // leftover check is the set path's review.
        if (collectionOf.has(chosen)) {
          const left = valueLeft();
          if (left !== undefined) return left;
          targets = [chosen];
          return editSet(targets);
        }
        const value = valueOf.get(chosen);
        if (value !== undefined) return editValue(value, one);
        if (element !== undefined) {
          if (forced !== undefined || plan.editDeclined === undefined) return editElement(element);
          // The user declined what the target question tied, so the request may name those
          // too, and its own capability answers may hold their changes. The element settled on
          // instead is a chosen target, asked its own questions as one pick of a form is.
          targets = [chosen];
          const about = editQuestionTarget(book, candidateOf.get(chosen)!);
          const round = askCapabilities(about);
          const ids = round.flatMap((row) => [row.member, ...row.asked.ids]);
          recall(ids);
          const unasked = ids.filter((id) => !answers.has(id));
          if (unasked.length > 0) await askAll(unasked, editState, "classifier-edit-round");
          return editElement(element, round, about);
        }
        // A template instance's slot path changes no value; a forced instance's round asked nothing.
        const left = await valueAskedLeft();
        if (left !== undefined) return left;
        const planned = await planInstance(chosen, one);
        if ("ask" in planned) return planned.ask();
        // Only an instance planned beside a chosen collection is offered that answer.
        if ("shows" in planned)
          return failed(
            classifierControllerFault(
              "unexpected-result",
              "a single template instance was read as a place of a collection",
            ),
          );
        const { changed } = planned;
        // A single-slot edit must cover the whole request before its exact mutation is submitted.
        const leftover = reader.get(leftoverId);
        if (leftover?.type !== "choice")
          return failed(
            classifierControllerFault("invalid-answer", "the classifier gave no leftover answer"),
          );
        const leftoverDecision = decide(leftover, rule);
        if ("tie" in leftoverDecision)
          return pendingEdit(leftoverId, "uncovered part", leftoverDecision.tie);
        if (leftoverDecision.pick !== LEFTOVER_NOTHING)
          return beyondClassifier(
            classifierUncovered(
              "leftover",
              null,
              "the request includes a part outside this single-slot edit; nothing was saved",
            ),
          );
        trace.selected = [chosen];
        trace.interpretations = [`edit ${planned.name}`, ...planned.lines];
        const reviewed = await editReview("single-slot edit");
        if (reviewed !== undefined) return reviewed;
        let submission = planned.submission;
        const submit = (): Promise<SourceTargetResultV1> =>
          "assemblyMutation" in submission
            ? mutateAssembly(
                host,
                target,
                input.sessionId,
                submission.assemblyMutation,
                undefined,
                observed.basis,
              )
            : mutateInstance(
                host,
                target,
                input.sessionId,
                submission.instanceMutation,
                undefined,
                observed.basis,
              );
        signal.throwIfAborted();
        let result = await submit();
        const shared =
          "instanceMutation" in submission && result.status === "refused"
            ? result.diagnostics.find((row) => row.code === "KST_ASSEMBLY_SHARED_PARAM_SLOT")
            : undefined;
        if (shared !== undefined) return sharedSlotQuestion(chosen, planned, result, shared);
        // An update sent without a repair merges with the instance's hand edits; hand edits it cannot keep ask the repair.
        const diverged =
          "instanceMutation" in submission && submission.instanceMutation.repair === undefined
            ? handEditRefusal(result)
            : undefined;
        if (diverged !== undefined) return instanceRepairQuestion(chosen, result, diverged);
        // An assembly update that conflicts with part overrides (KST_ASSEMBLY_OVERRIDE_CONFLICT): each conflict is a keep/take
        // Choice, then the same update is submitted once more with the resolutions.
        const conflicts =
          "assemblyMutation" in submission &&
          result.status === "refused" &&
          result.diagnostics.length > 0 &&
          result.diagnostics.every((row) => row.code === "KST_ASSEMBLY_OVERRIDE_CONFLICT")
            ? result.diagnostics
            : [];
        if ("assemblyMutation" in submission && conflicts.length > 0) {
          const resolutions = await resolveConflicts(
            conflicts,
            changed,
            (index) => `edit-conflict-${index}`,
          );
          submission = {
            ...submission,
            assemblyMutation: { ...submission.assemblyMutation, resolutions },
          };
          signal.throwIfAborted();
          result = await submit();
        }
        recordQuestions();
        return (
          assemblyRecordQuestion(result) ??
          settle(result, submission, {
            saved: `Updated ${"assemblyMutation" in submission ? `assembly ${submission.assemblyMutation.id}` : planned.name}: ${changed}`,
            catalog: catalogDigest(),
            interpretations: trace.interpretations,
          })
        );
      }

      // Leftover and membership; an unsupported request, or one whose kind tied, selects nothing.
      const selected: ClassifierConstruction[] = [];
      /** What the blueprint preference removed: the review does not offer it again. */
      const excluded = new Set<string>();
      if (uncovered === undefined && !("tie" in kindDecision)) {
        const leftover = reader.get(leftoverId);
        if (leftover?.type !== "choice")
          return failed(
            classifierControllerFault("invalid-answer", "the classifier gave no leftover answer"),
          );
        const leftoverDecision = decide(leftover, rule);
        if ("tie" in leftoverDecision) {
          problems.push({
            kind: "tie",
            question: leftoverId,
            label: "uncovered part",
            required: true,
            options: leftoverDecision.tie.map((key) => ({
              key,
              label: book.entries.get(leftoverId)!.labels[key] ?? key,
            })),
          });
        } else if (leftoverDecision.pick === LEFTOVER_UNLISTED) {
          uncovered = classifierUncovered(
            "unlisted-part",
            null,
            "a part of the request is outside the building blocks and outside the offered spans",
          );
        } else if (leftoverDecision.pick !== LEFTOVER_NOTHING) {
          const part = spans.spans[Number(leftoverDecision.pick.slice(1))] ?? null;
          uncovered = classifierUncovered(
            "leftover",
            part,
            "no template construction builds this part",
          );
        }
        for (const member of members) {
          const answer = reader.get(member.id);
          if (answer?.type !== "noul")
            return failed(
              classifierControllerFault(
                "invalid-answer",
                `the classifier gave no membership answer for ${constructionLabel(member.construction)}`,
              ),
            );
          const decision = decideNoul(answer.noul, rule);
          if (decision === "yes") selected.push(member.construction);
          else if (decision === "tie") {
            const label = constructionLabel(member.construction);
            problems.push({
              kind: "tie",
              question: member.id,
              label,
              required: true,
              options: [
                { key: "yes", label: `Build ${label}` },
                { key: "no", label: `No ${label}` },
              ],
            });
          }
        }
        if (selected.length === 0 && uncovered === undefined && problems.length === 0) {
          uncovered = classifierUncovered(
            "no-construction",
            null,
            "no building block matches the request",
          );
        }
        /**
         * Whether multi-role `by` (a blueprint or a recipe) fills every role of template
         * `construction` over its collection: then it is built and `construction` is not.
         */
        const covers = (by: ClassifierConstruction, construction: ClassifierConstruction) =>
          classifierMultiRoleV1(by) &&
          !classifierMultiRoleV1(construction) &&
          construction.roles.length > 0 &&
          classifierUncoveredRolesV1(construction, [by]).length === 0;
        const isPage = (construction: ClassifierConstruction) =>
          construction.page !== undefined && construction.page.kind !== "layout";
        {
          // A tie a tied blueprint or recipe covers is asked only once that one is a no: its answer
          // settles it.
          const tiedMember = (problem: ClassifierProblem) =>
            problem.kind === "tie"
              ? members.find((member) => member.id === problem.question)
              : undefined;
          const tiedBlueprints = problems.flatMap((problem) => {
            const member = tiedMember(problem);
            return member === undefined || !classifierMultiRoleV1(member.construction)
              ? []
              : [member.construction];
          });
          problems.splice(
            0,
            problems.length,
            ...problems.filter((problem) => {
              const member = tiedMember(problem);
              return (
                member === undefined ||
                !tiedBlueprints.some((blueprint) => covers(blueprint, member.construction))
              );
            }),
          );
          // A new collection is saved on its own. A block that creates one, yes or tied, is
          // chosen when it builds every other block that is a yes, and either the open questions are
          // only ties among new collections or some block is a yes. The other
          // membership ties are dropped: beside a new collection they could only be refused. The
          // review shows the choice before anything is saved. Pages do not count, since a new
          // collection drops them below.
          const fresh = (construction: ClassifierConstruction) =>
            construction.newCollection !== undefined;
          const open = problems.filter((problem) => {
            const member = tiedMember(problem);
            return member === undefined || !isPage(member.construction);
          });
          const tied = open.map((problem) => tiedMember(problem)?.construction);
          const kept = selected.filter((construction) => !isPage(construction));
          if (uncovered === undefined && tied.every((construction) => construction !== undefined)) {
            const ties = tied as ClassifierConstruction[];
            if ((ties.length > 0 && ties.every(fresh)) || kept.length > 0) {
              const candidates = [...kept, ...ties].filter(
                (construction) =>
                  fresh(construction) &&
                  kept.every((other) => other === construction || covers(construction, other)),
              );
              const richest = candidates.find((construction) =>
                candidates.every((other) => other === construction || covers(construction, other)),
              );
              if (richest !== undefined) {
                selected.splice(0, selected.length, richest);
                problems.splice(
                  0,
                  problems.length,
                  ...problems.filter((problem) => tiedMember(problem) === undefined),
                );
              }
            }
          }
        }
        if (selected.some((construction) => construction.newCollection !== undefined)) {
          // A new collection asks for its own page: a page chosen beside it would ask for a
          // collection that does not exist yet, so page building blocks are dropped with their ties.
          const dropped = new Set(
            members.filter((member) => isPage(member.construction)).map((member) => member.id),
          );
          selected.splice(
            0,
            selected.length,
            ...selected.filter((construction) => !isPage(construction)),
          );
          problems.splice(
            0,
            problems.length,
            ...problems.filter(
              (problem) => problem.kind !== "tie" || !dropped.has(problem.question),
            ),
          );
        }
        // One construction per role over one collection. Multi-role constructions (blueprints and
        // recipes) that share a role are one Choice, and so are templates that still share one.
        // A template whose every role a multi-role construction fills is dropped; a partly covered
        // one stays, and only its uncovered roles count. A pick wins its roles: it drops only the
        // options that share one with it, and the rest are grouped again. While a Choice ties,
        // none of its group is built, and a tied multi-role construction still covers.
        /** Choices until no two of `candidates` conflict: what lost, and what a tie left unbuilt. */
        const choose = async (
          candidates: readonly ClassifierConstruction[],
          rolesOf: (construction: ClassifierConstruction) => readonly ClassifierRole[],
          kind: "blueprint" | "template",
        ): Promise<{
          readonly lost: Set<ClassifierConstruction>;
          readonly tied: Set<ClassifierConstruction>;
        }> => {
          const lost = new Set<ClassifierConstruction>();
          const tied = new Set<ClassifierConstruction>();
          // Each round decides at least one member of every group: a tie decides all of it, and a
          // pick drops a member it conflicts with (a group is connected by conflicts).
          for (;;) {
            const open = candidates.filter(
              (construction) => !lost.has(construction) && !tied.has(construction),
            );
            const groups = classifierRoleGroupsV1(open, rolesOf);
            if (groups.length === 0) return { lost, tied };
            const choices = groups.map((group) => ({
              group,
              id: constructionChoiceQuestion(book, kind, group),
            }));
            recall(choices.map((choice) => choice.id));
            const unasked = choices.map((choice) => choice.id).filter((id) => !answers.has(id));
            if (unasked.length > 0) await askAll(unasked, state, `classifier-${kind}`);
            for (const { group, id } of choices) {
              const answer = reader.get(id);
              if (answer?.type !== "choice")
                return failed(
                  classifierControllerFault(
                    "invalid-answer",
                    `the classifier gave no ${kind} choice`,
                  ),
                );
              const decision = decide(answer, rule);
              if ("tie" in decision) {
                problems.push({
                  kind: "tie",
                  question: id,
                  label: book.entries.get(id)!.label,
                  required: true,
                  options: decision.tie.map((key) => ({
                    key,
                    label: book.entries.get(id)!.labels[key] ?? key,
                  })),
                });
                for (const construction of group) tied.add(construction);
                continue;
              }
              const pick = group.find((construction) => construction.id === decision.pick);
              if (pick === undefined)
                return failed(
                  classifierControllerFault(
                    "invalid-answer",
                    `the ${kind} choice picked no offered option`,
                  ),
                );
              for (const construction of group)
                if (classifierRolesConflictV1(pick, construction, rolesOf)) lost.add(construction);
            }
          }
        };
        const multi = await choose(
          selected.filter(classifierMultiRoleV1),
          (construction) => construction.roles,
          "blueprint",
        );
        const covering = selected.filter(
          (construction) => classifierMultiRoleV1(construction) && !multi.lost.has(construction),
        );
        const isCovered = (construction: ClassifierConstruction) =>
          covering.some((by) => covers(by, construction));
        /** A kept template's roles that still count. */
        const uncoveredRoles = (construction: ClassifierConstruction) =>
          classifierUncoveredRolesV1(construction, covering);
        const templates = await choose(
          selected.filter(
            (construction) => !classifierMultiRoleV1(construction) && !isCovered(construction),
          ),
          uncoveredRoles,
          "template",
        );
        const lost = new Set([...multi.lost, ...templates.lost]);
        const tied = new Set([...multi.tied, ...templates.tied]);
        const dropped = new Set(
          members.filter((member) => isCovered(member.construction)).map((member) => member.id),
        );
        for (const construction of [...lost, ...pool.constructions.filter(isCovered)])
          excluded.add(construction.id);
        selected.splice(
          0,
          selected.length,
          ...selected.filter(
            (construction) =>
              !lost.has(construction) && !tied.has(construction) && !isCovered(construction),
          ),
        );
        problems.splice(
          0,
          problems.length,
          ...problems.filter((problem) => problem.kind !== "tie" || !dropped.has(problem.question)),
        );
      }
      /**
       * Placement first: RouteParam's `name` lists the params of the routes that
       * render it, so where it goes is asked before its slots. The options are an existing page
       * whose route has required params (JSX in its component) and a new page beside such a route at
       * `<its path>/<segment>`, the segment a phrase of the request. The chosen placement's params
       * are its `name` candidates: one is fixed, several are a Choice. Without a param route it is
       * unfillable; the classifier does not invent one.
       */
      const placeRouteParam = async (
        construction: ClassifierConstruction,
        stateNow: unknown,
        purpose: string,
      ): Promise<
        | { readonly construction: ClassifierConstruction }
        | { readonly problem: Extract<ClassifierProblem, { kind: "tie" }> }
        | { readonly uncovered: ClassifierDiagnostic }
      > => {
        const slot = construction.routeParam!.slot;
        const label = constructionLabel(construction);
        const unfillable = (reason: string) => ({
          uncovered: classifierUncovered(
            "unfillable-slot",
            slot,
            `${label} needs ${slot}: ${reason}`,
          ),
        });
        /** The `name` candidates at `at`, or the catalog's refusal as a reason. */
        const paramsAt = async (
          at: NfRouteParamsTargetV1,
        ): Promise<{ readonly params: readonly string[] } | { readonly refused: string }> => {
          const read = await catalog.read(construction.template, construction.fixed, at);
          if ("refused" in read)
            return {
              refused:
                read.refused.map((row) => `${row.code} ${row.message}`).join("; ") ||
                "the catalog refused",
            };
          return {
            params: (read.find((view) => view.id === slot)?.candidates ?? []).flatMap((candidate) =>
              typeof candidate.value === "string" ? [candidate.value] : [],
            ),
          };
        };
        type Option = { readonly row: RouteParamRow } & (
          | {
              readonly kind: "inside";
              readonly component: RouteParamComponent;
              readonly params: readonly string[];
            }
          | { readonly kind: "beside" }
        );
        if (target.kind === "project" && observed.semantic === undefined) {
          return unfillable(
            observed.semanticUnavailable?.message ?? "the project's route facts are unavailable",
          );
        }
        const rows = target.kind === "project" ? routeParamRows(observed.semantic) : [];
        if (rows.length === 0)
          return unfillable(
            "no route with URL parameters renders it, and the classifier does not add one (a record page adds /<collection>/:id)",
          );
        const options: Option[] = [];
        /** One option per component, and per new page's full path (a pathless child shares its parent's). */
        const offered = new Set<string>();
        let refusal: string | undefined;
        for (const row of rows) {
          const inside =
            row.component === undefined
              ? undefined
              : `${row.component.path}\0${row.component.name}`;
          if (inside !== undefined && !offered.has(inside)) {
            offered.add(inside);
            const read = await paramsAt(row.component!);
            if ("refused" in read) refusal ??= read.refused;
            else if (read.params.length > 0)
              options.push({ kind: "inside", row, component: row.component!, params: read.params });
          }
          // A new page's segment is a phrase of the request.
          const beside = row.route.address.fullPath.replace(/\/+$/u, "");
          if (spans.spans.length > 0 && !offered.has(beside)) {
            offered.add(beside);
            options.push({ kind: "beside", row });
          }
        }
        if (options.length === 0)
          return unfillable(
            refusal ?? "no page with URL parameters can hold it, and the request names no new page",
          );
        if (options.length > book.maxChoiceOptions)
          return unfillable(
            `${options.length} placements exceed one Choice (${book.maxChoiceOptions})`,
          );
        const criteria: Record<string, string> = {};
        const labels: Record<string, string> = {};
        options.forEach((option, index) => {
          const path = option.row.route.address.fullPath;
          criteria[`o${index}`] =
            option.kind === "inside"
              ? `Inside the existing page ${option.component.name} at ${path}`
              : `A new page under ${path}, at ${path}/<a URL segment the request names>`;
          labels[`o${index}`] =
            option.kind === "inside"
              ? `inside ${option.component.name} (${path})`
              : `a new page under ${path}`;
        });
        const placementId = `${construction.id}-route-placement`;
        const segmentId = `${construction.id}-route-segment`;
        if (!book.entries.has(placementId)) {
          book.addAs(
            placementId,
            construction.id,
            `${label} placement`,
            {
              type: "choice",
              criteria,
              instructions: `If the request asks for ${label} (it reads a URL parameter, so it goes on a page whose URL has one): where does it go?`,
            },
            labels,
          );
          if (options.some((option) => option.kind === "beside")) {
            const segments: Record<string, string> = {};
            const segmentLabels: Record<string, string> = {};
            spans.spans.forEach((span, index) => {
              segments[`s${index}`] = JSON.stringify(span);
              segmentLabels[`s${index}`] = span;
            });
            segments.none = "None of these: the request names no page for it";
            segmentLabels.none = "not stated";
            book.addAs(
              segmentId,
              construction.id,
              `${label} page segment`,
              {
                type: "choice",
                criteria: segments,
                instructions: `If the request asks for ${label} on a new page: which phrase of the request names that page (its URL segment)?`,
              },
              segmentLabels,
            );
          }
        }
        const ids = [placementId, ...(book.entries.has(segmentId) ? [segmentId] : [])];
        recall(ids);
        const unasked = ids.filter((id) => !answers.has(id));
        if (unasked.length > 0) await askAll(unasked, stateNow, purpose);
        const decided = (id: string): Decision => {
          const answer = reader.get(id);
          return answer?.type === "choice"
            ? decide(answer, rule)
            : failed(
                classifierControllerFault(
                  "invalid-answer",
                  `the classifier gave no answer for ${book.entries.get(id)!.label}`,
                ),
              );
        };
        const tie = (id: string, keys: readonly string[]) => ({
          problem: {
            kind: "tie" as const,
            question: id,
            label: book.entries.get(id)!.label,
            required: true,
            options: keys.map((key) => ({ key, label: book.entries.get(id)!.labels[key] ?? key })),
          },
        });
        const where = decided(placementId);
        if ("tie" in where) return tie(placementId, where.tie);
        const option = options[Number(where.pick.slice(1))];
        if (option === undefined)
          return failed(
            classifierControllerFault("invalid-answer", `${label} placement named no option`),
          );
        const rowPath = option.row.route.address.fullPath;
        let placed: RoutePlaced;
        let params: { readonly params: readonly string[] } | { readonly refused: string };
        if (option.kind === "inside") {
          placed = {
            placement: {
              kind: "jsx",
              parent: option.component,
              placement: { kind: "last" },
            } as SourceTargetTemplatePlacementV1,
            lines: [`placement: inside ${option.component.name} (${rowPath})`],
          };
          params = { params: option.params };
          trace.placement = {
            kind: "component",
            path: traceText(option.component.path),
            name: traceText(option.component.name),
          };
        } else {
          const named = decided(segmentId);
          if ("tie" in named) return tie(segmentId, named.tie);
          const span = named.pick === "none" ? undefined : spans.spans[Number(named.pick.slice(1))];
          const segment = (span ?? "")
            .toLowerCase()
            .split(/[^a-z0-9]+/u)
            .filter(Boolean)
            .join("-");
          if (segment === "")
            return {
              uncovered: classifierUncovered(
                "missing-value",
                `${label} page segment`,
                `the request does not name the new page under ${rowPath}`,
              ),
            };
          const routePath = `${option.row.route.routePath.replace(/\/+$/u, "")}/${segment}`;
          const route = {
            kind: "route" as const,
            routePath,
            ...(option.row.parent === undefined ? {} : { parent: option.row.parent }),
          };
          placed = {
            placement: { ...route, path: "" },
            module: `${segment} ${construction.name}`,
            lines: [`placement: a new page at ${rowPath.replace(/\/+$/u, "")}/${segment}`],
          };
          params = await paramsAt(route);
        }
        if ("refused" in params) return unfillable(params.refused);
        const names = params.params;
        if (names.length === 0)
          return unfillable(`the routes at ${rowPath} give it no URL parameter`);
        let placedConstruction: ClassifierConstruction;
        if (names.length === 1) {
          placedConstruction = {
            ...construction,
            fixed: Object.freeze({
              ...construction.fixed,
              [slot]: { kind: "literal", value: names[0]! },
            }),
          };
          placed = {
            ...placed,
            lines: [...placed.lines, `${slot}: ${names[0]!} (the page's only URL parameter)`],
          };
        } else {
          const name: ClassifierSlot = {
            slot,
            path: slot,
            doc: null,
            required: true,
            kind: "choice",
            options: names.map((param) => ({
              criterion: `the URL parameter ${param}`,
              label: param,
              fill: { kind: "literal", value: param },
            })),
          };
          placedConstruction = {
            ...construction,
            slots: Object.freeze([name, ...construction.slots]),
          };
          asked.set(construction.id, [
            ...book.within(`${construction.id}-route`, () =>
              askSlots(book, placedConstruction, [name], spans, "", childListPositions),
            ),
            ...asked.get(construction.id)!,
          ]);
        }
        routePlaced.set(construction.id, placed);
        return { construction: placedConstruction };
      };
      // A RouteParam whose placement ties or is uncovered stays in the trace's selection.
      trace.selected = selected.map((construction) => construction.id);
      if (!selected.some((construction) => construction.newCollection !== undefined)) {
        const placedFirst: ClassifierConstruction[] = [];
        for (const construction of selected) {
          if (construction.routeParam === undefined) {
            placedFirst.push(construction);
            continue;
          }
          const placed = await placeRouteParam(construction, state, "classifier-route-placement");
          if ("construction" in placed) placedFirst.push(placed.construction);
          else if ("problem" in placed) problems.push(placed.problem);
          else uncovered ??= placed.uncovered;
        }
        selected.splice(0, selected.length, ...placedFirst);
      }
      // Slots of chosen constructions a split round 1 (or a resumed membership tie) has not asked yet.
      await ensureSlots(selected, "classifier-round-1-slots", state);
      await ensureChildren(selected, "classifier-round-1", state);

      // What stops a construction. A `classifier-only` run without a user: a tie ends it, and only a
      // missing slot that is not required falls back to the template's default.
      const classifierOnlyRun = noUser && input.route === "classifier-only";
      const blocking = (problem: ClassifierProblem): boolean =>
        problem.kind === "uncovered" ||
        problem.kind === "tie" ||
        (problem.kind === "missing" &&
          (problem.required || (!classifierOnlyRun && problem.options.length > 0)));
      /** A construction's slots read from `from`: the fills, or why it cannot be built. */
      const interpret = (
        construction: ClassifierConstruction,
        from: readonly Asked[],
      ): { built: Built; uncovered?: ClassifierDiagnostic; problems: ClassifierProblem[] } => {
        const result: Interpreted = {
          fills: { ...construction.fixed },
          interpretations: [...(routePlaced.get(construction.id)?.lines ?? [])],
          problems: [],
        };
        interpretSlots(book, reader, from, result);
        let missed: ClassifierDiagnostic | undefined;
        const open: ClassifierProblem[] = [];
        for (const problem of result.problems) {
          if (problem.kind === "uncovered") {
            if (problem.code === "unanswered")
              return failed(classifierControllerFault("invalid-answer", problem.reason));
            if (problem.code === "assembly-check-failed" || problem.code === "invalid-selection") {
              return failed(
                classifierControllerFault(
                  "assembly-refused",
                  `${problem.label}: ${problem.reason}`,
                ),
              );
            }
            missed ??=
              problem.code === "unfillable"
                ? classifierUncovered(
                    "unfillable-slot",
                    problem.label,
                    `${constructionLabel(construction)} needs ${problem.label}: ${problem.reason}`,
                  )
                : classifierExpressionUncovered(problem.label, problem.code, problem.reason);
          } else if (
            problem.kind === "missing" &&
            problem.options.length === 0 &&
            problem.required
          ) {
            missed ??= classifierUncovered(
              "missing-value",
              problem.label,
              `the request does not give ${problem.label} for ${constructionLabel(construction)}`,
            );
          } else {
            open.push(problem);
          }
        }
        return {
          built: { construction, result },
          ...(missed === undefined ? {} : { uncovered: missed }),
          problems: open,
        };
      };

      // Slots of each chosen construction.
      const built: Built[] = [];
      for (const construction of selected) {
        const read = interpret(construction, asked.get(construction.id)!);
        trace.interpretations.push(
          traceText(constructionLabel(construction)),
          ...read.built.result.interpretations.map((line) => traceText(`  ${line}`)),
        );
        uncovered ??= read.uncovered;
        problems.push(...read.problems);
        built.push(read.built);
      }
      recordQuestions();

      const open = problems.filter(blocking);
      const clean = built.filter(({ result }) => !result.problems.some(blocking));
      trace.problems = open.map(problemRow);

      let placed: Placement | undefined;
      let pagePlaced: Placement | undefined;
      const placementOf = async (all: readonly Built[]): Promise<Placement> => {
        // A RouteParam placed first keeps its own placement (`fillsOf`); a blueprint's pages take their derived routes.
        const constructions = all.filter(
          (item) =>
            !routePlaced.has(item.construction.id) &&
            item.construction.blueprint?.components.length !== 0,
        );
        if (constructions.length === 0 && all.length > 0) {
          const own = all.find((item) => routePlaced.has(item.construction.id));
          return {
            placement:
              own === undefined
                ? { kind: "new-module", path: "src/template.tsx" }
                : routePlaced.get(own.construction.id)!.placement,
          };
        }
        if (target.kind === "project") {
          // A layout wraps the route table: it takes no parent, so only URL pages ask where they go.
          if (
            constructions.some(
              (item) =>
                item.construction.page !== undefined && item.construction.page.kind !== "layout",
            )
          ) {
            pagePlaced ??= await placement(
              observed,
              input,
              state,
              trace,
              book,
              answers,
              used,
              recall,
              unfit,
              { graph: targetingGraph, message, catalog },
              plan.prior?.[PAGE_PLACEMENT_ID],
              "route",
            );
            if ("problem" in pagePlaced) return pagePlaced;
          }
          if (
            constructions.every(
              (item) =>
                item.construction.collection !== undefined || item.construction.page !== undefined,
            )
          ) {
            return { placement: { kind: "new-module", path: "src/template.tsx" } };
          }
        }
        placed ??= await placement(
          observed,
          input,
          state,
          trace,
          book,
          answers,
          used,
          recall,
          unfit,
          { graph: targetingGraph, message, catalog },
          plan.prior?.[PLACEMENT_ID],
        );
        if ("unplaced" in placed) {
          const parts = constructions
            .filter(
              (item) =>
                item.construction.page === undefined &&
                item.construction.newCollection === undefined,
            )
            .map((item) => constructionLabel(item.construction))
            .join(", ");
          return {
            unplaced: classifierUncovered(
              "no-placement",
              null,
              `${parts} is not a page, and no page or component of the project fits it; ask for it on a page by name`,
            ),
          };
        }
        return placed;
      };
      const modulePlaced = (
        constructions: readonly Built[],
        at: SourceTargetTemplatePlacementV1,
      ): SourceTargetTemplateSetEntryV1[] => {
        const paths = new Set(observed.files.map((file) => file.path));
        return constructions.map(({ construction, result }): SourceTargetTemplateSetEntryV1 => {
          if (construction.blueprint !== undefined) {
            // One blueprint create: its parameters, and the placement step's answer for each component part.
            // A new module is named for the blueprint; with several component parts, also for the part.
            const params = Object.fromEntries(
              Object.entries(result.fills).flatMap(([name, fill]) =>
                fill.kind === "literal" ? [[name, fill.value]] : [],
              ),
            );
            const { name, components } = construction.blueprint;
            const placements = Object.fromEntries(
              components.map((part) => [
                part,
                target.kind === "project" && at.kind === "new-module"
                  ? {
                      kind: "new-module" as const,
                      path: generatedModulePathV1(
                        COMPONENT_MODULE_DIRECTORY_V1,
                        `${construction.anchor?.value ?? ""} ${name}${components.length === 1 ? "" : ` ${part}`}`,
                        "tsx",
                        paths,
                      ),
                    }
                  : at,
              ]),
            );
            return { blueprint: name, params, ...(components.length === 0 ? {} : { placements }) };
          }
          let placement = at;
          const own = routePlaced.get(construction.id);
          if (own !== undefined) {
            placement =
              own.module === undefined
                ? own.placement
                : {
                    ...(own.placement as Extract<
                      SourceTargetTemplatePlacementV1,
                      { kind: "route" }
                    >),
                    path: generatedModulePathV1("src", own.module, "tsx", paths),
                  };
          } else if (
            target.kind === "project" &&
            (at.kind === "new-module" ||
              construction.collection !== undefined ||
              construction.page !== undefined)
          ) {
            // A collection goes to its module directory, a page to `src`, a component to its directory.
            const path = generatedModulePathV1(
              construction.collection !== undefined
                ? COLLECTION_MODULE_DIRECTORY_V1
                : construction.page !== undefined
                  ? "src"
                  : COMPONENT_MODULE_DIRECTORY_V1,
              `${construction.anchor?.value ?? ""} ${construction.name}`,
              construction.collection === undefined ? "tsx" : "ts",
              paths,
            );
            const pageRoute =
              pagePlaced !== undefined &&
              "placement" in pagePlaced &&
              pagePlaced.placement.kind === "route"
                ? pagePlaced.placement
                : undefined;
            placement =
              construction.page === undefined
                ? { kind: "new-module", path }
                : {
                    kind: "route",
                    path,
                    ...(pageRoute?.parent === undefined || construction.page.kind === "layout"
                      ? {}
                      : { parent: pageRoute.parent }),
                  };
          }
          return {
            template: construction.template,
            fills: result.fills as SourceTargetTemplateFillRequestV1["fills"],
            placement,
          };
        });
      };
      /** Under file pages a page fill's path is its route file, as the catalog places the set. */
      const fillsOf = (constructions: readonly Built[], at: SourceTargetTemplatePlacementV1) =>
        withPageFilesV1(modulePlaced(constructions, at), catalog.pageFiles?.bind(catalog));
      const linesOf = (constructions: readonly Built[]) =>
        constructions.flatMap(({ construction, result }) => [
          `build ${constructionLabel(construction)}`,
          ...result.interpretations.map((line) => `  ${line}`),
        ]);
      /** What the set means so far: `built`, then any review additions (the handoff and questions read it). */
      let interpretations = linesOf(built);
      /** The constructions a fill set places: every one but a recipe. */
      const filled = (constructions: readonly Built[]) =>
        constructions.filter(({ construction }) => construction.recipe === undefined);
      /**
       * Write `constructions` into the working draft, never saving. Without a recipe the fills join
       * the draft at `at`. With one, every construction is an entry of one `application-draft`
       * batch planned on the clean accepted source, all or nothing: each recipe's `recipe.expand`
       * (its asked parameters) first, then the fills as `instance.create` and `assembly.create`, so
       * a fill placed in a node the expansion changed follows that node.
       */
      const draftWith = async (
        constructions: readonly Built[],
        at: SourceTargetTemplatePlacementV1 | undefined,
      ): Promise<SourceTargetResultV1> => {
        const expansions = constructions.flatMap(({ construction, result }) =>
          construction.recipe === undefined
            ? []
            : [
                {
                  kind: "recipe.expand" as const,
                  recipe: construction.recipe.name,
                  params: Object.fromEntries(
                    Object.entries(result.fills).flatMap(([name, fill]) =>
                      fill.kind === "literal" ? [[name, fill.value as TemplateLiteralJsonV1]] : [],
                    ),
                  ),
                },
              ],
        );
        const rest = filled(constructions);
        const fills = rest.length === 0 ? [] : await fillsOf(rest, at!);
        if (expansions.length === 0)
          return mutate(host, target, input.sessionId, fills, { draftOnly: true });
        return mutateRecipes(host, target, input.sessionId, [
          ...expansions,
          ...fills.map((fill) =>
            "blueprint" in fill
              ? { kind: "assembly.create" as const, ...fill }
              : { kind: "instance.create" as const, ...fill },
          ),
        ]);
      };
      /**
       * What an `application-draft` wrote that its summary names: the modules, and the static
       * pages it added that no navigation links, by full path, with why.
       */
      const draftedReport = (result: SourceTargetResultV1 | undefined) => {
        const entries = result?.application?.entries ?? [];
        // An entry's `unlinkedReason` has one key per `unlinked` path (`ownApplicationOutcomes`).
        const reasons = new Map(
          entries.flatMap((entry) => [
            ...Object.entries(entry.unlinkedReason ?? {}),
            ...Object.values(entry.expanded ?? {}).flatMap((row) =>
              Object.entries(row.unlinkedReason ?? {}),
            ),
          ]),
        );
        return {
          modules: (result?.modules ?? []).map((module) => module.path),
          unlinked: [...reasons].map(([path, reason]) => ({ path, reason })),
        };
      };

      /** Hand the request to Pi; `writable` goes to the working draft first (never saved). */
      const handoff = async (
        reason: string,
        writable: readonly Built[],
      ): Promise<ClassifierTurnOutcome> => {
        let wrote: SourceTargetResultV1 | undefined;
        let notWritten: string | undefined;
        // A run without a user never writes into a draft with unsaved edits: it cannot ask for the draft's Accept.
        if (writable.length > 0 && observed.draft.dirty && noUser) {
          notWritten = "the conversation's working draft has unsaved edits";
          writable = [];
        }
        if (writable.length > 0) {
          const rest = filled(writable);
          const where = rest.length === 0 ? undefined : await placementOf(rest);
          if (where !== undefined && "problem" in where) {
            notWritten = `the classifier could not decide where to place it (${where.problem.options.map((option) => option.label).join(" or ")})`;
          } else if (where !== undefined && "unplaced" in where) {
            notWritten = where.unplaced.message;
          } else {
            signal.throwIfAborted();
            wrote = await draftWith(writable, where?.placement);
            trace.result = resultSummary(wrote);
            if (wrote.status !== "drafted" || wrote.diagnostics.length > 0)
              notWritten = `writing it to the draft was refused: ${diagnosticLines(wrote)}`;
          }
        }
        signal.throwIfAborted();
        const drafted = wrote?.status === "drafted" && notWritten === undefined;
        return finish(
          `Handed to Pi: ${reason}`,
          handoffNext({
            ...requested,
            interpretations: drafted ? linesOf(writable) : interpretations,
            reason,
            target: input.target,
            basis: observed.basis,
            draft: drafted ? wrote!.draft : observed.draft,
            wrote: drafted,
            ...(drafted && writable.some(({ construction }) => construction.recipe !== undefined)
              ? { written: draftedReport(wrote) }
              : {}),
            ...(notWritten === undefined ? {} : { notWritten }),
            ...(input.generation === undefined
              ? {}
              : { instructions: input.generation.instructions, runLine: input.generation.runLine }),
          }),
        );
      };

      /**
       * A tie or missing slot: ask the user in chat or an interactive run; a run without a user hands
       * off (`classifier-then-agent`) or ends coded.
       */
      const undecided = async (
        problem: Exclude<ClassifierProblem, { kind: "uncovered" }>,
        writable: readonly Built[],
        partly?: ClassifierDiagnostic,
      ): Promise<ClassifierTurnOutcome> => {
        const reason = `the classifier could not decide ${problem.label}`;
        if (noUser) {
          if (input.route === "classifier-then-agent") return handoff(reason, writable);
          return refuse(
            classifierUndecided(problem.kind === "tie" ? "tie" : "missing-slot", problem.label),
          );
        }
        if (
          problem.options.length === 0 ||
          problem.options.length > PENDING_MAX_OPTIONS ||
          problem.question === null
        ) {
          return uncoveredOutcome(
            classifierUncovered(
              "unaskable",
              problem.label,
              `${problem.options.length} candidates for ${problem.label} cannot be offered as one question (1 to ${PENDING_MAX_OPTIONS})`,
            ),
            writable,
          );
        }
        return finish(
          `Asked: ${problem.label}`,
          { kind: "pending" },
          pickQuestion(
            book.entries.get(problem.question)?.asked ??
              (problem.kind === "tie"
                ? `Which did you mean for ${problem.label}?`
                : `Which value for ${problem.label}?`),
            problem.options.map((option) => ({
              key: option.key,
              label: traceText(option.label, 1024) || option.key,
            })),
            {
              format: PENDING_FORMAT,
              kind: problem.kind === "tie" ? "tie" : "missing-slot",
              request: message,
              fingerprint: { ...basisPrint(observed), catalog: catalogDigest() },
              question: problem.question,
              label: problem.label,
              interpretations,
              decisions: encodeDecisions(book, answers, rule) as JsonValue,
              ...replayContext(),
              // A tied request kind keeps the question it may answer and the form values sent with
              // the reply, so that answer can still resume it.
              ...(problem.question === kindId && plan.pending !== null
                ? {
                    answering: {
                      turnId: plan.pending.turnId,
                      request: plan.pending.request,
                      pending: plan.pending.pending,
                      ...(plan.pending.values === undefined ? {} : { values: plan.pending.values }),
                    } as unknown as JsonValue,
                  }
                : {}),
              ...(partly === undefined ? {} : { uncovered: partly as unknown as JsonValue }),
            },
          ),
        );
      };

      /** Uncovered: the request is partly covered, or not covered at all. */
      const uncoveredOutcome = async (
        diagnostic: ClassifierDiagnostic,
        writable: readonly Built[],
      ): Promise<ClassifierTurnOutcome> => {
        if (input.route === "classifier-then-agent") return handoff(diagnostic.message, writable);
        // The kept part is a fill set; a recipe's expansion is not one, so it is not offered.
        writable = filled(writable);
        if (!noUser && writable.length > 0) {
          const where = await placementOf(writable);
          if ("problem" in where) return undecided(where.problem, [], diagnostic);
          if ("unplaced" in where)
            return finish(`Refused: ${diagnostic.message}`, { kind: "refused", diagnostic });
          return finish(
            `Refused: ${diagnostic.message}`,
            { kind: "pending" },
            pickQuestion(
              `${diagnostic.message}. Keep the part that can be built (${writable.map(({ construction }) => constructionLabel(construction)).join(", ")}) as a working draft, or discard it?`,
              [
                { key: "keep", label: "Keep as draft" },
                { key: "discard", label: "Discard" },
              ],
              {
                format: PENDING_FORMAT,
                kind: "partial",
                request: message,
                fingerprint: { ...basisPrint(observed), catalog: catalogDigest() },
                diagnostic: diagnostic as unknown as JsonValue,
                interpretations: linesOf(writable),
                fills: (await fillsOf(writable, where.placement)) as unknown as JsonValue,
              },
            ),
          );
        }
        return finish(`Refused: ${diagnostic.message}`, { kind: "refused", diagnostic });
      };

      const fresh = selected.find(
        (construction): construction is NewCollectionConstruction =>
          construction.newCollection !== undefined,
      );
      if (fresh !== undefined) {
        // A new collection is built on its own: its questions, one review, then one save.
        // Another part is refused before anything about it is asked.
        if (selected.length > 1) {
          const others = selected
            .filter((construction) => construction !== fresh)
            .map(constructionLabel)
            .join(", ");
          return uncoveredOutcome(
            classifierUncovered(
              "new-collection-alone",
              null,
              `${constructionLabel(fresh)} creates a new collection, which is saved on its own with its pages; ask for ${others} once it exists`,
            ),
            [],
          );
        }
        if (uncovered !== undefined) return uncoveredOutcome(uncovered, []);
        const tied = open[0];
        if (tied !== undefined && tied.kind !== "uncovered") return undecided(tied, []);
        if (noUser) {
          // Its name is the user's; this run has no user to ask.
          if (input.route === "classifier-then-agent")
            return handoff("a new collection's name is the user's to give", []);
          return refuse(classifierUndecided("missing-slot", "collection name"));
        }
        const phrases = collectionPhrasesV1(spans.spans, message);
        const askedCollection = askCollectionV1(book, fresh, phrases, fresh.newCollection.targets);
        const ids = [
          askedCollection.name,
          ...askedCollection.phrases.flatMap((phrase) => [phrase.member, phrase.kind]),
          ...askedCollection.pool.map((row) => row.member),
          ...[askedCollection.page, askedCollection.presentation, askedCollection.sort].filter(
            (id): id is string => id !== undefined,
          ),
        ];
        recall(ids);
        const unasked = ids.filter((id) => !answers.has(id));
        if (unasked.length > 0)
          await askAll(
            unasked,
            { ...state, new_collection: constructionLabel(fresh) },
            "classifier-collection",
          );
        for (const id of ids) used.add(id);
        const read = interpretCollectionV1(
          askedCollection,
          decisionsOf(answers),
          fresh.newCollection.targets,
          options.client.configuration.maxChoiceOptions,
          message,
        );
        recordQuestions();
        if ("unanswered" in read)
          return failed(
            classifierControllerFault(
              "invalid-answer",
              `the classifier gave no answer for ${book.entries.get(read.unanswered)!.label}`,
            ),
          );
        // A blueprint's other parameters are its round-1 slots, decided above.
        const fills = built.find((row) => row.construction === fresh)?.result.fills ?? {};
        const blueprint = collectionBlueprintV1(
          fresh,
          Object.fromEntries(
            Object.entries(fills).flatMap(([name, fill]) =>
              fill.kind === "literal" ? [[name, fill.value as JsonValue]] : [],
            ),
          ),
        );
        // A preset with a title slot asks the collection's title in its fields form.
        return continueCollection(
          fresh,
          blueprint !== undefined
            ? { ...read.plan, blueprint }
            : fresh.newCollection.titleSlot === undefined
              ? read.plan
              : { ...read.plan, titled: true },
          message,
        );
      }
      if (uncovered !== undefined) return uncoveredOutcome(uncovered, clean);
      const first = open[0];
      if (first !== undefined && first.kind !== "uncovered") return undecided(first, clean);
      if (observed.draft.dirty && noUser) {
        // A run without a user cannot ask for the draft's Accept, so it does not write into a draft with unsaved edits.
        const reason = "the conversation's working draft has unsaved edits";
        if (input.route === "classifier-then-agent") return handoff(reason, []);
        return refuse(classifierUndecided("dirty-draft", "working draft"));
      }

      // Review: the leftover question against the built result and the next step, bounded by
      // `reviewRounds`. An unsatisfied part adds a construction to the set or asks a built one's
      // slots again; the set stays one candidate, prepared once below. Nothing is saved between rounds.
      let current: readonly Built[] = built;
      let review = "";
      for (let round = 1; ; round += 1) {
        const ids = reviewQuestions(
          book,
          round,
          spans,
          pool.constructions.filter((construction) => !excluded.has(construction.id)),
        );
        const reviewState = { ...state, built: linesOf(current), review_round: round };
        recall([ids.leftover, ids.next]);
        const unasked = [ids.leftover, ids.next].filter((id) => !answers.has(id));
        if (unasked.length > 0) await askAll(unasked, reviewState, `classifier-review-${round}`);
        const leftover = reader.get(ids.leftover);
        const next = reader.get(ids.next);
        if (leftover?.type !== "choice" || next?.type !== "choice")
          return failed(
            classifierControllerFault(
              "invalid-answer",
              `the classifier gave no review answer in round ${round}`,
            ),
          );
        const rounds = (trace.reviews ??= []);
        const row = (
          verdict: string,
          extra: { unsatisfied?: string | null; added?: string[] } = {},
        ): void => {
          rounds.push({
            round,
            questions: [questionRow(ids.leftover), questionRow(ids.next)],
            ...extra,
            verdict,
          } as unknown as JsonValue);
        };
        const tied = (
          [
            [ids.leftover, decide(leftover, rule), `review ${round}: part not done`],
            [ids.next, decide(next, rule), `review ${round}: next step`],
          ] as const
        ).find(([, decision]) => "tie" in decision);
        if (tied !== undefined) {
          const [id, decision, label] = tied;
          const problem = {
            kind: "tie" as const,
            question: id,
            label,
            required: true,
            options: (decision as { tie: readonly string[] }).tie.map((key) => ({
              key,
              label: book.entries.get(id)!.labels[key] ?? key,
            })),
          };
          trace.problems.push(problemRow(problem));
          row("tie");
          return undecided(problem, current);
        }
        const leftoverPick = (decide(leftover, rule) as { pick: string }).pick;
        const nextPick = (decide(next, rule) as { pick: string }).pick;
        const part =
          leftoverPick === REVIEW_NOTHING
            ? undefined
            : leftoverPick === REVIEW_UNLISTED
              ? null
              : (spans.spans[Number(leftoverPick.slice(1))] ?? null);
        const named =
          part === undefined ? {} : { unsatisfied: part === null ? null : traceText(part) };
        const reviewUncovered = (reason: ClassifierUncoveredReason, detail: string) =>
          classifierUncovered(reason, part ?? null, `review round ${round}: ${detail}`);
        if (nextPick === REVIEW_NOTHING && part === undefined) {
          row("done");
          review = ` (review round ${round}: nothing missing)`;
          break;
        }
        if (nextPick === REVIEW_NOTHING || nextPick === REVIEW_UNSUPPORTED) {
          row("unsupported", named);
          return uncoveredOutcome(
            reviewUncovered(
              part === undefined || part === null ? "unlisted-part" : "leftover",
              "the built result does not do this part and no building block can",
            ),
            current,
          );
        }
        const construction = pool.constructions.find((candidate) => candidate.id === nextPick);
        if (construction === undefined)
          return failed(
            classifierControllerFault(
              "invalid-answer",
              `review round ${round} named no building block`,
            ),
          );
        if (round >= reviewRounds) {
          row("round-budget", { unsatisfied: part == null ? null : traceText(part) });
          return uncoveredOutcome(
            reviewUncovered(
              "review-budget",
              `${reviewRounds} review rounds did not reach a complete result`,
            ),
            current,
          );
        }
        const at = current.findIndex((item) => item.construction.id === construction.id);
        let read: ReturnType<typeof interpret>;
        if (at < 0) {
          // A dropped part: the construction joins the set with its round-1 slot answers; a RouteParam is placed first.
          let joining = construction;
          if (construction.routeParam !== undefined) {
            const placed = await placeRouteParam(
              construction,
              reviewState,
              `classifier-review-${round}-placement`,
            );
            if ("uncovered" in placed) {
              row("unsupported", { ...named, added: [construction.id] });
              return uncoveredOutcome(placed.uncovered, current);
            }
            if ("problem" in placed) {
              trace.problems.push(problemRow(placed.problem));
              row("continue", { ...named, added: [construction.id] });
              return undecided(placed.problem, current);
            }
            joining = placed.construction;
          }
          await ensureSlots([joining], `classifier-review-${round}-slots`, reviewState);
          await ensureChildren([joining], `classifier-review-${round}`, reviewState);
          read = interpret(joining, asked.get(joining.id)!);
        } else {
          // A built construction that does not satisfy the part: its slots again, with the part in the state.
          // The built one, so a RouteParam keeps its placed `name`.
          const built = current[at]!.construction;
          const again = askSlots(book, built, built.slots, spans, "", childListPositions);
          const changeState = {
            ...reviewState,
            not_done: part === undefined ? null : (part ?? "a part not listed"),
          };
          await ensureSlots([built], `classifier-review-${round}-change`, changeState, () =>
            questionIds(again),
          );
          await ensureChildren(
            [built],
            `classifier-review-${round}-change`,
            changeState,
            () => again,
          );
          read = interpret(built, again);
        }
        recordQuestions();
        trace.interpretations.push(
          traceText(`review ${round}: ${constructionLabel(construction)}`),
          ...read.built.result.interpretations.map((line) => traceText(`  ${line}`)),
        );
        if (read.uncovered !== undefined) {
          row("unsupported", { ...named, added: [construction.id] });
          return uncoveredOutcome(read.uncovered, current);
        }
        const blocked = read.problems.find(blocking);
        if (blocked !== undefined && blocked.kind !== "uncovered") {
          trace.problems.push(problemRow(blocked));
          row("continue", { ...named, added: [construction.id] });
          return undecided(blocked, current);
        }
        if (
          at >= 0 &&
          JSON.stringify(read.built.result.fills) === JSON.stringify(current[at]!.result.fills)
        ) {
          row("unchanged", {
            unsatisfied: part == null ? null : traceText(part),
            added: [construction.id],
          });
          return uncoveredOutcome(
            reviewUncovered(
              "review-unchanged",
              `asking ${constructionLabel(construction)} again changed nothing`,
            ),
            current,
          );
        }
        row("continue", { ...named, added: [construction.id] });
        current =
          at < 0
            ? [...current, read.built]
            : current.map((item, index) => (index === at ? read.built : item));
        interpretations = linesOf(current);
        trace.selected = current.map((item) => item.construction.id);
      }
      recordQuestions();

      // A recipe expands into the working draft with the other fills beside it; one Accept saves it all.
      if (current.some(({ construction }) => construction.recipe !== undefined)) {
        const rest = filled(current);
        const at = rest.length === 0 ? undefined : await placementOf(rest);
        if (at !== undefined && "problem" in at) return undecided(at.problem, []);
        if (at !== undefined && "unplaced" in at) return uncoveredOutcome(at.unplaced, []);
        signal.throwIfAborted();
        const wrote = await draftWith(current, at?.placement);
        trace.result = resultSummary(wrote);
        if (wrote.status !== "drafted" || wrote.diagnostics.length > 0)
          return refuse(
            (wrote.diagnostics[0] as unknown as ClassifierDiagnostic | undefined) ??
              classifierControllerFault(
                "unexpected-result",
                `writing the recipe to the working draft ended ${wrote.status}`,
              ),
          );
        const after = await host.observe(target, input.sessionId, "draft");
        const { unlinked } = draftedReport(wrote);
        return finish(
          `Written to the working draft: ${current
            .map(({ construction }) => constructionLabel(construction))
            .join(" and ")}${review}${
            unlinked.length === 0 ? "" : `. ${unlinkedPagesText(unlinked)}`
          }`,
          { kind: "pending" },
          pickQuestion(
            "The result is in your working draft. Accept the draft now?",
            [
              { key: "accept", label: "Accept draft" },
              { key: "keep-editing", label: "Keep editing" },
            ],
            {
              format: PENDING_FORMAT,
              kind: "dirty-draft",
              request: message,
              fingerprint: basisPrint(after),
              written: true,
              draft: { ...wrote.draft },
              interpretations: linesOf(current),
            },
          ),
        );
      }
      // Fully covered: one fill set.
      const where = await placementOf(current);
      if ("problem" in where) return undecided(where.problem, []);
      if ("unplaced" in where) return uncoveredOutcome(where.unplaced, []);
      const fills = await fillsOf(current, where.placement);
      signal.throwIfAborted();
      const result = await mutate(host, target, input.sessionId, fills, {});
      const names = (result.templates ?? []).map(outcomeName).join(", ");
      return settle(
        result,
        { operation: "catalog-instance-create-set", fills },
        {
          saved: `${exists ? "Saved" : "Created the program with"} ${current
            .map(({ construction }) => constructionLabel(construction))
            .join(" and ")}${names === "" ? "" : ` (${names})`}${review}`,
          catalog: catalogDigest(),
          interpretations: linesOf(current),
          review,
        },
      );
    };

    // Spell check, then spans. A resumed question keeps its own checked message.
    if (answered !== undefined) return resume(answered.state, answered.key);
    // The form values sent with the message ride on the question they were sent for; values
    // for another question are never dropped in favour of the saved ones.
    if (
      input.classifierForm !== undefined &&
      input.pending?.turnId !== input.classifierForm.turnId
    ) {
      return refuse(
        classifierStale(
          "superseded",
          "the form values were sent for a question that is no longer the conversation's newest",
        ),
      );
    }
    let message = input.message;
    const enabled = await options.spellCheck();
    trace.spelling.enabled = enabled;
    if (enabled) message = await spellChecked(input, trace, [...pool.identifiers, ...exported]);
    // The host passes only this turn's own question: a chat question to a chat turn, a run's
    // question to that run's turns, so a run's prompt never answers a chat question.
    const pending =
      input.pending === null
        ? null
        : input.classifierForm === undefined
          ? input.pending
          : { ...input.pending, values: input.classifierForm.values };
    return evaluate({ message, pending });
  }

  /**
   * Where a save, an Accept or an approved resubmission lands: done, a dirty-draft or approval
   * question, or a coded refusal. A moved head (KST_PROGRAM_HEAD_CONFLICT), a stale approval (KST_CONFIRMATION_STALE) and an
   * Accept the draft's own admission refuses (`refused`) are the user's; anything else is a
   * controller fault. A refused admission of an edit to a dirty draft comes back `drafted` with its
   * diagnostics and refuses the same way; a detach it refused is discarded from the draft. A change set is done only on the
   * host's `saved`; `unchanged` for the whole set ends as an unchanged single save does, and a
   * refusal the edit path did not read by the entry it names (`refusedSave`) refuses the request as
   * a refused fill set does.
   */
  async function settleSave(
    result: SourceTargetResultV1,
    submission: Submission,
    how: SettleOptions,
    ctx: {
      readonly input: ClassifierTurnInput;
      readonly trace: Trace;
      readonly host: ClassifierHostV1;
      readonly target: SourceTargetV1;
      readonly observed: SourceTargetToolObservationV1;
      readonly finish: (
        summary: string,
        next: ClassifierTurnOutcome["next"],
        pending?: ClassifierPendingQuestion,
      ) => ClassifierTurnOutcome;
      readonly refuse: (diagnostic: ClassifierDiagnostic, summary?: string) => never;
    },
  ): Promise<ClassifierTurnOutcome> {
    const { trace, finish, refuse } = ctx;
    const { saved, catalog, interpretations } = how;
    trace.result = resultSummary(result);
    // An approved resubmission whose assessment moved: KST_CONFIRMATION_STALE says so, and a new question says why.
    const moved = how.reapproval === true ? "The assessment changed since your approval. " : "";
    /** The refusal a result's diagnostics name; `discarded`: the detach it refused left the working draft. */
    const refused = (discarded = false): never => {
      const left = discarded ? "; the unsaved detach was discarded from the working draft" : "";
      const stale =
        moved === ""
          ? undefined
          : (result.diagnostics.find((row) => row.code === "KST_CONFIRMATION_STALE") as unknown as
              | ClassifierDiagnostic
              | undefined);
      if (stale !== undefined)
        return refuse(
          stale,
          `${moved}Nothing was saved; send the request again to review the new assessment${left}`,
        );
      const diagnostic =
        "instanceMutation" in submission ||
        "assemblyMutation" in submission ||
        "nfEdit" in submission
          ? ((result.diagnostics[0] as unknown as ClassifierDiagnostic) ??
            classifierControllerFault(
              "unexpected-result",
              `the ${"instanceMutation" in submission ? "template-instance" : "nfEdit" in submission ? "element" : "assembly"} change refused without a diagnostic`,
            ))
          : submission.operation === "accept-draft"
            ? ((result.diagnostics[0] as unknown as ClassifierDiagnostic) ??
              classifierControllerFault(
                "unexpected-result",
                "the Accept was refused without a diagnostic",
              ))
            : refusedSave(result);
      return refuse(diagnostic, `${diagnostic.message}${left}`);
    };
    switch (result.status) {
      case "saved":
        return finish(how.note === undefined ? saved : `${saved}. ${how.note}`, { kind: "done" });
      case "drafted": {
        // A refused admission or save of a dirty draft keeps the draft and names why.
        if (result.diagnostics.length > 0) {
          // A detach was written into a clean draft, so it is the draft's only edit: it leaves with its
          // refusal, or no later turn could settle it. Nothing else is in the draft, and the same request makes it again.
          const held =
            submission.operation === "catalog-instance-detach" ||
            submission.operation === "catalog-assembly-detach";
          return refused(
            held &&
              (await discard(ctx.host, ctx.target, ctx.input.sessionId)).status === "discarded",
          );
        }
        if (submission.operation !== "catalog-instance-create-set" || !ctx.observed.draft.dirty) {
          return refuse(
            classifierControllerFault("unexpected-result", "a fill on a clean draft was drafted"),
          );
        }
        // The question's basis is the draft as written, so a later edit makes the Accept stale.
        const after = await ctx.host.observe(ctx.target, ctx.input.sessionId, "draft");
        return finish(
          `Written to the working draft: ${(result.templates ?? []).map(outcomeName).join(", ")}${how.review ?? ""}`,
          { kind: "pending" },
          pickQuestion(
            "The result is in your working draft with your earlier unsaved edits. Accept the draft now?",
            [
              { key: "accept", label: "Accept draft" },
              { key: "keep-editing", label: "Keep editing" },
            ],
            {
              format: PENDING_FORMAT,
              kind: "dirty-draft",
              request: ctx.input.message,
              fingerprint: basisPrint(after),
              written: true,
              draft: { ...result.draft },
              interpretations: [...interpretations],
            },
          ),
        );
      }
      case "confirmation-required": {
        const confirmation = result.confirmation;
        if (confirmation === undefined)
          return refuse(
            classifierControllerFault(
              "unexpected-result",
              "confirmation-required without an assessment",
            ),
          );
        // Rows of application data the change does not fit are the person's to answer, one choice
        // each; a yes here could not carry them. The save stays held under its operation id.
        if (confirmation.misfits !== undefined && confirmation.misfits.length > 0) {
          const listed = `${String(confirmation.misfits.length)} misfit${confirmation.misfits.length === 1 ? "" : "s"}`;
          return refuse({
            code: "KST_CONFIRMATION_STALE",
            fault: "user",
            message:
              `Nothing was saved yet: existing rows of application data do not fit this change (${listed}). ` +
              `Choose what happens to them with karst confirm ${confirmation.operationId} --choices; run it without --choices to list the options`,
            repair: { id: "reconfirm-pending-change", params: { reason: "person-only" } },
          });
        }
        if (submission.operation === "nf-edit") {
          // The edit is in no draft: its answer acts on the stored edit and needs no catalog.
          return finish(
            `${moved}The save needs approval`,
            { kind: "pending" },
            confirmQuestion(
              `${moved}Approve this change?`,
              traceText(confirmation.reasons.join("; "), 16 * 1024),
              {
                format: PENDING_FORMAT,
                kind: "element-approval",
                fingerprint: basisPrint(ctx.observed),
                nfEdit: submission.nfEdit as unknown as JsonValue,
                confirmation: {
                  assessmentId: confirmation.assessmentId,
                  reasons: [...confirmation.reasons],
                } as unknown as JsonValue,
                interpretations: [...interpretations],
                ...(how.note === undefined ? {} : { note: how.note }),
              },
            ),
          );
        }
        if (submission.operation === "application-write") {
          // One approval covers the set, which is in no draft: its answer acts on the stored set and needs no catalog.
          return finish(
            `${moved}The save needs approval`,
            { kind: "pending" },
            confirmQuestion(
              `${moved}Approve these changes?`,
              traceText(confirmation.reasons.join("; "), 16 * 1024),
              {
                format: PENDING_FORMAT,
                kind: "set-approval",
                fingerprint: basisPrint(ctx.observed),
                entries: submission.entries as unknown as JsonValue,
                confirmation: {
                  assessmentId: confirmation.assessmentId,
                  reasons: [...confirmation.reasons],
                } as unknown as JsonValue,
                interpretations: [...interpretations],
                ...(how.note === undefined ? {} : { note: how.note }),
              },
            ),
          );
        }
        if ("instanceMutation" in submission || "assemblyMutation" in submission) {
          // A detach is a marker-only edit: it is in the working draft now, and the question's basis is that draft (its answer needs no catalog).
          const held =
            submission.operation === "catalog-instance-detach" ||
            submission.operation === "catalog-assembly-detach";
          const fingerprint = held
            ? basisPrint(await ctx.host.observe(ctx.target, ctx.input.sessionId, "draft"))
            : { ...basisPrint(ctx.observed), ...(catalog === undefined ? {} : { catalog }) };
          return finish(
            `${moved}The save needs approval`,
            { kind: "pending" },
            confirmQuestion(
              `${moved}Approve this change?`,
              traceText(confirmation.reasons.join("; "), 16 * 1024),
              {
                format: PENDING_FORMAT,
                fingerprint,
                operation: submission.operation,
                ...("instanceMutation" in submission
                  ? {
                      kind: "instance-approval",
                      instanceMutation: submission.instanceMutation as unknown as JsonValue,
                    }
                  : {
                      kind: "assembly-approval",
                      assemblyMutation: submission.assemblyMutation as unknown as JsonValue,
                    }),
                confirmation: {
                  assessmentId: confirmation.assessmentId,
                  reasons: [...confirmation.reasons],
                } as unknown as JsonValue,
                interpretations: [...interpretations],
              },
            ),
          );
        }
        return finish(
          `${moved}The save needs approval`,
          { kind: "pending" },
          confirmQuestion(
            `${moved}Approve this change?`,
            traceText(confirmation.reasons.join("; "), 16 * 1024),
            {
              format: PENDING_FORMAT,
              kind: "approval",
              request: ctx.input.message,
              fingerprint: {
                ...basisPrint(ctx.observed),
                ...(submission.operation === "catalog-instance-create-set" && catalog !== undefined
                  ? { catalog }
                  : {}),
              },
              operation: submission.operation,
              confirmation: { ...confirmation } as unknown as JsonValue,
              ...(submission.operation === "catalog-instance-create-set"
                ? {
                    fills: submission.fills as unknown as JsonValue,
                    ...(submission.collection === undefined
                      ? {}
                      : { collection: submission.collection as unknown as JsonValue }),
                  }
                : {}),
              interpretations: [...interpretations],
            },
          ),
        );
      }
      case "refused":
        return refused();
      case "uncertain":
        return refuse(
          (result.diagnostics[0] as unknown as ClassifierDiagnostic | undefined) ??
            classifierControllerFault("unexpected-result", "the save is unconfirmed"),
        );
      case "unchanged":
        if (submission.operation === "catalog-instance-update")
          return finish("The template instance is unchanged", { kind: "done" });
        if (submission.operation === "catalog-assembly-update")
          return finish("The assembly is unchanged", { kind: "done" });
        if (submission.operation === "nf-edit") {
          const kind = submission.nfEdit.operations[0]?.kind;
          return finish(
            kind === "collection.field.add"
              ? COLLECTION_UNCHANGED
              : kind === "expression.replace"
                ? VALUE_UNCHANGED
                : ELEMENT_UNCHANGED,
            { kind: "done" },
          );
        }
        if (submission.operation === "application-write")
          return finish(SET_UNCHANGED, { kind: "done" });
        return refuse(
          classifierControllerFault(
            "unexpected-result",
            `${submission.operation} answered ${result.status}`,
          ),
        );
      case "discarded":
        return refuse(
          classifierControllerFault(
            "unexpected-result",
            `${submission.operation} answered ${result.status}`,
          ),
        );
    }
  }

  /**
   * The spell-checked message. Each ambiguous word is one classifier Choice; a tie keeps the word as typed.
   * Cancellation stops the turn; the classifier being unavailable skips the check (traced) and the turn goes on.
   */
  async function spellChecked(
    input: ClassifierTurnInput,
    trace: Trace,
    knownWords: readonly string[],
  ): Promise<string> {
    input.signal.throwIfAborted();
    let unavailable: string | undefined;
    const checked = await spell({
      message: input.message,
      knownWords,
      decide: async (questions) => {
        const book = new QuestionBook(options.client.configuration.maxChoiceOptions);
        const ids = questions.map((question) => {
          const criteria: Record<string, string> = Object.fromEntries(
            question.suggestions.map((suggestion, index) => [`o${index}`, suggestion]),
          );
          criteria.keep = `Keep "${question.word}" as typed`;
          return book.add("spelling", question.word, {
            type: "choice",
            criteria,
            instructions: `In the message, did the user mean one of these for "${question.word}", or is it written as intended?`,
          });
        });
        let answers: Map<string, ClassifierAnswer>;
        try {
          answers = await ask(
            book,
            ids,
            { message: input.message },
            "classifier-spelling",
            input,
            trace,
            (refusal) => {
              const detail = overBudget(book, refusal);
              throw new Ended({
                summary: detail,
                trace: boundedTrace(trace),
                next: {
                  kind: "refused",
                  diagnostic: classifierControllerFault("over-budget", detail),
                },
              });
            },
          );
        } catch (error) {
          if (error instanceof Ended && !input.signal.aborted) {
            unavailable = error.outcome.summary;
            return questions.map(() => null);
          }
          throw error;
        }
        return questions.map((question, index) => {
          const answer = answers.get(ids[index]!);
          if (answer?.type !== "choice") return null;
          const decision = decide(answer, rule);
          if ("tie" in decision) {
            trace.spelling.ties.push(traceText(question.word));
            return null;
          }
          return decision.pick === "keep"
            ? null
            : (question.suggestions[Number(decision.pick.slice(1))] ?? null);
        });
      },
    });
    input.signal.throwIfAborted();
    if (unavailable !== undefined) {
      trace.spelling.skipped = unavailable;
      return input.message;
    }
    trace.spelling.changes = checked.changes.map((change) => ({
      word: traceText(change.word),
      replacement: traceText(change.replacement),
      reason: change.reason,
    }));
    trace.spelling.asked = checked.questions.length;
    trace.spelling.failed = checked.decideFailed;
    return checked.text;
  }

  /**
   * `ids` packed into classifier requests (`packClassifierRequests`). Questions of one batch share one state and
   * none is built from another's answer, so splitting changes no answer.
   */
  function modelState(state: unknown, input: ClassifierTurnInput): unknown {
    const context = input.generation?.mountContext;
    if (context === undefined) return state;
    return { ...(isRecord(state) ? state : { request: state }), mount_context: context };
  }

  /**
   * `questions` packed beside `state`, and the state they are sent with. The round-1 overview
   * (`application`) never takes room a question needs: a
   * batch that does not fit beside it, or would take more requests with it, is sent without it.
   */
  function packWith(
    state: unknown,
    questions: readonly (readonly [string, ClassifierQuestion])[],
    input: ClassifierTurnInput,
  ): { readonly chunks: readonly string[][]; readonly state: unknown } | ClassifierPackRefusal {
    const packed = packClassifierRequests(
      options.client.configuration,
      modelState(state, input),
      questions,
    );
    const bare = withoutOverview(state);
    if (bare === state) return "chunks" in packed ? { chunks: packed.chunks, state } : packed;
    // The overview rides only where it costs no request: never an unfit batch, never one more chunk.
    const without = packClassifierRequests(
      options.client.configuration,
      modelState(bare, input),
      questions,
    );
    if (!("chunks" in without))
      return "chunks" in packed ? { chunks: packed.chunks, state } : packed;
    return "chunks" in packed && packed.chunks.length <= without.chunks.length
      ? { chunks: packed.chunks, state }
      : { chunks: without.chunks, state: bare };
  }

  function pack(
    book: QuestionBook,
    ids: readonly string[],
    state: unknown,
    input: ClassifierTurnInput,
  ) {
    return packWith(
      state,
      ids.map((id) => [id, book.entries.get(id)!.question] as const),
      input,
    );
  }

  /** Answers of `ids`, in as many requests as `pack` needs; `unfit` ends the turn when they cannot be packed. */
  async function ask(
    book: QuestionBook,
    ids: readonly string[],
    state: unknown,
    purpose: string,
    input: ClassifierTurnInput,
    trace: Trace,
    unfit: (refusal: ClassifierPackRefusal) => never,
  ): Promise<Map<string, ClassifierAnswer>> {
    const packed = pack(book, ids, state, input);
    if ("unfit" in packed) return unfit(packed);
    return send(book, packed.chunks, packed.state, purpose, input, trace);
  }

  /** One classifier request per chunk, in order; several are traced as `<purpose>-1`, `<purpose>-2`, .... */
  async function send(
    book: QuestionBook,
    chunks: readonly (readonly string[])[],
    state: unknown,
    purpose: string,
    input: ClassifierTurnInput,
    trace: Trace,
  ): Promise<Map<string, ClassifierAnswer>> {
    const answers = new Map<string, ClassifierAnswer>();
    state = modelState(state, input);
    for (const [index, ids] of chunks.entries()) {
      input.signal.throwIfAborted();
      const named = chunks.length === 1 ? purpose : `${purpose}-${index + 1}`;
      const questions: Record<string, ClassifierQuestion> = Object.fromEntries(
        ids.map((id) => [id, book.entries.get(id)!.question]),
      );
      const estimatedTokens = estimateClassifierTokens(JSON.stringify({ state, questions }));
      const answered = await options.client.ask({
        purpose: named,
        state,
        questions,
        signal: input.signal,
      });
      trace.requests.push({
        purpose: named,
        questions: ids.length,
        estimatedTokens,
        usage: (answered.usage === undefined ? null : { ...answered.usage }) as JsonValue,
      });
      if (!answered.ok) {
        input.signal.throwIfAborted();
        throw new Ended({
          summary: answered.message,
          trace: boundedTrace({ ...trace, outcome: "refused" }),
          next: {
            kind: "refused",
            diagnostic: classifierUnavailableDiagnostic(answered.reason, answered.message),
          },
        });
      }
      for (const [id, answer] of Object.entries(answered.answers)) answers.set(id, answer);
    }
    return answers;
  }

  /**
   * Where the fills render: a new program's synthesized entry; else an exported function component
   * of the program's modules (its default export or a named export) that no template instance owns,
   * chosen by the classifier when there are several (round 2). An instance's root is exported from
   * its own module, but inserting into it would make the instance diverge. A tie is never resolved
   * here; the caller routes it like any other.
   *
   * On a project, component placement whose every component would not fit one Choice first asks the
   * scope round and offers the closure's components.
   * `request` is the turn's request (`message`), the same in every replay of it, and the turn's
   * catalog, whose `ownedDeclarations` names every instance's root and members.
   */
  async function placement(
    observed: SourceTargetToolObservationV1,
    input: ClassifierTurnInput,
    state: unknown,
    trace: Trace,
    book: QuestionBook,
    answers: Map<string, ClassifierAnswer>,
    used: Set<string>,
    recall: (ids: Iterable<string>) => void,
    unfit: (refusal: ClassifierPackRefusal) => never,
    request: {
      readonly graph: () => Promise<ClassifierGraphRead>;
      readonly message: string;
      readonly catalog: Pick<ClassifierCatalogPort, "ownedDeclarations">;
    },
    replay?: ClassifierDecision,
    placementKind: "component" | "route" = "component",
  ): Promise<Placement> {
    if (input.target.kind === "project") {
      const port = options.resolveTarget ?? createResolveTargetPortV1({ client: options.client });
      // A recorded placement is its address handle; otherwise the turn's request, as the overflow check and
      // the scope round read it: on a replay, never the reply that resumed it.
      const resolve = (components?: readonly SourceComponentRefV1[]) =>
        port({
          observation: observed,
          request: {
            description: typeof replay === "string" ? replay : request.message,
            kind: placementKind,
          },
          ...(components === undefined ? {} : { components }),
          signal: input.signal,
        }).catch((error) => {
          if (
            !isRecord(error) ||
            typeof error.code !== "string" ||
            typeof error.message !== "string" ||
            (error.fault !== "user" && error.fault !== "system") ||
            !isRecord(error.repair)
          )
            throw error;
          const diagnostic = {
            code: error.code,
            message: error.message,
            fault: error.fault,
            repair: error.repair,
          } as ClassifierDiagnostic;
          throw new Ended({
            summary: error.message,
            trace: boundedTrace({ ...trace, outcome: "refused" }),
            next: { kind: "refused", diagnostic },
          });
        });
      // A placed template instance's root and members are never placement candidates: inserting into
      // them would make the instance diverge. The roster lists every module-scope component, so the
      // instance-owned ones are dropped here; a catalog without instance reads knows none.
      let allowed: readonly SourceComponentRefV1[] | undefined;
      if (placementKind === "component" && request.catalog.ownedDeclarations !== undefined) {
        const owned = await request.catalog.ownedDeclarations();
        if ("refused" in owned)
          throw new Ended({
            summary: "No placement",
            trace: boundedTrace({ ...trace, outcome: "refused" }),
            next: { kind: "refused", diagnostic: catalogRefused(owned) },
          });
        if (owned.length > 0) {
          const ownedKeys = new Set(owned.map((row) => JSON.stringify([row.path, row.name])));
          try {
            allowed = sourceTargetFactsV1(observed, "resolve_target")
              .components.filter((row) => !ownedKeys.has(JSON.stringify([row.path, row.name])))
              .map((row): SourceComponentRefV1 => ({
                kind: "component",
                path: row.path,
                name: row.name,
              }));
          } catch {
            // Facts the roster cannot give refuse in the resolver below, with its coded diagnostic.
          }
        }
      }
      const scoped =
        placementKind === "component"
          ? await placementScope(
              observed,
              input,
              state,
              trace,
              book,
              answers,
              used,
              recall,
              unfit,
              request,
              allowed,
            )
          : undefined;
      let resolved = await resolve(scoped ?? allowed);
      // A narrowed "none" is none of the scope's components, so it reruns over every component; the
      // full list did not fit one Choice, so that refuses KST_RESOLVE_TARGET_TOO_MANY_OPTIONS as before the scope.
      if (scoped !== undefined && resolved.outcome === "none-fits") {
        scopeWidened(trace.scope!, "none");
        resolved = await resolve(allowed);
      }
      if (resolved.outcome === "none-fits") {
        // A page takes a new route; a part that is not a page has nowhere to render.
        if (placementKind === "component")
          return { unplaced: classifierControllerFault("no-placement", "no component fits") };
        trace.placement = { kind: "route" };
        return { placement: { kind: "route", path: "src/template.tsx" } };
      }
      const matches = resolved.matches;
      const into = (index: number): Placement => {
        const chosen = matches[index]!;
        if (placementKind === "route" && chosen.kind === "route" && "fullPath" in chosen.address) {
          trace.placement = { kind: "route", path: chosen.address.fullPath };
          return { placement: { kind: "route", path: "src/template.tsx", parent: chosen.address } };
        }
        if (
          chosen.kind !== "component" ||
          chosen.component === undefined ||
          !("rosterId" in chosen.address)
        ) {
          throw new Ended({
            summary: "No placement",
            trace: boundedTrace({ ...trace, outcome: "refused" }),
            next: {
              kind: "refused",
              diagnostic: classifierControllerFault(
                "no-placement",
                "resolve_target did not return a component address",
              ),
            },
          });
        }
        trace.placement = {
          kind: "component",
          path: chosen.module.path,
          name: chosen.component?.name ?? chosen.label,
        };
        return {
          placement: { kind: "jsx", parent: chosen.component, placement: { kind: "last" } },
        };
      };
      if (resolved.outcome === "resolved") return into(0);
      const keys = matches.map((match) => {
        if (placementKind === "route" && "fullPath" in match.address)
          return JSON.stringify(match.address);
        if (!("rosterId" in match.address))
          throw new TypeError("Component placement requires an authored-site address");
        return formatAuthoredSiteHandle(match.address);
      });
      const labels = Object.fromEntries(matches.map((match, index) => [keys[index]!, match.label]));
      const placementId = placementKind === "route" ? PAGE_PLACEMENT_ID : PLACEMENT_ID;
      const id = book.entries.has(placementId)
        ? placementId
        : book.addAs(
            placementId,
            "placement",
            "placement",
            {
              type: "choice",
              criteria: labels,
              instructions:
                placementKind === "route"
                  ? "Which resolved route should contain the requested page?"
                  : "Which resolved component should hold the requested content?",
            },
            labels,
          );
      recall([id]);
      const answer = answers.get(id);
      if (answer?.type === "choice") {
        used.add(id);
        const decision = decide(answer, rule);
        if ("pick" in decision) {
          const index = keys.indexOf(decision.pick);
          if (index < 0)
            throw new TypeError("Placement choice is absent from its authenticated candidates");
          return into(index);
        }
      }
      return {
        problem: {
          kind: "tie",
          question: id,
          label: "placement",
          required: true,
          options: Object.entries(labels).map(([key, label]) => ({ key, label })),
        },
      };
    }
    const exportedComponents = observed.files.flatMap((file) =>
      [...file.source.matchAll(PLACEMENT_COMPONENT)].map((match) => ({
        path: file.path,
        name: match[1]!,
      })),
    );
    // A catalog without instance reads (no `ownedDeclarations`) knows no instance to exclude.
    const owned =
      exportedComponents.length === 0 || request.catalog.ownedDeclarations === undefined
        ? []
        : await request.catalog.ownedDeclarations();
    if ("refused" in owned)
      throw new Ended({
        summary: "No placement",
        trace: boundedTrace({ ...trace, outcome: "refused" }),
        next: { kind: "refused", diagnostic: catalogRefused(owned) },
      });
    const ownedKeys = new Set(owned.map((row) => JSON.stringify([row.path, row.name])));
    const candidates = exportedComponents.filter(
      (candidate) => !ownedKeys.has(JSON.stringify([candidate.path, candidate.name])),
    );
    const into = (chosen: { path: string; name: string }): Placement => {
      trace.placement = {
        kind: "component",
        path: traceText(chosen.path),
        name: traceText(chosen.name),
      };
      return {
        placement: {
          kind: "jsx",
          parent: { kind: "component", path: chosen.path, name: chosen.name },
          placement: { kind: "last" },
        } as SourceTargetTemplatePlacementV1,
      };
    };
    if (candidates.length === 0) {
      if (observed.basis.kind === "program" && observed.basis.intent === "create") {
        trace.placement = { kind: "entry" };
        return {
          placement: programEntryPlacementV1(
            input.target.kind === "program" ? input.target.programId : "",
          ),
        };
      }
      throw new Ended({
        summary: "No placement",
        trace: boundedTrace({ ...trace, outcome: "refused" }),
        next: {
          kind: "refused",
          diagnostic: classifierControllerFault(
            "no-placement",
            "the program has no exported function component to render into",
          ),
        },
      });
    }
    if (candidates.length === 1) return into(candidates[0]!);
    // Named in the turn's book, so a resumed placement tie finds its answer.
    const labels = Object.fromEntries(
      candidates.map((candidate, index) => [`o${index}`, `${candidate.name} in ${candidate.path}`]),
    );
    const id = book.entries.has(PLACEMENT_ID)
      ? PLACEMENT_ID
      : book.addAs(
          PLACEMENT_ID,
          "placement",
          "placement",
          {
            type: "choice",
            criteria: labels,
            instructions:
              "Which component of the program should render what the latest request asks for?",
          },
          labels,
        );
    recall([id]);
    if (!answers.has(id))
      for (const [key, value] of await ask(
        book,
        [id],
        state,
        "classifier-round-2-placement",
        input,
        trace,
        unfit,
      ))
        answers.set(key, value);
    const answer = answers.get(id);
    used.add(id);
    if (answer?.type !== "choice") {
      throw new Ended({
        summary: "No placement",
        trace: boundedTrace({ ...trace, outcome: "refused" }),
        next: {
          kind: "refused",
          diagnostic: classifierControllerFault(
            "invalid-answer",
            "the classifier gave no placement",
          ),
        },
      });
    }
    const decision = decide(answer, rule);
    if ("tie" in decision) {
      const problem = {
        kind: "tie" as const,
        question: id,
        label: "placement",
        required: true,
        options: decision.tie.map((key) => ({ key, label: labels[key] ?? key })),
      };
      trace.problems.push(problemRow(problem));
      return { problem };
    }
    return into(candidates[Number(decision.pick.slice(1))] ?? candidates[0]!);
  }

  /**
   * The components a project's component placement offers: undefined, every component, while they
   * all fit one Choice; else the components of the scope round's closure. The scope questions are
   * their own request, recalled on a replay at the same basis, so the narrowed list is the same. A
   * graph read without a round, a closure that widens or holds no component offers every component,
   * which refuses KST_RESOLVE_TARGET_TOO_MANY_OPTIONS; the trace says why.
   */
  async function placementScope(
    observed: SourceTargetToolObservationV1,
    input: ClassifierTurnInput,
    state: unknown,
    trace: Trace,
    book: QuestionBook,
    answers: Map<string, ClassifierAnswer>,
    used: Set<string>,
    recall: (ids: Iterable<string>) => void,
    unfit: (refusal: ClassifierPackRefusal) => never,
    request: { readonly graph: () => Promise<ClassifierGraphRead>; readonly message: string },
    allowed?: readonly SourceComponentRefV1[],
  ): Promise<readonly SourceComponentRefV1[] | undefined> {
    if (
      !resolveTargetOverflowsV1({
        observation: observed,
        request: { description: request.message, kind: "component" },
        limits: options.client.configuration,
        ...(allowed === undefined ? {} : { components: allowed }),
      })
    )
      return undefined;
    // The scope questions are their own request: the round is skipped when they would not make one.
    const fits = (questions: readonly (readonly [string, ClassifierQuestion])[]): boolean => {
      const packed = packWith(state, questions, input);
      return "chunks" in packed && packed.chunks.length === 1;
    };
    const read = await readClassifierScope({
      target: input.target,
      message: request.message,
      book,
      graph: request.graph,
      fits,
    });
    setScopeTrace(trace, read.trace);
    const { round } = read;
    if (round === undefined) return undefined;
    const ids = round.nodes.map((node) => node.question);
    recall(ids);
    const unasked = ids.filter((id) => !answers.has(id));
    if (unasked.length > 0)
      for (const [key, value] of await ask(
        book,
        unasked,
        state,
        "classifier-placement-scope",
        input,
        trace,
        unfit,
      ))
        answers.set(key, value);
    for (const id of ids) used.add(id);
    if (ids.some((id) => answers.get(id)?.type !== "noul")) {
      throw new Ended({
        summary: "No placement",
        trace: boundedTrace({ ...trace, outcome: "refused" }),
        next: {
          kind: "refused",
          diagnostic: classifierControllerFault(
            "invalid-answer",
            "the classifier gave no answer for a scope question",
          ),
        },
      });
    }
    const shown = trace.scope!;
    const closure = classifierScopeClosureV1(round.index, scopeYes(round, answers, rule, shown));
    if (closure.kind === "widen") return scopeWidened(shown, closure.reason, closure.node);
    shown.closure = closure.nodes.size;
    // A component, screen or shell of the closure is a component its module declares under its name.
    const components = [...closure.nodes].flatMap((id): SourceComponentRefV1[] => {
      const kind = round.index.row(id)?.kind;
      const parts = parseApplicationNodeIdV1(id);
      const path = parts?.form === "decl" ? round.index.graph.modules[parts.stem] : undefined;
      return (kind === "component" || kind === "screen" || kind === "shell") &&
        parts?.form === "decl" &&
        path !== undefined
        ? [{ kind: "component", path, name: parts.name }]
        : [];
    });
    const kept =
      allowed === undefined
        ? components
        : components.filter((ref) =>
            allowed.some((row) => row.path === ref.path && row.name === ref.name),
          );
    if (kept.length === 0) return scopeWidened(shown, "no-candidate");
    return kept;
  }

  function contextFor(sessionId: string): ToolInvocationContextV1 {
    return {
      revision: 1,
      transport: "program-direct",
      invocationId: mintInvocationId(),
      attachment: { revision: 1, client: "pi", key: sessionId },
    };
  }

  async function mutate(
    host: ClassifierHostV1,
    target: SourceTargetV1,
    sessionId: string,
    fills: readonly SourceTargetTemplateSetEntryV1[],
    how: { readonly draftOnly?: true; readonly confirmation?: Confirmation },
  ): Promise<SourceTargetResultV1> {
    return host.mutate(target, {
      context: contextFor(sessionId),
      operation: "catalog-instance-create-set",
      templateFills: fills,
      ...(how.draftOnly === true ? { draftOnly: true } : {}),
      ...(how.confirmation === undefined ? {} : { confirmation: how.confirmation }),
    });
  }

  /** A template instance's update or detach keeps the same attachment, basis and approval lifecycle as every source save. */
  async function mutateInstance(
    host: ClassifierHostV1,
    target: SourceTargetV1,
    sessionId: string,
    mutation: InstanceMutation,
    confirmation?: Confirmation,
    basis?: SourceTargetResultV1["basis"],
    operation: "catalog-instance-update" | "catalog-instance-detach" = "catalog-instance-update",
  ): Promise<SourceTargetResultV1> {
    const { id, ...changes } = mutation;
    return host.mutate(target, {
      context: contextFor(sessionId),
      operation,
      instanceId: id,
      ...(basis === undefined ? {} : { basis }),
      ...(operation === "catalog-instance-update" ? { catalogChanges: changes } : {}),
      ...(confirmation === undefined ? {} : { confirmation }),
    });
  }

  /** One element's edit (`nf-edit`): saved or refused against `basis`, never drafted. A confirmation makes it a new invocation. */
  async function mutateElement(
    host: ClassifierHostV1,
    target: SourceTargetV1,
    sessionId: string,
    nfEdit: SourceTargetNfEditV1,
    confirmation: Confirmation | undefined,
    basis: SourceTargetResultV1["basis"],
  ): Promise<SourceTargetResultV1> {
    return host.mutate(target, {
      context: contextFor(sessionId),
      operation: "nf-edit",
      nfEdit,
      basis,
      ...(confirmation === undefined ? {} : { confirmation }),
    });
  }

  /** The changes of several things as one `application_write` batch: saved as one revision or refused against `basis`, never drafted. A confirmation makes it a new invocation. */
  async function mutateSet(
    host: ClassifierHostV1,
    target: SourceTargetV1,
    sessionId: string,
    entries: readonly SetEntry[],
    confirmation: Confirmation | undefined,
    basis: SourceTargetResultV1["basis"],
  ): Promise<SourceTargetResultV1> {
    return host.mutate(target, {
      context: contextFor(sessionId),
      operation: "application-write",
      applicationWrite: { operations: entries },
      basis,
      ...(confirmation === undefined ? {} : { confirmation }),
    });
  }

  /** Recipe expansions and the creates beside them as one `application-draft` batch: written into the clean working draft, never saved. */
  async function mutateRecipes(
    host: ClassifierHostV1,
    target: SourceTargetV1,
    sessionId: string,
    entries: readonly (
      | ApplicationRecipeExpandV1
      | ApplicationInstanceCreateV1<never>
      | ApplicationAssemblyCreateV1<never>
    )[],
  ): Promise<SourceTargetResultV1> {
    return host.mutate(target, {
      context: contextFor(sessionId),
      operation: "application-draft",
      applicationWrite: { operations: entries },
    });
  }

  /** An assembly's update or detach, addressed by the assembly's own id. */
  async function mutateAssembly(
    host: ClassifierHostV1,
    target: SourceTargetV1,
    sessionId: string,
    mutation: AssemblyMutation,
    confirmation?: Confirmation,
    basis?: SourceTargetResultV1["basis"],
    operation: "catalog-assembly-update" | "catalog-assembly-detach" = "catalog-assembly-update",
  ): Promise<SourceTargetResultV1> {
    const { id, ...changes } = mutation;
    return host.mutate(target, {
      context: contextFor(sessionId),
      operation,
      assemblyId: id,
      ...(basis === undefined ? {} : { basis }),
      ...(operation === "catalog-assembly-update" ? { catalogChanges: changes } : {}),
      ...(confirmation === undefined ? {} : { confirmation }),
    });
  }

  /** The conversation's `discard-draft`, as Pi's `discard_draft`. */
  async function discard(
    host: ClassifierHostV1,
    target: SourceTargetV1,
    sessionId: string,
  ): Promise<SourceTargetResultV1> {
    return host.mutate(target, { context: contextFor(sessionId), operation: "discard-draft" });
  }

  /** The conversation's `accept-draft`, as Pi's `accept_draft` (normal admission of the whole draft). */
  async function accept(
    host: ClassifierHostV1,
    target: SourceTargetV1,
    sessionId: string,
    confirmation?: Confirmation,
  ): Promise<SourceTargetResultV1> {
    return host.mutate(target, {
      context: contextFor(sessionId),
      operation: "accept-draft",
      ...(confirmation === undefined ? {} : { confirmation }),
    });
  }
}

type SourceTargetTemplateChildV1 = {
  readonly key?: string;
  readonly template: SourceTargetTemplateRefV1;
  readonly fills: SourceTargetTemplateFillsV1;
};
/** `items` with a new `c:` key on every child, at any depth, that has none: an update names each child by key. Keys avoid every key in `fills`. */
function withChildKeysV1(
  items: readonly SourceTargetTemplateChildV1[],
  fills: SourceTargetTemplateFillsV1,
): SourceTargetTemplateChildV1[] {
  const used = new Set(
    JSON.stringify(fills)
      .match(/"c:[a-z0-9]+"/gu)
      ?.map((key) => key.slice(1, -1)) ?? [],
  );
  let next = 1;
  const mint = (): string => {
    while (used.has(`c:new${next}`)) next += 1;
    used.add(`c:new${next}`);
    return `c:new${next}`;
  };
  const child = (item: SourceTargetTemplateChildV1): SourceTargetTemplateChildV1 => ({
    ...item,
    key: item.key ?? mint(),
    fills: keyed(item.fills),
  });
  const keyed = (own: SourceTargetTemplateFillsV1): SourceTargetTemplateFillsV1 =>
    Object.fromEntries(
      Object.entries(own).map(([slot, value]) => [
        slot,
        value.kind === "child-template"
          ? { ...value, ...child(value) }
          : value.kind === "child-list"
            ? { ...value, items: value.items.map(child) }
            : value,
      ]),
    );
  return items.map(child);
}
/** The recorded value at `path` (as `withInstanceSlotValueV1` takes it), or undefined when a node on the way is not recorded. */
function instanceSlotValueV1(
  fills: SourceTargetTemplateFillsV1,
  path: readonly (string | number)[],
): SourceTargetTemplateFillValueV1 | undefined {
  let at: unknown = fills;
  for (const key of path)
    at =
      isRecord(at) || Array.isArray(at) ? (at as Record<string | number, unknown>)[key] : undefined;
  return at as SourceTargetTemplateFillValueV1 | undefined;
}
/**
 * The catalog component an element renders as, by its catalog name, read from the module's NF:
 * the value its `as` attribute names (`<DropdownMenuTrigger as={Button}>`), else the value its
 * component tag names at the element (`<Action>` of `import { Button as Action }`), once imports,
 * import aliases, project re-exports and `const` aliases are followed (`resolveValueV1`,
 * `resolveBindingV1`), when that is an export of `karst/catalog`. A string (`as="a"`), a project
 * or router component (`as={Link}`, `<Fancy>`), a read (`as={props.as}`) and a call
 * (`const B = withX(Button)`) name none, and an `as` naming none leaves the tag's. An alias chain
 * past the resolver's depth names none. `cache` is one turn's.
 */
export function elementCatalogComponentV1(
  modules: ReadonlyMap<string, SourceFactsV1["modules"][number]>,
  row: SourceFactsV1["rows"][number] | undefined,
  cache: ResolutionCacheV1,
): string | undefined {
  const module = row && modules.get(row.coverage.path);
  if (module === undefined || row === undefined || row.row.kind !== "element") return undefined;
  const nf = module.file.nf;
  const occurrence = row.row.occurrencePath.map((step) => step.index);
  const node = nodeAtPath(nf, occurrence);
  if (node === undefined || !Element.is(node)) return undefined;
  const project = { moduleAt: (path: string) => modules.get(path)?.file.nf };
  const catalogOf = (value: ResolvedValueV1): string | undefined =>
    value.kind === "package-export" && value.package === "karst/catalog" ? value.export : undefined;
  try {
    const at = Element.attrs(node).findIndex((attr) => Attr.is(attr) && Attr.name(attr) === "as");
    const named =
      at < 0
        ? undefined
        : catalogOf(
            resolveValueV1(
              project,
              module.path,
              [...occurrence, Element.slots.attrList, at, Attr.slots.value],
              { cache },
            ).value,
          );
    if (named !== undefined || row.row.head.kind !== "component") return named;
    let bindings = cache.bindings.get(nf);
    if (bindings === undefined) cache.bindings.set(nf, (bindings = moduleBindingsV1(nf)));
    const binding = scopeChainAtV1(nf, occurrence, bindings, cache.scopes).lookup(
      Element.tag(node),
    );
    return binding === undefined
      ? undefined
      : catalogOf(resolveBindingV1(project, module.path, binding, { cache }).value);
  } catch (error) {
    if (error instanceof ValueResolutionDepthError) return undefined;
    throw error;
  }
}

/** The over-budget detail: the state, when it leaves room for no question, or the one question that fits no request alone. */
function overBudget(book: QuestionBook, refusal: ClassifierPackRefusal): string {
  return refusal.unfit === "state"
    ? `the request state is about ${refusal.stateTokens} tokens and leaves no question room within the classifier's limits`
    : `the question ${traceText(book.entries.get(refusal.id)!.label, TRACE_LABEL_MAX_CHARS)} does not fit a classifier request alone`;
}

/**
 * A held history-sourced start (KST_STARTUP_UPGRADE_HELD `sourceMode: "history"`): its agent
 * repairs it in the working draft, so `classifier-then-agent` hands the request on (`[HUMAN]`
 * 2026-11-28). A held folder start refuses on every route: the person repairs the folder.
 */
function heldHistoryStart(diagnostic: ClassifierDiagnostic): boolean {
  return (
    diagnostic.code === "KST_STARTUP_UPGRADE_HELD" &&
    diagnostic.repair.params.sourceMode === "history"
  );
}

function catalogRefused(refusal: ClassifierCatalogRefusal): ClassifierDiagnostic {
  // A head that moved between the observation and the catalog read is the user's (reread), as for a
  // save; so is an ephemeral target that ended meanwhile (KST_PROGRAM_ENDED), and a held start
  // (KST_STARTUP_UPGRADE_HELD), whose writes all refuse with its hold row.
  const moved = refusal.refused.find(
    (row) =>
      (row.code === "KST_PROGRAM_HEAD_CONFLICT" ||
        row.code === "KST_SOURCE_TARGET_STALE" ||
        row.code === "KST_PROGRAM_ENDED" ||
        row.code === "KST_STARTUP_UPGRADE_HELD") &&
      row.diagnostic !== undefined,
  );
  if (moved !== undefined) return moved.diagnostic as ClassifierDiagnostic;
  return classifierControllerFault(
    "catalog-unavailable",
    refusal.refused.map((row) => `${row.code} ${row.message}`).join("; ") || "the catalog refused",
  );
}

/**
 * A refused fill set: a moved head (KST_PROGRAM_HEAD_CONFLICT), a stale approval (KST_CONFIRMATION_STALE) or an ended ephemeral
 * target (KST_PROGRAM_ENDED) is the user's; anything else is a fault.
 */
/**
 * A refused save's diagnostic: the first user-class refusal unchanged (its code and typed repair:
 * a moved head, a stale approval, a page route collision), else KST_CLASSIFIER_CONTROLLER_FAILED for a system refusal.
 */
function refusedSave(result: SourceTargetResultV1): ClassifierDiagnostic {
  const user = result.diagnostics.find((row) => row.fault === "user");
  if (user !== undefined) return user as unknown as ClassifierDiagnostic;
  return classifierControllerFault(
    "preparation-refused",
    diagnosticLines(result) || "the fill set was refused",
  );
}

/** KST_PROGRAM_HEAD_CONFLICT as the source target reports a moved head: the user's to resolve (reread), never a controller fault. */
function staleHead(programId: string, currentHead: string | null): ClassifierDiagnostic {
  return Object.freeze({
    code: "KST_PROGRAM_HEAD_CONFLICT",
    fault: "user",
    message: "The target head moved; reread and repair without overwriting the successor",
    repair: Object.freeze({
      id: "refresh-program-head",
      params: Object.freeze({ reason: "stale-head", programId, currentHead }),
    }),
  }) as ClassifierDiagnostic;
}

function diagnosticLines(result: SourceTargetResultV1): string {
  return result.diagnostics.map((row) => `${row.code} ${row.message}`).join("; ");
}

/** What an outcome names: a created template instance's declaration, or a created assembly with its record's module and its created parts. */
function outcomeName(row: SourceTargetTemplateOutcomeV1): string {
  return "name" in row
    ? row.name
    : `assembly ${row.assembly.id} in ${row.assembly.path}: ${row.parts.flatMap((part) => ("name" in part ? [part.name] : [])).join(", ")}`;
}

function resultSummary(result: SourceTargetResultV1): JsonValue {
  return {
    status: result.status,
    templates: (result.templates ?? []).map((row) => ({
      name: traceText(outcomeName(row)),
      covered: row.covered,
    })),
    diagnostics: result.diagnostics.map((row) => row.code),
    draft: {
      generation: result.draft.generation,
      dirty: result.draft.dirty,
      invalidated: result.draft.invalidated,
    },
  } as JsonValue;
}

/** A pending question as a handoff says it: its text, and a pick's options in the order they were shown, so a reply such as "the second one" can be read. */
function askedOf(pending: ClassifierPendingQuestion): string {
  return pending.form.kind !== "pick"
    ? pending.question
    : [
        pending.question,
        ...pending.form.options.map((option, index) => `${index + 1}. ${option.label}`),
      ].join("\n");
}

/** The inputs of a handoff packet. */
export interface ClassifierHandoffPacketInput {
  readonly original: string;
  /** What the user typed in reply to a question classifier asked about the request (`asked`: the question and what it offered), when the turn resumes that question. */
  readonly reply?: { readonly asked: string; readonly text: string };
  /** `linesOf` in the controller: "build …" lines, each followed by its indented slot choices. */
  readonly interpretations: readonly string[];
  readonly reason: string;
  readonly target: SourceTargetV1;
  /** Null when the controller did not observe it (a repair is handed off unread). */
  readonly basis: SourceTargetResultV1["basis"] | null;
  /** The working draft after the classifier's write; null when unobserved. */
  readonly draft: { readonly dirty: boolean } | null;
  readonly wrote: boolean;
  /** A written recipe expansion: the modules it wrote, and the pages it added that no navigation links. */
  readonly written?: {
    readonly modules: readonly string[];
    readonly unlinked: readonly UnlinkedPage[];
  };
  /** Why a built part was not written to the draft. */
  readonly notWritten?: string;
  /** A generation run's instructions to Pi (the prompt, or the repair or retry instructions). */
  readonly instructions?: string;
  /** A generation run's last line (`ClassifierGenerationRun.runLine`): the packet ends with it. */
  readonly runLine?: string;
}

/** A static page a write added that no navigation links, and why. */
export interface UnlinkedPage {
  readonly path: string;
  readonly reason: ApplicationUnlinkedReasonV1;
}
/** Why no navigation links a page, as the chat names it, with the modules that hold the cause. */
function unlinkedCause(reason: ApplicationUnlinkedReasonV1): string {
  if (reason.kind === "none") return "the app has no navigation";
  const modules = `(${reason.modules.join(", ")})`;
  switch (reason.kind) {
    case "several":
      // The modules hold the navigations; one module may hold two, so no count is named.
      return `several navigations ${modules}`;
    case "conditional":
      return `its links are shown conditionally ${modules}`;
    case "computed":
      return `its links are computed ${modules}`;
    case "text":
      return `its links sit in running text ${modules}`;
    case "menu":
      return `its layout menu can't be edited ${modules}`;
  }
}
/**
 * "No navigation links" with the pages and why: one cause after all the paths when they share it,
 * else a clause per path joined by "; ".
 */
export function unlinkedPagesText(pages: readonly UnlinkedPage[]): string {
  const causes = pages.map((page) => unlinkedCause(page.reason));
  return `No navigation links ${
    new Set(causes).size === 1
      ? `${pages.map((page) => page.path).join(", ")}: ${causes[0]}`
      : pages.map((page, index) => `${page.path}: ${causes[index]}`).join("; ")
  }`;
}
/**
 * A handoff to Pi. Its turn is draft-only exactly when the classifier left changes in the working
 * draft (it wrote its built part); otherwise Pi's turn runs as on the `agent` route and the packet
 * states no draft-only rule. Unsaved edits the classifier did not make keep their own rule: Pi's
 * `application_write` refuses KST_WORKING_DRAFT_PENDING on a dirty draft.
 */
export function handoffNext(
  input: ClassifierHandoffPacketInput,
): Extract<ClassifierTurnOutcome["next"], { kind: "handoff" }> {
  const draftOnly = input.wrote;
  return { kind: "handoff", prompt: handoffPacket(input, draftOnly), draftOnly };
}

/**
 * The prompt Pi receives (prompt source, reviewed as rendered text): the original request
 * verbatim, the classifier's choices labelled as interpretations, what is left and why, the basis and draft
 * state, and, when `draftOnly`, the draft-only rule of the turn it starts (`classifier/draft-only.ts`).
 */
function handoffPacket(input: ClassifierHandoffPacketInput, draftOnly: boolean): string {
  const program =
    input.target.kind === "project"
      ? `Project${input.basis?.kind === "project" ? ` at revision ${input.basis.snapshot.accepted.acceptedRevisionId}` : ""}`
      : input.basis === null
        ? `program ${input.target.programId}`
        : input.basis.kind === "program" && input.basis.intent === "update"
          ? `program ${input.target.programId} at head ${input.basis.head}`
          : `program ${input.target.programId}, not created yet (accept_draft creates it)`;
  const draft =
    input.draft === null
      ? ""
      : input.draft.dirty
        ? "; the working draft has unsaved edits"
        : "; the working draft is clean";
  /** A fenced block that no backtick run in `text` can close. */
  const fenced = (text: string): string[] => {
    const fence = "`".repeat(
      Math.max(3, ...[...text.matchAll(/`+/gu)].map((run) => run[0].length + 1)),
    );
    return [fence, text, fence];
  };
  return [
    "The classifier controller started this request and hands the rest to you.",
    "",
    "Original request (verbatim):",
    ...fenced(input.original),
    ...(input.reply === undefined
      ? []
      : [
          "",
          "The classifier asked the user about this request:",
          ...fenced(input.reply.asked),
          "The user's reply to that question (verbatim):",
          ...fenced(input.reply.text),
        ]),
    ...(input.instructions === undefined || input.instructions === input.original
      ? []
      : ["", "Run instructions:", ...fenced(input.instructions)]),
    "",
    "The classifier's interpretations (its choices, not the user's words; revise them if the request means otherwise). Each names a catalog template, blueprint or recipe, built with the catalog tools (a recipe with an application_write recipe.expand entry); none is a program:",
    ...(input.interpretations.length === 0
      ? ["(none)"]
      : input.interpretations.map((line) =>
          line.startsWith("  ") ? `  - ${line.trimStart()}` : `- ${line}`,
        )),
    "",
    `Left to you (why the classifier stopped): ${input.reason}`,
    `Basis: ${program}${draft}.`,
    input.wrote
      ? [
          "The classifier's built part is in the working draft, not saved.",
          ...(input.written === undefined || input.written.modules.length === 0
            ? []
            : [` Its recipe expansion wrote ${input.written.modules.join(", ")}.`]),
          ...(input.written === undefined || input.written.unlinked.length === 0
            ? []
            : [` ${unlinkedPagesText(input.written.unlinked)}; link them.`]),
        ].join("")
      : input.notWritten === undefined
        ? "The classifier wrote nothing to the working draft."
        : `The classifier wrote nothing to the working draft: ${input.notWritten}.`,
    ...(draftOnly
      ? [
          "",
          "This turn is draft-only: your edits, including one application_write create without area, rebind, remove or detach, go to the working draft and save nothing (status drafted; " +
            "an edit that changes nothing returns unchanged); any other application_write and set_program_profile refuse KST_DRAFT_TURN_WRITE_REFUSED. " +
            "Finish the request in the working draft, then call accept_draft once: it admits and saves the whole draft as one revision, " +
            "and after that save your edits save directly again. If it refuses, repair the draft and call accept_draft again. " +
            "An await_program template form saves its new form program directly and leaves this turn draft-only." +
            (input.wrote ? " discard_draft would also drop the classifier's part." : ""),
        ]
      : []),
    ...(input.runLine === undefined ? [] : ["", input.runLine]),
  ].join("\n");
}

/**
 * The catalog with the library recipes a project target expands, read through the host as
 * `template_read {recipe}` reads them (parameters with their candidates at the observed basis) and
 * with each recipe's declared roles. A recipe expands only into a clean draft, so a dirty
 * `observed` draft offers none. A program target or a port that already lists recipes is returned
 * unchanged.
 */
export function withClassifierRecipesV1(
  catalog: ClassifierCatalogPort,
  host: ClassifierHostV1,
  target: SourceTargetV1,
  sessionId: string,
  observed: { readonly draft: { readonly dirty: boolean } },
): ClassifierCatalogPort {
  if (target.kind !== "project" || catalog.recipes !== undefined) return catalog;
  if (observed.draft.dirty) return { ...catalog, recipes: async () => [] };
  const templates = host.templates.bind(host);
  return {
    ...catalog,
    async recipes() {
      const read: ClassifierCatalogRecipe[] = [];
      for (const record of LIBRARY_RECIPE_RECORDS) {
        const { result } = await templates(target, {
          attachmentKey: sessionId,
          query: { kind: "read-recipe", recipe: record.name },
        });
        if (result.kind === "refused")
          return {
            refused: result.diagnostics.map((row) => ({ code: row.code, message: row.message })),
          };
        if (result.kind !== "recipe") continue;
        read.push({
          recipe: result.recipe,
          description: result.description,
          roles: record.roles,
          params: result.params as readonly ClassifierRecipeParam[],
        });
      }
      return read;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Authoring's requests: the controller stays on serving with Helm, and reaches the source target
// host, the program service and the project template filler only through one request port.

type ToolHost = SourceTargetToolHostV1;

/**
 * The source target host members the controller calls. Over the request port the observation drops
 * its `allowsWrite` closure, which the controller never read: its own path rules only filter
 * candidates, and the check that authorizes a write stays in authoring's `mutate`.
 */
export interface ClassifierHostV1 {
  observe(...args: Parameters<ToolHost["observe"]>): Promise<ClassifierObservationV1>;
  mutate(target: SourceTargetV1, input: ClassifierMutationInputV1): Promise<SourceTargetResultV1>;
  readonly instances: NonNullable<ToolHost["instances"]>;
  readonly assemblies: NonNullable<ToolHost["assemblies"]>;
  readonly applicationGraph: NonNullable<ToolHost["applicationGraph"]>;
  readonly templates: NonNullable<ToolHost["templates"]>;
}

/** An observation as data. */
export type ClassifierObservationV1 = Omit<SourceTargetToolObservationV1, "allowsWrite">;
/** A host write as data: the controller never passes a source format adapter. */
export type ClassifierMutationInputV1 = Omit<Parameters<ToolHost["mutate"]>[1], "adapter">;

type CatalogSession = HostCatalogSessionV1;
type CatalogResult<K extends ClassifierCatalogMemberV1> = Awaited<ReturnType<CatalogSession[K]>>;

/**
 * The turn's read-only catalog session to open at the conversation's observed basis: the project
 * at its accepted snapshot, or a program at its expected head (null: a program without one, whose
 * synthesized entry the session takes). `source`: the dirty draft's files, when it is dirty.
 */
export type ClassifierCatalogOpenV1 =
  | {
      readonly kind: "project";
      readonly snapshot: Extract<SourceTargetBasisV1, { readonly kind: "project" }>["snapshot"];
      readonly source?: readonly { readonly path: string; readonly source: string }[];
    }
  | {
      readonly kind: "program";
      readonly programId: string;
      readonly expectedHead: Extract<SourceTargetBasisV1, { readonly kind: "program" }>["head"];
      readonly source?: readonly { readonly path: string; readonly source: string }[];
    };

/** The refusal of an open: the catalog's own, or a service that is not ready. */
export type ClassifierCatalogOpenedV1 =
  | { readonly session: string }
  | HostCatalogRefusedV1
  | { readonly kind: "unready"; readonly message: string };

/**
 * Authoring's classifier members, each a request with data in and out. A catalog session is
 * authoring's, held by id from `openCatalog` until `closeCatalog`; `catalog.<member>` reads it.
 */
export type ClassifierAuthoringMembersV1 = {
  readonly observe: ClassifierHostV1["observe"];
  readonly mutate: ClassifierHostV1["mutate"];
  readonly instances: NonNullable<ToolHost["instances"]>;
  readonly assemblies: NonNullable<ToolHost["assemblies"]>;
  readonly applicationGraph: NonNullable<ToolHost["applicationGraph"]>;
  readonly templates: NonNullable<ToolHost["templates"]>;
  readonly openCatalog: (request: ClassifierCatalogOpenV1) => Promise<ClassifierCatalogOpenedV1>;
  readonly closeCatalog: (session: string) => Promise<void>;
} & {
  readonly [K in ClassifierCatalogMemberV1 as `catalog.${K}`]: (
    session: string,
    ...args: Parameters<CatalogSession[K]>
  ) => Promise<CatalogResult<K>>;
};

/** The one request port: `classifier(member, ...args)`. */
export type ClassifierAuthoringRequestV1 = <M extends keyof ClassifierAuthoringMembersV1>(
  member: M,
  ...args: Parameters<ClassifierAuthoringMembersV1[M]>
) => ReturnType<ClassifierAuthoringMembersV1[M]>;

/** A catalog session over the request port. */
type ClassifierCatalogSessionV1 = {
  readonly [K in ClassifierCatalogMemberV1]: (
    ...args: Parameters<CatalogSession[K]>
  ) => Promise<CatalogResult<K>>;
};

/**
 * The controller's host and catalog over authoring's request port. One read-only catalog session
 * per turn at the conversation's observed basis: the dirty draft, else the saved head, else the
 * synthesized entry of a program without one (the basis a fill takes). Authoring normalizes the
 * basis once; nothing is written per read. The turn closes it.
 */
export function classifierOverAuthoringRequests(request: ClassifierAuthoringRequestV1): {
  readonly host: ClassifierHostV1;
  readonly catalog: ClassifierCatalogOpener;
} {
  const host: ClassifierHostV1 = Object.freeze({
    observe: (...args: Parameters<ClassifierHostV1["observe"]>) => request("observe", ...args),
    mutate: (...args: Parameters<ClassifierHostV1["mutate"]>) => request("mutate", ...args),
    instances: (...args: Parameters<ClassifierAuthoringMembersV1["instances"]>) =>
      request("instances", ...args),
    assemblies: (...args: Parameters<ClassifierAuthoringMembersV1["assemblies"]>) =>
      request("assemblies", ...args),
    applicationGraph: (...args: Parameters<ClassifierAuthoringMembersV1["applicationGraph"]>) =>
      request("applicationGraph", ...args),
    templates: (...args: Parameters<ClassifierAuthoringMembersV1["templates"]>) =>
      request("templates", ...args),
  });
  const notReady = (message: string): ClassifierCatalogRefusal => ({
    refused: [{ code: "KST_CLASSIFIER_CONTROLLER_FAILED", message }],
  });
  const catalog: ClassifierCatalogOpener = async ({ target, observed }) => {
    const source = observed.draft.dirty
      ? observed.files.map(({ path, source: text }) => ({ path, source: text }))
      : undefined;
    let open: ClassifierCatalogOpenV1;
    if (target.kind === "project") {
      if (observed.basis.kind !== "project")
        return notReady("the project template service is not ready");
      open = {
        kind: "project",
        snapshot: observed.basis.snapshot,
        ...(source === undefined ? {} : { source }),
      };
    } else {
      if (observed.basis.kind !== "program") return notReady("the target is not a program");
      open = {
        kind: "program",
        programId: target.programId,
        expectedHead: observed.basis.intent === "update" ? observed.basis.head : null,
        ...(source === undefined ? {} : { source }),
      };
    }
    const opened = await request("openCatalog", open);
    if ("kind" in opened)
      return opened.kind === "unready"
        ? notReady(opened.message)
        : classifierCatalogRefusal(opened.diagnostics);
    const id = opened.session;
    const session = Object.fromEntries(
      CLASSIFIER_CATALOG_MEMBERS_V1.map((member) => [
        member,
        (...args: never[]) =>
          (request as (member: string, ...args: unknown[]) => Promise<unknown>)(
            `catalog.${member}`,
            id,
            ...args,
          ),
      ]),
    ) as ClassifierCatalogSessionV1;
    return {
      ...classifierCatalogPort(session, target.kind, observed.semantic?.roster),
      close() {
        void request("closeCatalog", id).catch(() => undefined);
      },
    };
  };
  return Object.freeze({ host, catalog });
}

function classifierCatalogRefusal(
  diagnostics: readonly { readonly code: string; readonly message: string }[],
): ClassifierCatalogRefusal {
  return {
    refused: diagnostics.map((row) => ({ code: row.code, message: row.message, diagnostic: row })),
  };
}

/**
 * `target`: the kind of source target, whose blueprints alone are offered. `roster`: the
 * observation's authored-site roster, which resolves an element address to its NF node; absent
 * when the observation serves no facts for clean accepted source. Atlas built or decoded it, so a
 * lookup reads it as it is: an observation that crossed the boundary holds the roster serving
 * decoded at receive (`observation-crossing.ts`).
 */
function classifierCatalogPort(
  session: ClassifierCatalogSessionV1,
  target: "project" | "program",
  roster: SourceFactsV1["roster"] | undefined,
): ClassifierCatalogPort {
  const refusal = classifierCatalogRefusal;
  /** The NF node of an element or declaration row of the observation's roster. */
  const nodeOf = (
    address: AuthoredSiteAddress,
    kind: "element" | "declaration",
  ): Required<NfNodeHandleV1> | ClassifierCatalogRefusal => {
    const stale = (message: string) => refusal([{ code: "KST_SOURCE_TARGET_STALE", message }]);
    if (roster === undefined)
      return stale(
        `the observation serves no ${kind} facts; observe the clean accepted source again`,
      );
    let row: SourceFactsV1["roster"]["rows"][number];
    try {
      row = resolveAuthoredSiteAddress(roster, address, kind);
    } catch (error) {
      if (!(error instanceof AuthoredSiteRosterError)) throw error;
      return stale(error.message);
    }
    const path =
      row.ref.container.kind === "module"
        ? row.ref.container.modulePath
        : row.ref.container.declaration.modulePath;
    // The roster occurrence picks this node among identical ones.
    return {
      kind: "node",
      path,
      id: row.contentId,
      occurrence: row.occurrencePath.map((step) => step.index),
    };
  };
  let listing: ReturnType<typeof session.list> | undefined;
  const listed = () => (listing ??= session.list());
  return {
    async list() {
      const read = await listed();
      return read.kind === "listed" ? read.templates : refusal(read.diagnostics);
    },
    async blueprints() {
      const read = await listed();
      return read.kind === "listed"
        ? read.blueprints
            .filter((row) => row.targets.includes(target))
            .map((row) => ({ blueprint: row.blueprint, description: row.description }))
        : refusal(read.diagnostics);
    },
    async readBlueprint(blueprint, params) {
      const read = await session.readBlueprint(blueprint, params);
      return read.kind === "blueprint"
        ? {
            params: read.params,
            parts: read.parts,
            templates: read.templates,
          }
        : refusal(read.diagnostics);
    },
    async read(template, fills, at) {
      const read = await session.read(template, fills, at);
      return read.kind === "read" ? read.slots : refusal(read.diagnostics);
    },
    async expressionSlot(template, slot, upstream) {
      const found = await session.expressionSlot(template, slot, upstream);
      return found.kind === "expression" ? { slot: found.slot, scope: found.scope } : undefined;
    },
    async ownedDeclarations() {
      const read = await session.ownedDeclarations();
      return read.kind === "owned" ? read.declarations : refusal(read.diagnostics);
    },
    async elementFacts(address) {
      const node = nodeOf(address, "element");
      if ("refused" in node) return node;
      const read = await session.elementFacts(node);
      return read.kind === "element" ? read.facts : refusal(read.diagnostics);
    },
    async declarationFacts(address) {
      const node = nodeOf(address, "declaration");
      if ("refused" in node) return node;
      const read = await session.declarationFacts(node);
      return read.kind === "declaration"
        ? read.facts
        : read.kind === "none"
          ? undefined
          : refusal(read.diagnostics);
    },
    checkEdit: (edit) => session.check(edit),
    async collections() {
      const read = await session.collections();
      return read.kind === "collections" ? read.collections : refusal(read.diagnostics);
    },
    collectionFieldPlaces: (collection, fields) =>
      session.collectionFieldPlaces(collection, fields),
    pageFiles: (fills) => session.pageFiles(fills),
  };
}

/**
 * The project's controller over the classifier client and settings serving holds, and authoring's
 * request port (undefined before authoring's source target host is composed).
 */
export function createProjectClassifierController(input: {
  readonly client: () => ClassifierClient;
  readonly stores: () => HostClassifierStoresV1;
  readonly authoring: () => ClassifierAuthoringRequestV1 | undefined;
  /** The session's catalog values, read once per turn. */
  readonly catalogValues: () => HostCatalogValuesV1;
  /** Across a channel: awaited at a turn's start, so `catalogValues` is as new as authoring's (R4). */
  readonly fence?: () => Promise<void>;
  /** Serving's checker, which serving closes when it stops. */
  readonly checkSpelling: (input: SpellCheckInput) => Promise<SpellCheckResult>;
}): ClassifierController {
  let controller: ClassifierController | undefined;
  const { fence } = input;
  const run: ClassifierController["run"] = (turn) => {
    if (controller === undefined) {
      const authoring = input.authoring();
      const over = authoring === undefined ? undefined : classifierOverAuthoringRequests(authoring);
      controller = createClassifierController({
        client: input.client(),
        host: () => over?.host,
        catalog: async (request) =>
          over === undefined
            ? {
                refused: [
                  {
                    code: "KST_CLASSIFIER_CONTROLLER_FAILED",
                    message: "the source target host is not ready",
                  },
                ],
              }
            : over.catalog(request),
        spellCheck: async () => (await input.stores().settings.read()).spellCheck,
        checkSpelling: input.checkSpelling,
        catalogValues: input.catalogValues,
      });
    }
    return controller.run(turn);
  };
  // `direct` has no fence and pays no extra await.
  return { run: fence === undefined ? run : (turn) => fence().then(() => run(turn)) };
}
