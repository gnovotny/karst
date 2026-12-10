/** Target-neutral standard source lifecycle. Durable heads belong to their actual store. */
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { hashCanonicalId } from "@karst/crypto";
import { workCount, workTimed, workTimedAsync } from "@karst/crypto/work";
import { sourceContentHashSync } from "@karst/nf-transform/project-correspondence";
import type {
  AdmissionConfigurationV1,
  InterpreterProfile,
  SharedModuleProfile,
} from "@karst/nf-core";
import type { NormProject, SourceCommentTableV1 } from "@karst/nf-transform";
import { nfLineDiffHunksV1, renderNfModuleHunksV1 } from "@karst/nf-transform/nf-operations";
import { nfSourceLinesV1 } from "@karst/nf-transform/source-lines";
import type { NativeFileRoutePagesV1, SourceAuthoredSiteRosterV1 } from "@karst/atlas";
import type { GateDiagnostic, SourceChangeV1 } from "@karst/authoring/project-authoring-wire";
import type { AdmissionReasonSubjectV1 } from "@karst/authoring/project-session";
import {
  parseRevisionMetadataInputV1,
  type RevisionMetadataInputV1,
  type SourceInvocationKeyV1,
} from "@karst/authoring/project-history-metadata";
import type { AuthoringConfirmationV3 } from "@karst/authoring-surface/authoring-results-v3";
import type {
  HistoryShapeMisfitChoiceV1,
  HistoryShapeMisfitOptionV1,
  HistoryShapeMisfitV1,
  HistoryShapeRenameAnswerV1,
} from "@karst/authoring-surface/project-history-contract";
import {
  ownShapeRenames,
  shapeRenameRefusal,
  shapeRenamesKey,
  type AssessedShapeMisfit,
  type ShapeRename,
  type ShapeRenameQuestion,
  type ShapeRowRule,
} from "@karst/app-host/shape-activation";
import type { SourceMutationAdapterV1 } from "@karst/authoring-surface/source-authoring-contract";
import type { ReplacementSkipV1 } from "@karst/authoring-surface/source-edit-v1";
import {
  applicationWriteRequestShapeErrorV1,
  isApplicationAreaSlugV1,
  isApplicationNodeIdV1,
  isApplicationRefactorKindV1,
  isApplicationRoutedMarkerV1,
  ownApplicationWriteRequestV1,
  type ApplicationCreatedPartV1,
  APPLICATION_PROGRAM_DRY_RUN_HINT_V1,
  type ApplicationNodeIdV1,
  type ApplicationOperationV1,
  type ApplicationRefactorOperationV1,
  type ApplicationFieldPlaceV1,
  type ApplicationRelatedListV1,
  type ApplicationRoutedMarkerV1,
  APPLICATION_UNLINKED_REASONS_V1,
  type ApplicationUnlinkedReasonV1,
  type ApplicationWriteEntryResultV1,
  type ApplicationWriteRequestV1,
} from "@karst/authoring-surface/application-projection-contract";
import {
  ownSourceTargetV1,
  ownSourceTargetBasisV1,
  type SourceTargetV1,
  type SourceTargetBasisV1,
  type SourceTargetAttachmentDeclarationV1,
  type SourceTargetPersistenceV1,
  type SourceTargetModuleChangeV1,
  type SourceTargetDraftV1,
  type SourceTargetApplicationDryRunV1,
  type SourceTargetResultV1,
  type TargetSourceFileV1,
  type SourceTargetTemplateSetEntryV1,
  type SourceTargetCatalogChangesV1,
  type SourceTargetCatalogInstanceQueryV1,
  type SourceTargetCatalogInstanceResultV1,
  type SourceTargetCatalogRemovalEdgeV1,
  type SourceTargetCatalogRemovalV1,
  type SourceTargetCatalogUpdateQueryV1,
  type SourceTargetNfEditV1,
  type SourceTargetTemplateOutcomeV1,
  type SourceTargetTemplateQueryV1,
  type SourceTargetTemplateResultV1,
  ownSourceTargetNfEditV1,
} from "@karst/authoring-surface/source-target-contract";
import {
  isToolInvocationIdV1,
  type ToolInvocationIdV1,
} from "@karst/authoring-surface/tool-invocation-context-v1";
import {
  AtomicRecordError,
  canonicalDigest,
  canonicalJson,
  exactOwnRecord,
  FsAtomicEnvelopeStore,
  FsSlottedEnvelopeStore,
  nodeAtomicFileSystem,
  type AtomicEnvelopeCodec,
  type AtomicEnvelopeStoreOptions,
  type JsonValue,
} from "./atomic-store.js";
import {
  openWorkingState,
  workingStateEntries,
  type WorkingStateSetAside,
} from "./working-state.js";
import {
  crudDraftRelatedListsV1,
  crudRelatesV1,
  applicationEntryOrderV1,
  expandApplicationRecipesV1,
  libraryRecipeV1,
  readRecipeV1,
  recipeFactsV1,
  recipeInstanceFactsV1,
  recipeNotFoundV1,
  recipeSummaryV1,
} from "./recipe-expansion.js";
import { LIBRARY_RECIPE_RECORDS } from "@karst/authoring-surface/recipes";
import { aggregateEntryHolderV1 } from "./aggregate-entry-holder.js";
import {
  applicationBatchFactsV1,
  applicationBatchNeedsFactsV1,
  applicationOriginRefusalV1,
  applicationRefusedEntryNamedV1,
  applicationProjectionAtV1,
  applicationRefactorOutcomeV1,
  applicationSupportedEntriesV1,
  applicationWriteResultV1,
  applicationBorrowedTitleNoticesV1,
  applicationLinkCollectionNoticesV1,
  groupApplicationNfOperationsV1,
  isApplicationAreaWriteV1,
  isApplicationNfOperationV1,
  applicationFieldHeaderNoticeV1,
  applicationFieldHeadersFitV1,
  applicationFieldPlacesFitV1,
  applicationReplannedFitV1,
  applicationBlockedFitV1,
  applicationMergedFitV1,
  applicationRemovedFitV1,
  applicationRestoredFitV1,
  applicationStaleFitV1,
  applicationRelatedListsFitV1,
  applicationEntryOrderRowsV1,
  applicationRecipeLinkNoticesV1,
  ownApplicationBatchOriginsV1,
  ownApplicationNodeHandleV1,
  ownApplicationWriteLoweredEntryV1,
  type ApplicationBatchEntryOutcomeV1,
  type ApplicationBatchOriginV1,
  type ApplicationBatchV1,
} from "./application-write.js";
import {
  APPLICATION_WRITE_REWRITES_LIMIT_V1,
  applicationWriteRefusalSiteV1,
  applicationWriteRewrittenV1,
  chainedRewriteV1,
  applicationWriteRewriteRowV1,
  withoutRewriteV1,
  type ApplicationWriteRewriteV1,
} from "./application-write-rewrite.js";
import {
  applicationWriteRewrittenNoticesV1,
  ownApplicationWriteRewriteRowsV1,
  type ApplicationWriteRewriteRowV1,
} from "@karst/authoring-surface/application-write-rewrite";
import { applicationWriteRouteV1 } from "./application-write-route.js";
import { rewriteApplicationCollectionWritesV1 } from "./collection-write-rewrites.js";
import { appSettingsEditV1, readAppSettingsV1 } from "./app-settings-write.js";
import { lowContrastNoteV1 } from "@karst/authoring-surface/source-target-tools";
import {
  isAppLowContrastListV1,
  isApplicationAppUpdateOutcomeV1,
  type ApplicationAppUpdateOutcomeV1,
} from "@karst/authoring-surface/app-settings";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import { createUnservedLinksV1 } from "./unserved-links.js";
import { appStylesheetNotesV1, offTokenColorNotesV1 } from "./app-stylesheet-notes.js";
import { homePlaceholderNoticeV1 } from "./home-placeholder-notice.js";
import { homeRemovedNoticeV1 } from "./home-removed-notice.js";
import { removedChildrenNoticesV1 } from "./removed-children-notice.js";
import { cardHeadersNoticesV1, cardHiddenHeadersFitV1 } from "./card-headers-notice.js";
import { restoredFieldsNoticesV1, staleFieldsNoticesV1 } from "./stale-fields-notice.js";
import { enumValuesMergedFitV1, enumValuesMergedNoticeV1 } from "./enum-widening.js";
import { unrenderedNoticesV1 } from "./unrendered-notice.js";
import {
  recordRouteRemovedNoticesV1,
  routePartsOffV1,
  type RemovedRecordRouteV1,
} from "./record-route-removed-notice.js";
import {
  fieldAddBadgeNoticesV1,
  savedSlotPointerNoticesV1,
  skippedFieldAddNoticesV1,
  writtenSlotPointerNoticesV1,
} from "./template-slot-pointers.js";
import {
  admissionSubjectPairV1,
  type SourceTargetPreviewAnswersV1,
} from "./source-target-preview-answers.js";
import {
  applicationCallInputKeyV1,
  createSourceTargetCallSessionV1,
  sameCallInputKeyV1,
  sourceCallInputKeyV1,
  type SourceTargetCallInputKeyV1,
  type SourceTargetCallSessionV1,
  type SourceTargetCallSessionViewV1,
} from "./source-target-call-session.js";
import type { ApplicationBatchChainV1 } from "./program-template-fill.js";
import type { ApplicationProjectionV1 } from "./application-projection.js";
import {
  lowerApplicationRefactorV1,
  resolveApplicationNfOperationV1,
  type ApplicationSiteRefusalV1,
} from "./application-projection-sites.js";
import {
  applicationProjectionCollectionsV1,
  snapshotRoutingV1,
  type ApplicationProjectionCatalogV1,
  type ApplicationProjectionInputsResultV1,
  type ApplicationProjectionReaderV1,
} from "./application-projection-inputs.js";
import {
  rewriteRouterLinksV1,
  routerBaseDeclaredV1,
  routerLinkRewriteNoticesV1,
  type RouterLinkRewriteV1,
} from "./router-link-rewrite.js";
import { withPositionExcerptsV1 } from "./draft-position-excerpt.js";

const UTF8 = new TextEncoder();

/** The attachment a saved invocation records: `b3:` and the hash of its attachment key. */
export function sourceTargetAttachmentIdV1(key: string): string {
  if (typeof key !== "string" || key.length === 0 || UTF8.encode(key).byteLength > 256)
    throw new TypeError("target authoring needs a durable attachment key");
  return hashCanonicalId("b3:", UTF8.encode(key));
}
/** The attachment key of every Helm projection write: its draft is only theirs. */
export const HELM_PROJECTION_ATTACHMENT_KEY = "helm-projection";
/** The attachment Helm's projection writes record: a person's own edits (Settings → Appearance included). */
export const HELM_PROJECTION_ATTACHMENT = sourceTargetAttachmentIdV1(
  HELM_PROJECTION_ATTACHMENT_KEY,
);
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export interface SourceTargetSnapshotV1 {
  readonly target: SourceTargetV1;
  readonly basis: SourceTargetBasisV1;
  readonly files: readonly TargetSourceFileV1[];
  /** Full application and target read context, including modules outside write membership. */
  readonly context: readonly TargetSourceFileV1[];
  readonly roster: SourceAuthoredSiteRosterV1;
  readonly comments: readonly SourceCommentTableV1[];
  /** The accepted image's file-page structure under `routing.pages: "files"`; absent otherwise (program targets have none). */
  readonly filePages?: NativeFileRoutePagesV1;
  /** Project targets: the revision's saved asset paths under `public/`, which publish at the origin root. */
  readonly publicPaths?: readonly string[];
  /**
   * The basis's NF, which `roster` and `comments` were derived from: at a project's current head the
   * accepted NF the host retains (one object while the head stands), at a past revision normalized
   * again on each read; a program's from the program service.
   * Analysis of the basis reads it, and the text only at its spans.
   */
  readonly norm: NormProject;
  /** A project's configured entry module (`karst.config.json` `entry`); null for a program. */
  readonly entryModule: string | null;
  /** A suspended owner can expose exact textual source while its source facts have no current-context proof. */
  readonly semanticUnavailable?: GateDiagnostic;
  /**
   * Durable state outside the basis that a preparation from this snapshot is admitted against: a
   * program's accepted project revision, which moves without moving the program's basis. A live
   * candidate prepared under another context is not reused or adopted. Absent: the basis names it.
   */
  readonly preparationContext?: string;
  readonly execution?: {
    readonly admissionConfiguration: AdmissionConfigurationV1;
    readonly programProfile: InterpreterProfile | null;
    readonly modules: readonly SharedModuleProfile[];
  };
  /** Private projection defaults, including a create target that has no admitted module roster. */
  readonly previewExecution?: {
    readonly admissionConfiguration: AdmissionConfigurationV1;
    readonly programProfile: InterpreterProfile | null;
  };
}
export interface SourceTargetCandidateV1 {
  readonly target: SourceTargetV1;
  readonly basis: SourceTargetBasisV1;
  readonly files: readonly TargetSourceFileV1[];
  readonly sourceChange?: SourceChangeV1;
  readonly replacements?: SourceTargetResultV1["replacements"];
  /** What lowering rewrote in the written files (`rewriteRouterLinksV1`), noted on every result. */
  readonly rewrites?: readonly RouterLinkRewriteV1[];
  /**
   * The snapshot of `basis` the caller already read, and `files` as changes against its files: an
   * adapter then reads no basis and diffs no file. Used only when its basis is the candidate's.
   */
  readonly observed?: {
    readonly snapshot: SourceTargetSnapshotV1;
    readonly changes: readonly SourceTargetDraftChangeV1[];
  };
}
/**
 * A dirty draft's change to one path of its basis: the text it holds there, or null when it
 * removes the path. A draft's changes are sorted by path, one per path.
 */
export interface SourceTargetDraftChangeV1 {
  readonly path: string;
  readonly source: string | null;
}
/**
 * Thrown by an adapter's `basisFiles` when history definitely no longer holds the basis (a gap, a
 * missing closure, a program revision that is gone), as against a read that failed. Only this
 * drops a stored dirty draft on load; any other failure fails the load and writes nothing.
 */
export class SourceTargetBasisGoneErrorV1 extends Error {
  override readonly name = "SourceTargetBasisGoneErrorV1";
}
/** `files` as changes against `basis`, sorted by path: paths whose text differs or that one side lacks. */
export function sourceTargetDraftChangesV1(
  basis: readonly TargetSourceFileV1[],
  files: readonly TargetSourceFileV1[],
): readonly SourceTargetDraftChangeV1[] {
  const before = new Map(basis.map((file) => [file.path, file.source] as const));
  const changes: SourceTargetDraftChangeV1[] = [];
  for (const file of files) {
    if (before.get(file.path) !== file.source)
      changes.push({ path: file.path, source: file.source });
    before.delete(file.path);
  }
  for (const path of before.keys()) changes.push({ path, source: null });
  return changes.sort((left, right) => (left.path < right.path ? -1 : 1));
}
export type SourceTargetSaveOutcomeV1 =
  | {
      readonly kind: "saved";
      readonly basis: SourceTargetBasisV1;
      /** The saved revision's gate assessment rows a result notes for what the save added: KST_OFF_TOKEN_COLOR. */
      readonly assessed?: readonly GateDiagnostic[];
      /** Notices the save's database read gave, which the result carries as they are: KST_STAMPED_DATE_LEFT_EMPTY. */
      readonly notices?: readonly GateDiagnostic[];
      /** Record routes the saved image dropped while it lists their collections: KST_RECORD_ROUTE_REMOVED. */
      readonly recordRoutesRemoved?: readonly RemovedRecordRouteV1[];
    }
  | {
      readonly kind: "confirmation-required";
      readonly confirmation: NonNullable<SourceTargetResultV1["confirmation"]>;
      readonly diagnostics?: readonly GateDiagnostic[];
    }
  | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] }
  | { readonly kind: "uncertain"; readonly diagnostics: readonly GateDiagnostic[] };
/** What a target's commit point recorded under an invocation id (`lookupInvocation`). */
export type SourceTargetInvocationLookupV1 =
  | {
      readonly kind: "saved";
      readonly basis: SourceTargetBasisV1;
      readonly key: SourceInvocationKeyV1;
    }
  | { readonly kind: "absent" }
  | { readonly kind: "uncertain"; readonly diagnostics: readonly GateDiagnostic[] };
/**
 * A consent the save carries from the call's preview answers (`confirmationPlan`): its choices and
 * renames apply only where the save still asks the same question and offers the answer, and a
 * `keep-one` or `delete-rows` choice only while its delete selects what it selected at the answer
 * (`selections`, as the preview's assessment listed them).
 */
export interface SourceTargetCarriedConsentV1 {
  readonly carried: true;
  readonly selections?: Readonly<Record<string, string>>;
}
/**
 * A hold for the person: `misfits` counts the misfits it lists, `renameQuestions`
 * the rename questions, which the agent may answer too.
 */
export type SourceTargetHoldEventV1 =
  | {
      readonly kind: "held";
      readonly operationId: ToolInvocationIdV1;
      readonly reasons: readonly string[];
      readonly misfits: number;
      readonly renameQuestions?: number;
    }
  | { readonly kind: "confirmed"; readonly operationId: ToolInvocationIdV1 };
/** The template queries an adapter answers: every one but a recipe read, which the coordinator answers from the projection. */
export type SourceTargetAdapterTemplateQueryV1 = Exclude<
  SourceTargetTemplateQueryV1,
  { readonly kind: "read-recipe" }
>;

export interface SourceTargetAdapterV1 {
  /** Reads durable state only: a basis it returns is one history holds after a crash. */
  snapshot(basis?: SourceTargetBasisV1): Promise<SourceTargetSnapshotV1>;
  /**
   * The files a past basis holds (none for a program create basis); throws when history cannot
   * load it. Without it the coordinator reads `snapshot(basis)`.
   */
  basisFiles?(basis: SourceTargetBasisV1): Promise<readonly TargetSourceFileV1[]>;
  allowsWrite(path: string): boolean;
  /**
   * The plan is exact JSON material persisted before the write; no new qualification is implied by
   * recovery. `basis`: the call session's live plan at the same basis, as for `prepareBatch`.
   * `keepRefused` (a session step): a candidate whose facts and owners derived and that only the
   * checker, or the gate after a passing check, refused may be kept, live, as the refusal's `basis`:
   * a plan that is only a later preparation's `basis`, kept or released like a prepared one, and
   * never saved. With `typeErrors` (the checker's KST_TYPE_ERROR rows, none fatal at run time, and a gate
   * that allows or asks), `basis` is also a plan a preview reads as a prepared one.
   */
  prepare(
    candidate: SourceTargetCandidateV1,
    basis?: JsonValue,
    keepRefused?: true,
  ): Promise<
    | { readonly kind: "prepared"; readonly plan: JsonValue }
    | {
        readonly kind: "refused";
        readonly diagnostics: readonly GateDiagnostic[];
        readonly basis?: JsonValue;
        readonly typeErrors?: readonly GateDiagnostic[];
      }
  >;
  prepareProfile?(
    programProfile: InterpreterProfile | null,
    basis: SourceTargetBasisV1,
  ): Promise<
    | { readonly kind: "prepared"; readonly plan: JsonValue }
    | { readonly kind: "unchanged"; readonly basis: SourceTargetBasisV1 }
    | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] }
  >;
  /**
   * Declare (or clear, `null`) a saved program's attachment operations on its exact head:
   * its complete source re-admitted with the declaration.
   */
  prepareAttachment?(
    attachment: SourceTargetAttachmentDeclarationV1 | null,
    basis: SourceTargetBasisV1,
  ): Promise<
    | { readonly kind: "prepared"; readonly plan: JsonValue }
    | { readonly kind: "unchanged"; readonly basis: SourceTargetBasisV1 }
    | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] }
  >;
  /** The attachment contract a saved revision records, served with `set_program_attachment` results. */
  attachmentContract?(
    revisionId: `mpr1_b3:${string}`,
  ): Promise<NonNullable<SourceTargetResultV1["attachment"]> | null>;
  /**
   * Place template fills as one change. With `draft` (a dirty working draft's complete files) the
   * fills are placed into it and the resulting files returned (`drafted`); nothing is prepared.
   * Otherwise they are placed into the clean head `snapshot` names, or for a target without one
   * into its synthesized create basis, and the save plan is prepared: the same exact JSON material
   * `prepare` returns. Addresses resolve against `snapshot`'s roster. Outcomes are in fill order.
   * `modules` reports how each module was written, against the source the fills were placed into.
   */
  prepareTemplateFills?(
    fills: readonly SourceTargetTemplateSetEntryV1[],
    snapshot: SourceTargetSnapshotV1,
    options: {
      readonly draft?: readonly TargetSourceFileV1[];
      /** The requesting tool or host operation, as refusals name it. */
      readonly tool: "application_write" | "catalog-instance-create-set";
    },
  ): Promise<
    | {
        readonly kind: "prepared";
        readonly plan: JsonValue;
        readonly templates: readonly TargetTemplateOutcome[];
        readonly modules?: readonly SourceTargetModuleChangeV1[];
      }
    | {
        readonly kind: "drafted";
        readonly files: readonly TargetSourceFileV1[];
        readonly templates: readonly TargetTemplateOutcome[];
        readonly modules?: readonly SourceTargetModuleChangeV1[];
      }
    | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] }
  >;
  /**
   * Create or replace one asset at the clean accepted head `snapshot` names, as one change: the
   * save plan, as `prepare` returns it, or `unchanged` when the head holds these bytes at `path`.
   * Its refusals are the gate's. A project's only.
   */
  prepareAsset?(
    path: string,
    bytes: Uint8Array,
    snapshot: SourceTargetSnapshotV1,
  ): Promise<
    | { readonly kind: "prepared"; readonly plan: JsonValue }
    | { readonly kind: "unchanged" }
    | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] }
  >;
  /** Refill a template instance or an assembly against the clean accepted source and retain its exact state correspondence. */
  prepareInstanceUpdate?(
    query: SourceTargetCatalogUpdateQueryV1,
    snapshot: SourceTargetSnapshotV1,
  ): Promise<
    | {
        readonly kind: "prepared";
        readonly plan: JsonValue;
        readonly dropped?: SourceTargetResultV1["dropped"];
        readonly modules?: readonly SourceTargetModuleChangeV1[];
      }
    | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] }
  >;
  /**
   * Plan and execute a batch against the clean accepted source and
   * prepare its one save; the plan retains the batch, its entries owned and in order with refs
   * unresolved, and its projection facts, so a lost preparation plans it again into the same
   * bytes. A project plans it inside the gate's `project-operations` arm; a program
   * through its template filler. Each entry's guards run in planning. `entries` is in the order
   * submitted: on `prepared` and `unchanged`, what each entry did (an `unchanged` batch reports
   * them when an entry has a result, an area entry's lowering); on `refused`, the indexes of the
   * entries the refusal belongs to. `unchanged`: no entry changes a module. `chain`: a project call
   * session's operations chain, which the batch's plan continues and replaces
   * (`ApplicationBatchChainV1`). `basis`: the session's live plan at the same basis, which the
   * preparation derives from instead of preempting it; its owner releases it after
   * (`chained-call-preparation.md` §2.4). `keepRefused`: a session step's, as for `prepare`.
   */
  prepareBatch?(
    batch: ApplicationBatchV1,
    snapshot: SourceTargetSnapshotV1,
    chain?: ApplicationBatchChainV1,
    basis?: JsonValue,
    keepRefused?: true,
  ): Promise<
    | {
        readonly kind: "prepared";
        readonly plan: JsonValue;
        readonly modules?: readonly SourceTargetModuleChangeV1[];
        readonly entries: readonly ApplicationBatchEntryOutcomeV1[];
        /** The paths the batch's creates skipped checks on, when its assessment reports them. */
        readonly skippedChecks?: SourceTargetResultV1["skippedChecks"];
      }
    | { readonly kind: "unchanged"; readonly entries?: readonly ApplicationBatchEntryOutcomeV1[] }
    | {
        readonly kind: "refused";
        readonly diagnostics: readonly GateDiagnostic[];
        readonly entries?: readonly number[];
        /** Asked for (`keepRefused`): the refused candidate kept as a derivation basis, a plan. */
        readonly basis?: JsonValue;
        /** As for `prepare`: `basis` is also a plan a preview reads. */
        readonly typeErrors?: readonly GateDiagnostic[];
        /** With `typeErrors`: how that plan wrote each module. */
        readonly modules?: readonly SourceTargetModuleChangeV1[];
        /** The rewrite rows of the plan its preparation refused, as its entries carried them. */
        readonly rewrites?: readonly ApplicationWriteRewriteRowV1[];
      }
  >;
  /**
   * Plan and execute a batch against the clean accepted source as `prepareBatch` does, and return
   * its files for the working draft instead of a save (a project's; the classifier's recipe
   * expansion).
   */
  draftBatch?(
    batch: ApplicationBatchV1,
    snapshot: SourceTargetSnapshotV1,
  ): Promise<
    | {
        readonly kind: "drafted";
        readonly files: readonly unknown[];
        readonly modules?: readonly SourceTargetModuleChangeV1[];
        readonly entries: readonly ApplicationBatchEntryOutcomeV1[];
      }
    | { readonly kind: "unchanged"; readonly entries?: readonly ApplicationBatchEntryOutcomeV1[] }
    | {
        readonly kind: "refused";
        readonly diagnostics: readonly GateDiagnostic[];
        readonly entries?: readonly number[];
      }
  >;
  /** The template catalog at the basis a fill would take: `draft` when dirty, else `snapshot`'s head. A recipe read is the coordinator's. */
  templates?(
    query: SourceTargetAdapterTemplateQueryV1,
    snapshot: SourceTargetSnapshotV1,
    draft?: readonly TargetSourceFileV1[],
  ): Promise<SourceTargetTemplateResultV1>;
  /** Read or plan marker changes against exactly the current target source. */
  instances?(
    query: SourceTargetCatalogInstanceQueryV1,
    snapshot: SourceTargetSnapshotV1,
    draft?: readonly TargetSourceFileV1[],
  ): Promise<SourceTargetCatalogInstanceResultV1>;
  /**
   * The application projection's catalog inputs at the accepted head `snapshot` names, read from
   * one catalog session. Refused as that session refuses: a head no longer current (KST_SOURCE_TARGET_STALE), or
   * an unavailable accepted source or NF. Absent without catalog templates.
   */
  applicationCatalog?(
    snapshot: SourceTargetSnapshotV1,
  ): Promise<
    | { readonly kind: "available"; readonly catalog: ApplicationProjectionCatalogV1 }
    | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] }
  >;
  /**
   * `metadata`: the revision metadata the save records (`captureMetadata`), which no plan carries.
   * `invocation`: the save's key, which its commit records (`lookupInvocation`); a second commit
   * under one id fails.
   */
  save(
    plan: JsonValue,
    options?: {
      readonly metadata?: RevisionMetadataInputV1;
      readonly invocation?: SourceInvocationKeyV1;
    },
  ): Promise<SourceTargetSaveOutcomeV1>;
  /**
   * A save's revision metadata with its milestone captured now: the save stores it beside its plan
   * and passes it to every `save` of that plan. Absent: the target's revisions carry none.
   */
  captureMetadata?(metadata: RevisionMetadataInputV1 | undefined): Promise<RevisionMetadataInputV1>;
  /** Exact assessment material for agent-relayed or control-plane consent. */
  confirmationForPlan?(
    plan: JsonValue,
  ): Pick<NonNullable<SourceTargetResultV1["confirmation"]>, "assessmentId" | "reasons"> | null;
  /**
   * `confirmationForPlan` with what each reason is about, read from the plan's live preparation.
   * Undefined when the plan has no live preparation, its save asks for no confirmation, or a
   * reason has no subject: nothing then counts as covered.
   */
  confirmationCoverage?(plan: JsonValue): SourceTargetConfirmationCoverageV1 | undefined;
  /**
   * Host records consent before committing the exact approved assessment. `choices` is the
   * person's answer to misfit rows, present only from a person channel. `renames`
   * answers rename questions. `carried`: the answers came from the call's preview, so the save
   * applies those that still fit and asks again, prefilled, for the rest. A candidate still
   * prepared for `plan` moves to the returned plan.
   */
  confirmationPlan?(
    plan: JsonValue,
    confirmationId: string,
    choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>,
    renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>,
    carried?: SourceTargetCarriedConsentV1,
  ): JsonValue;
  /**
   * Carry the agent's declared renames and its answers to rename questions in the plan, replacing
   * any it carried (an empty list and no answers clear them); absent, the target takes neither.
   */
  declareRenames?(
    plan: JsonValue,
    renames: readonly ShapeRename[],
    answers?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>,
  ): JsonValue;
  releasePrepared?(plan: JsonValue): Promise<void>;
  /**
   * Keep `plan`'s live preparation between turns without blocking other work: any later
   * preparation on the target from another caller first releases it and calls `preempted`
   * (synchronously). False when the plan is not live. Absent: a kept plan blocks nothing.
   */
  keepPrepared?(plan: JsonValue, preempted: () => void): boolean;
  /** Take a kept plan back for its save; false when it was preempted. Synchronous. */
  takeKept?(plan: JsonValue): boolean;
  /**
   * The data shape change of a still-live preparation, assessed read-only as its save would assess
   * it (with the plan's declared renames and `given`), for a streamed preview. An equal key in
   * `memo` is reused; a `shape-refused` hold is never memoized. Absent: `unchanged`.
   */
  previewShape?(
    plan: JsonValue,
    given: SourceTargetPreviewShapeInputV1,
    memo?: Map<string, SourceTargetPreviewShapeV1>,
  ): Promise<SourceTargetPreviewShapeV1>;
  /** Projection of a still-live qualified preparation; serialized plans confer no authority. */
  describePrepared?(plan: JsonValue): Promise<SourceTargetPreparedDescriptionV1>;
  /**
   * True while a held start's repair stands: `accept_draft` on a clean draft prepares the basis's
   * source unchanged as the repair candidate (a head that passes but asks for a confirmation has
   * nothing to edit), and that candidate may ask. Absent or false: a clean draft saves nothing.
   */
  repairsCleanDraft?(): boolean;
  /**
   * The save the target's commit point recorded under `invocationId` (`save`'s `invocation`): its
   * saved basis and key; `absent` when none committed; `uncertain` when the commit point cannot say
   * (a poisoned history).
   */
  lookupInvocation(invocationId: ToolInvocationIdV1): Promise<SourceTargetInvocationLookupV1>;
  /**
   * How many saves under `attachment`'s key took the target from `from` to its current head, each
   * from the one before; null when another writer moved it in between or the commit point cannot
   * say.
   */
  savesSince(from: SourceTargetBasisV1, attachment: string): Promise<number | null>;
  /**
   * Program targets: the program's persistence and settled head now, which mutation results
   * report (`persistence`, `settledHead`, `savedHead`). null for a project target, and for a
   * program that ended, which has neither.
   */
  heads(): Promise<{
    readonly persistence: SourceTargetPersistenceV1;
    readonly settledHead: `mpr1_b3:${string}` | null;
  } | null>;
  /**
   * The coded refusal (KST_PROGRAM_ENDED) when the target no longer exists: an ephemeral program that ended.
   * Every coordinator operation checks it on its turn, before reading or writing authoring state,
   * so nothing a target retained is served or re-run after it ended.
   */
  ended(): Promise<GateDiagnostic | null>;
}
interface SourceTargetPreparedDescriptionV1 {
  readonly files: readonly TargetSourceFileV1[];
  readonly assessment: JsonValue;
  readonly confirmation:
    | { readonly required: false }
    | { readonly required: true; readonly reasons: readonly string[] };
  readonly diagnostics: readonly GateDiagnostic[];
  readonly impact?: JsonValue;
}
/**
 * A clean draft's files are its basis revision's, which history holds durably (the adapter's
 * snapshot reads only durable state), so it holds none. A dirty draft holds its complete sorted
 * files and the same files as changes against its basis; the state record stores only the changes,
 * and a load applies them to the basis files history holds.
 */
type TargetDraft =
  | {
      readonly basis: SourceTargetBasisV1;
      readonly generation: number;
      readonly dirty: false;
      readonly invalidated: false;
      readonly metadata?: RevisionMetadataInputV1;
      readonly refusal?: DraftRefusal;
    }
  | {
      readonly basis: SourceTargetBasisV1;
      readonly generation: number;
      readonly files: readonly TargetSourceFileV1[];
      readonly changes: readonly SourceTargetDraftChangeV1[];
      readonly dirty: true;
      readonly invalidated: boolean;
      readonly metadata?: RevisionMetadataInputV1;
      readonly refusal?: DraftRefusal;
    };
/**
 * The last refused result on a draft (`drafted` or `refused` with diagnostics): the digest of its
 * diagnostics and, after an admission refusal, of the admitted draft's source (its basis and
 * changes; metadata is not source). Written by the result's own state write; dropped by any other
 * result and whenever the draft is reset or invalidated, so a match means consecutive.
 */
interface DraftRefusal {
  readonly diagnostics: `b3:${string}`;
  readonly source?: `b3:${string}`;
}
const DRAFT_DIGEST = /^b3:[0-9a-f]{32}$/u;
/** `repeat.note` (N1): the diagnostics equal the previous refused result's on this draft. */
const REPEAT_NOTE = "Same diagnostics as your previous write to this target.";
/** `repeat.note` (F1): an admission refusal of the same source with the same diagnostics. */
const UNCHANGED_DRAFT_NOTE =
  "Nothing changed: this draft was already refused with these diagnostics. Change the code they name before you save it again.";
/** `draft` without its refusal record: the same object when it has none. */
function withoutRefusal<T extends TargetDraft>(draft: T): T {
  if (draft.refusal === undefined) return draft;
  const { refusal: _refusal, ...rest } = draft;
  return rest as T;
}
/** A dirty draft another writer or a moved head invalidated; its refusal record goes with it. */
function invalidatedDraft(draft: Extract<TargetDraft, { dirty: true }>): TargetDraft {
  return { ...withoutRefusal(draft), invalidated: true };
}
function ownDraftRefusal(value: unknown): DraftRefusal {
  const row = exactOwnRecord(value, ["diagnostics"], ["source"], "target draft refusal");
  if (
    !DRAFT_DIGEST.test(row.diagnostics as string) ||
    (row.source !== undefined && !DRAFT_DIGEST.test(row.source as string))
  )
    throw new TypeError("target draft refusal digests are invalid");
  return {
    diagnostics: row.diagnostics as `b3:${string}`,
    ...(row.source === undefined ? {} : { source: row.source as `b3:${string}` }),
  };
}
/**
 * `result` stored on `draft`: a refused result is compared with the record (`repeat`: N1, or F1
 * when `admitted`, the admission refusal of `draft`, has the recorded source too) and becomes the
 * record; any other result drops it. Neither status nor diagnostics change.
 */
function noteRefusal(
  draft: TargetDraft,
  result: SourceTargetResultV1,
  admitted: boolean,
): { readonly draft: TargetDraft; readonly result: SourceTargetResultV1 } {
  if (
    (result.status !== "refused" && result.status !== "drafted") ||
    result.diagnostics.length === 0
  )
    return { draft: withoutRefusal(draft), result };
  const diagnostics = hashCanonicalId("b3:", UTF8.encode(canonicalJson(result.diagnostics)));
  const source =
    admitted && draft.dirty
      ? hashCanonicalId(
          "b3:",
          UTF8.encode(canonicalJson({ basis: draft.basis, changes: draft.changes })),
        )
      : undefined;
  const previous = draft.refusal;
  const repeat =
    previous?.diagnostics !== diagnostics
      ? undefined
      : source !== undefined && previous.source === source
        ? { draftUnchanged: true as const, note: UNCHANGED_DRAFT_NOTE }
        : { note: REPEAT_NOTE };
  return {
    draft: { ...draft, refusal: { diagnostics, ...(source === undefined ? {} : { source }) } },
    result: repeat === undefined ? result : freezeJson({ ...result, repeat }),
  };
}
type TargetTemplateOutcome = SourceTargetTemplateOutcomeV1;
/** What a catalog call reports on its saved or drafted result. */
type CatalogOutcomes = Pick<
  TargetInvocation,
  | "created"
  | "templates"
  | "instance"
  | "assembly"
  | "dropped"
  | "modules"
  | "removal"
  | "skippedChecks"
>;
interface TargetInvocation {
  readonly replacements?: SourceTargetResultV1["replacements"];
  /** A source write's Router link rewrites, each component noted as KST_ROUTER_LINK_REWRITTEN on its results. */
  readonly linkRewrites?: readonly RouterLinkRewriteV1[];
  readonly fingerprint: string;
  /** The caller's binding of the work that produced this request (a `bash` script's), compared by `recover`. */
  readonly binding?: string;
  readonly attachment: string;
  readonly basis: SourceTargetBasisV1;
  readonly result?: SourceTargetResultV1;
  readonly plan?: JsonValue;
  /** The revision metadata the plan's save records, captured in the save's turn (`captureMetadata`). */
  readonly metadata?: RevisionMetadataInputV1;
  /** A single create's outcome, a template instance's or an assembly's, reported on its saved result (also after recovery). */
  readonly created?: TargetTemplateOutcome;
  /** A create set's outcomes, reported likewise. */
  readonly templates?: readonly TargetTemplateOutcome[];
  /** An `application_write` batch's paths skipped by initial live preparation, reported likewise at the top of its result. */
  readonly skippedChecks?: SourceTargetResultV1["skippedChecks"];
  /** An `application_write`'s values a refusal named the one reading of, each reported as KST_APPLICATION_WRITE_REWRITTEN on its results. */
  readonly rewrites?: readonly ApplicationWriteRewriteRowV1[];
  /** The template instance an update, detach or removal changed, reported likewise. */
  readonly instance?: string;
  /** The assembly an update, detach or removal changed, with the one part a detach released, reported likewise. */
  readonly assembly?: { readonly id: string; readonly part?: string };
  /** What a removal took and left, reported likewise. */
  readonly removal?: SourceTargetCatalogRemovalV1;
  /** An assembly update's dropped override addresses, reported likewise. */
  readonly dropped?: SourceTargetResultV1["dropped"];
  /** How a catalog create or update wrote each module, reported likewise. */
  readonly modules?: readonly SourceTargetModuleChangeV1[];
  /**
   * An `application_write`'s entry outcomes, in request order: its saved result's `application` is
   * built from them, and on a project from the saved revision's projection when an area entry needs
   * it, when the save settles, also after a retry or recovery.
   */
  readonly application?: readonly ApplicationBatchEntryOutcomeV1[];
  /** A write with a `recipe.expand` or grouped NF node operations: each planned entry's request entries and recipe key, which its result and refusals name. */
  readonly origins?: readonly ApplicationBatchOriginV1[];
  /** An `accept-draft`'s save: its refusal reports `refused`, an edit's `drafted`, also after recovery or confirm. */
  readonly accepting?: true;
  /** An `application_write` that ran on the catalog path: its entry's kind, which every result it settles to reports. */
  readonly routed?: ApplicationRoutedMarkerV1;
  /** A routed CRUD `assembly.create`'s related lists, each skipped `draft`, which every result it settles to reports. */
  readonly related?: readonly ApplicationRelatedListV1[];
  /** An `app.update`'s settings after it and its low-contrast pairs, which every result it settles to reports. */
  readonly app?: ApplicationAppUpdateOutcomeV1;
}
export interface SourceTargetAuthoringStateV1 {
  readonly target: SourceTargetV1;
  readonly drafts: Readonly<Record<string, TargetDraft>>;
  readonly invocations: Readonly<Record<string, TargetInvocation>>;
}
export interface SourceTargetAuthoringBackingV1 {
  read(): Promise<SourceTargetAuthoringStateV1 | null>;
  /** Write `value` durably before resolving. A project's `saved` results stay in memory only. */
  replace(value: SourceTargetAuthoringStateV1): Promise<unknown>;
  /**
   * Hold `value` as the current state without writing it; the next `replace` writes it. Only for
   * what the commit point re-derives: a save's settle that changed nothing the state record
   * stores, and drafts that followed their own saves (`savesSince`). A failed `replace` drops it.
   */
  hold(value: SourceTargetAuthoringStateV1): Promise<void>;
}

function freezeJson<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value)) freezeJson(entry);
    Object.freeze(value);
  }
  return value;
}
function ownFiles(value: unknown): readonly TargetSourceFileV1[] {
  if (!Array.isArray(value)) throw new TypeError("target files must be an array");
  const paths = new Set<string>();
  const files = value.map((item) => {
    const row = exactOwnRecord(item, ["path", "source"], [], "target source file");
    if (
      typeof row.path !== "string" ||
      typeof row.source !== "string" ||
      row.path.length === 0 ||
      paths.has(row.path)
    ) {
      throw new TypeError("target source file is invalid or duplicated");
    }
    paths.add(row.path);
    return Object.freeze({ path: row.path, source: row.source });
  });
  return Object.freeze(files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)));
}
/** The index of `path` in files sorted by path, or -1. */
function sortedIndex(files: readonly TargetSourceFileV1[], path: string): number {
  let low = 0;
  let high = files.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const at = files[middle]!.path;
    if (at === path) return middle;
    if (at < path) low = middle + 1;
    else high = middle - 1;
  }
  return -1;
}
/**
 * A dirty draft's changes: at least one, sorted by path and unique; with `files` (the draft's
 * sorted files) each text one of them holds and each removed path one they lack.
 */
function ownDraftChanges(
  value: unknown,
  files?: readonly TargetSourceFileV1[],
): readonly SourceTargetDraftChangeV1[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new TypeError("dirty draft changes must be a non-empty array");
  let previous: string | undefined;
  return Object.freeze(
    value.map((item) => {
      const row = exactOwnRecord(item, ["path", "source"], [], "dirty draft change");
      if (
        typeof row.path !== "string" ||
        row.path.length === 0 ||
        (row.source !== null && typeof row.source !== "string") ||
        (previous !== undefined && row.path <= previous)
      )
        throw new TypeError("dirty draft change is invalid or out of order");
      previous = row.path;
      if (files !== undefined) {
        const index = sortedIndex(files, row.path);
        if (row.source === null ? index !== -1 : files[index]?.source !== row.source)
          throw new TypeError("dirty draft changes differ from its files");
      }
      return Object.freeze({ path: row.path, source: row.source as string | null });
    }),
  );
}
/** The files `changes` make of `basis`. */
function appliedDraftChanges(
  basis: readonly TargetSourceFileV1[],
  changes: readonly SourceTargetDraftChangeV1[],
): readonly TargetSourceFileV1[] {
  const files = new Map(basis.map((file) => [file.path, file.source] as const));
  for (const change of changes) {
    if (change.source === null) files.delete(change.path);
    else files.set(change.path, change.source);
  }
  return [...files].map(([path, source]) => ({ path, source }));
}
/** Part key to override addresses, as an assembly update reports them. */
function ownDropped(value: unknown): NonNullable<SourceTargetResultV1["dropped"]> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("dropped overrides must be a record");
  const dropped: Record<string, readonly string[]> = Object.create(null) as Record<
    string,
    readonly string[]
  >;
  for (const [part, addresses] of Object.entries(value)) {
    if (!Array.isArray(addresses) || !addresses.every((address) => typeof address === "string"))
      throw new TypeError("dropped override addresses are invalid");
    dropped[part] = addresses as string[];
  }
  return dropped;
}
/** A removal's report: every field of `SourceTargetCatalogRemovalV1`, each row closed. */
function ownRemoval(value: unknown): SourceTargetCatalogRemovalV1 {
  const row = exactOwnRecord(
    value,
    ["instances", "declarations", "routes", "collections", "kept", "deadLinks"],
    ["references", "menu", "assembly", "area"],
    "catalog removal",
  );
  const strings = (item: unknown): readonly string[] => {
    if (!Array.isArray(item) || !item.every((entry) => typeof entry === "string"))
      throw new TypeError("catalog removal names are invalid");
    return item as string[];
  };
  /** Closed rows of string fields, each field's value one of `allowed` when given. */
  const rows = <T>(
    item: unknown,
    fields: Readonly<Record<string, readonly string[] | undefined>>,
  ): readonly T[] => {
    if (!Array.isArray(item)) throw new TypeError("catalog removal rows must be an array");
    return item.map((entry) => {
      const owned = exactOwnRecord(entry, Object.keys(fields), [], "catalog removal row");
      for (const [field, allowed] of Object.entries(fields)) {
        const text = owned[field];
        if (typeof text !== "string" || (allowed !== undefined && !allowed.includes(text)))
          throw new TypeError(`catalog removal ${field} is invalid`);
      }
      return owned as T;
    });
  };
  if (row.references !== undefined && row.references !== "advisory")
    throw new TypeError("catalog removal references are invalid");
  const assembly =
    row.assembly === undefined
      ? undefined
      : exactOwnRecord(row.assembly, ["id", "removed", "kept"], [], "catalog removal assembly");
  if (
    assembly !== undefined &&
    (typeof assembly.id !== "string" || !/^a:[a-z0-9]+$/u.test(assembly.id))
  )
    throw new TypeError("catalog removal assembly is invalid");
  const area =
    row.area === undefined
      ? undefined
      : exactOwnRecord(row.area, ["slug", "members", "collections"], [], "catalog removal area");
  if (area !== undefined && typeof area.slug !== "string")
    throw new TypeError("catalog removal area is invalid");
  const members =
    area === undefined
      ? []
      : (Array.isArray(area.members) ? area.members : [undefined]).map((entry) => {
          const owned = exactOwnRecord(
            entry,
            ["node"],
            ["inferred"],
            "catalog removal area member",
          );
          if (
            typeof owned.node !== "string" ||
            (owned.inferred !== undefined && owned.inferred !== "unreachable")
          )
            throw new TypeError("catalog removal area member is invalid");
          return {
            node: owned.node,
            ...(owned.inferred === undefined ? {} : { inferred: "unreachable" as const }),
          };
        });
  return {
    instances: strings(row.instances),
    declarations: rows(row.declarations, { instance: undefined, path: undefined, name: undefined }),
    routes: strings(row.routes),
    collections: strings(row.collections),
    ...(row.references === undefined ? {} : { references: "advisory" as const }),
    kept: rows(row.kept, {
      path: undefined,
      reason: ["code", "assembly-record", "side-effect-import", "area-record", "comments"],
    }),
    ...(row.menu === undefined
      ? {}
      : { menu: rows(row.menu, { instance: undefined, how: ["fills", "code"] }) }),
    deadLinks: rows(row.deadLinks, { from: undefined, to: undefined }),
    ...(assembly === undefined
      ? {}
      : {
          assembly: {
            id: assembly.id as string,
            removed: strings(assembly.removed),
            kept: rows(assembly.kept, {
              part: undefined,
              state: ["collection", "detached", "borrowed"],
            }),
          },
        }),
    ...(area === undefined
      ? {}
      : { area: { slug: area.slug as string, members, collections: strings(area.collections) } }),
  };
}
/**
 * An `application_write` refusal before its save: the diagnostics, and the refused entries by
 * index or as the planner reported them (none for a refusal of the whole request).
 */
interface ApplicationRefusalV1 {
  readonly kind: "refused";
  readonly diagnostics: readonly GateDiagnostic[];
  readonly indexes: readonly (number | ApplicationWriteEntryResultV1)[];
  /** A step's refused candidate the adapter kept as its derivation basis: its plan. */
  readonly basis?: JsonValue;
  /** With `basis`: only these type errors refused it, and its plan paints (the adapter's). */
  readonly typeErrors?: readonly GateDiagnostic[];
  /** With `typeErrors`: how its plan wrote each module, as the batch reported it. */
  readonly modules?: readonly SourceTargetModuleChangeV1[];
  /** The planned entries' origins, once the write's entries are ordered: the entry-order row is read from them. */
  readonly origins?: readonly ApplicationBatchOriginV1[];
  /** The planner's rewrite rows of a plan its preparation refused (`prepareBatch`'s `rewrites`). */
  readonly rewrites?: readonly ApplicationWriteRewriteRowV1[];
}
/** An `application_write` lowered at its basis: the batch its planner takes. */
type ApplicationLoweringV1 =
  | ApplicationRefusalV1
  | {
      readonly kind: "lowered";
      readonly batch: ApplicationBatchV1;
      readonly projection?: ApplicationProjectionV1;
      readonly origins?: readonly ApplicationBatchOriginV1[];
      /** The request's refactor entry (its only one), whose result names node ids. */
      readonly refactor?: ApplicationRefactorOperationV1;
      /** What recipe expansion added in its one reading (`expandApplicationRecipesV1`). */
      readonly rewrites?: readonly ApplicationWriteRewriteRowV1[];
    };
/** An `application_write` lowered and planned through the adapter: its one save, prepared. */
type ApplicationPreparationV1 =
  | ApplicationRefusalV1
  | {
      readonly kind: "unchanged";
      readonly application: NonNullable<SourceTargetResultV1["application"]>;
      /** The write's rewrite notices (`rewriteNotes`). */
      readonly notes?: readonly GateDiagnostic[];
      /** The planner's rewrite rows (a field add of fields already declared as sent). */
      readonly rewrites?: readonly ApplicationWriteRewriteRowV1[];
    }
  | {
      readonly kind: "prepared";
      readonly plan: JsonValue;
      readonly outcomes: Pick<
        TargetInvocation,
        "application" | "origins" | "skippedChecks" | "rewrites"
      >;
      readonly modules?: readonly SourceTargetModuleChangeV1[];
    };
/** What an invocation keeps of one prepared entry: a planner's other fields stay with the planner. */
function batchOutcome({
  changed,
  dropped,
  merged,
  removedChildren,
  cardHeaders,
  stale,
  restored,
  area,
  copiedArea,
  removal,
  collection,
  instance,
  name,
  declared,
  covered,
  assembly,
  refactor,
  moved,
  unlinked,
  unlinkedReason,
  unrendered,
  places,
  headers,
  enumMerges,
  replanned,
  blocked,
  lowContrast,
}: ApplicationBatchEntryOutcomeV1): ApplicationBatchEntryOutcomeV1 {
  return {
    changed,
    ...(lowContrast === undefined ? {} : { lowContrast }),
    ...(headers === undefined ? {} : { headers }),
    ...(enumMerges === undefined ? {} : { enumMerges }),
    ...(unlinked === undefined ? {} : { unlinked }),
    ...(unlinkedReason === undefined ? {} : { unlinkedReason }),
    ...(unrendered === undefined ? {} : { unrendered }),
    ...(places === undefined ? {} : { places }),
    ...(replanned === undefined ? {} : { replanned }),
    ...(blocked === undefined ? {} : { blocked }),
    ...(moved === undefined ? {} : { moved }),
    ...(dropped === undefined ? {} : { dropped }),
    ...(merged === undefined ? {} : { merged }),
    ...(removedChildren === undefined ? {} : { removedChildren }),
    ...(cardHeaders === undefined ? {} : { cardHeaders }),
    ...(stale === undefined ? {} : { stale }),
    ...(restored === undefined ? {} : { restored }),
    ...(area === undefined ? {} : { area }),
    ...(copiedArea === undefined ? {} : { copiedArea }),
    ...(removal === undefined ? {} : { removal }),
    ...(collection === undefined ? {} : { collection }),
    ...(instance === undefined ? {} : { instance }),
    ...(name === undefined ? {} : { name }),
    ...(declared === undefined ? {} : { declared }),
    ...(covered === undefined ? {} : { covered }),
    ...(assembly === undefined ? {} : { assembly }),
    ...(refactor === undefined ? {} : { refactor }),
  };
}
/** A refactor entry's node ids as an invocation keeps them, closed. */
function ownRefactorOutcome(
  value: unknown,
): NonNullable<ApplicationBatchEntryOutcomeV1["refactor"]> {
  const row = exactOwnRecord(value, [], ["renamed", "created"], "application write refactor");
  const renamed =
    row.renamed === undefined
      ? undefined
      : exactOwnRecord(row.renamed, ["from", "to"], [], "application write refactor rename");
  if (
    (renamed !== undefined &&
      (!isApplicationNodeIdV1(renamed.from) || !isApplicationNodeIdV1(renamed.to))) ||
    (row.created !== undefined && !isApplicationNodeIdV1(row.created))
  ) {
    throw new TypeError("application write refactor is invalid");
  }
  return {
    ...(renamed === undefined
      ? {}
      : {
          renamed: {
            from: renamed.from as ApplicationNodeIdV1,
            to: renamed.to as ApplicationNodeIdV1,
          },
        }),
    ...(row.created === undefined ? {} : { created: row.created as ApplicationNodeIdV1 }),
  };
}
/** What a batch create made (`instance`, or an assembly part), closed: a stub's has no instance id. */
function ownCreatedInstance(
  value: unknown,
): NonNullable<ApplicationBatchEntryOutcomeV1["instance"]> {
  const row = exactOwnRecord(
    value,
    ["root"],
    ["id", "collection"],
    "application write created instance",
  );
  if (
    !isApplicationNodeIdV1(row.root) ||
    (row.id !== undefined && (typeof row.id !== "string" || !/^i:[a-z0-9]+$/u.test(row.id))) ||
    (row.collection !== undefined && (typeof row.collection !== "string" || row.collection === ""))
  )
    throw new TypeError("application write created instance is invalid");
  return {
    ...(row.id === undefined ? {} : { id: row.id as string }),
    root: row.root,
    ...(row.collection === undefined ? {} : { collection: row.collection as string }),
  };
}
/** The children a create placed separately, closed. */
function ownDeclaredChildren(
  value: unknown,
): NonNullable<ApplicationBatchEntryOutcomeV1["declared"]> {
  if (!Array.isArray(value)) throw new TypeError("application write declared children are invalid");
  return value.map((item) => {
    const child = exactOwnRecord(
      item,
      ["slot", "name", "key"],
      [],
      "application write declared child",
    );
    if (
      typeof child.slot !== "string" ||
      typeof child.name !== "string" ||
      typeof child.key !== "string"
    )
      throw new TypeError("application write declared child is invalid");
    return { slot: child.slot, name: child.name, key: child.key };
  });
}
/** One part of a batch's created assembly, closed: a created part with its name and declared children, or a borrowed collection. */
function ownCreatedPart(value: unknown): ApplicationCreatedPartV1 {
  if (value !== null && typeof value === "object" && Object.hasOwn(value, "state")) {
    const row = exactOwnRecord(
      value,
      ["state", "collection"],
      [],
      "application write borrowed part",
    );
    if (row.state !== "borrowed" || typeof row.collection !== "string" || row.collection === "")
      throw new TypeError("application write borrowed part is invalid");
    return { state: "borrowed", collection: row.collection };
  }
  const row = exactOwnRecord(
    value,
    ["root", "name", "declared"],
    ["id", "collection"],
    "application write created part",
  );
  if (typeof row.name !== "string" || row.name === "")
    throw new TypeError("application write created part is invalid");
  return {
    ...ownCreatedInstance({
      root: row.root,
      ...(row.id === undefined ? {} : { id: row.id }),
      ...(row.collection === undefined ? {} : { collection: row.collection }),
    }),
    name: row.name,
    declared: ownDeclaredChildren(row.declared),
  };
}
/** An application write's entry outcomes as an invocation keeps them: at least one row, each closed. */
function ownApplicationOutcomes(value: unknown): readonly ApplicationBatchEntryOutcomeV1[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new TypeError("application write outcomes must be a non-empty array");
  return value.map((item): ApplicationBatchEntryOutcomeV1 => {
    const row = exactOwnRecord(
      item,
      ["changed"],
      [
        "dropped",
        "merged",
        "removedChildren",
        "cardHeaders",
        "stale",
        "restored",
        "area",
        "copiedArea",
        "removal",
        "collection",
        "instance",
        "name",
        "declared",
        "covered",
        "assembly",
        "refactor",
        "moved",
        "unlinked",
        "unlinkedReason",
        "unrendered",
        "places",
        "headers",
        "enumMerges",
        "replanned",
        "blocked",
        "lowContrast",
      ],
      "application write outcome",
    );
    if (
      typeof row.changed !== "boolean" ||
      (row.unrendered !== undefined && row.unrendered !== true) ||
      (row.places !== undefined && !applicationFieldPlacesFitV1(row.places)) ||
      (row.headers !== undefined && !applicationFieldHeadersFitV1(row.headers)) ||
      (row.enumMerges !== undefined && !enumValuesMergedFitV1(row.enumMerges)) ||
      (row.replanned !== undefined && !applicationReplannedFitV1(row.replanned)) ||
      (row.blocked !== undefined && !applicationBlockedFitV1(row.blocked)) ||
      (row.lowContrast !== undefined && !isAppLowContrastListV1(row.lowContrast)) ||
      (row.merged !== undefined && !applicationMergedFitV1(row.merged)) ||
      (row.removedChildren !== undefined && !applicationRemovedFitV1(row.removedChildren)) ||
      (row.cardHeaders !== undefined && !cardHiddenHeadersFitV1(row.cardHeaders)) ||
      (row.stale !== undefined && !applicationStaleFitV1(row.stale)) ||
      (row.restored !== undefined && !applicationRestoredFitV1(row.restored)) ||
      (row.unlinked !== undefined &&
        (!Array.isArray(row.unlinked) ||
          row.unlinked.length === 0 ||
          row.unlinked.some((path) => typeof path !== "string" || !path.startsWith("/")))) ||
      // Each unlinked page has its one reason.
      (row.unlinked === undefined) !== (row.unlinkedReason === undefined) ||
      (row.unlinkedReason !== undefined &&
        (row.unlinkedReason === null ||
          typeof row.unlinkedReason !== "object" ||
          Array.isArray(row.unlinkedReason) ||
          Object.keys(row.unlinkedReason).sort().join("\0") !==
            [...new Set(row.unlinked as string[])].sort().join("\0"))) ||
      (row.collection !== undefined &&
        (typeof row.collection !== "string" || row.collection === "")) ||
      (row.name !== undefined && (typeof row.name !== "string" || row.name === "")) ||
      (row.covered !== undefined && typeof row.covered !== "boolean") ||
      (row.copiedArea !== undefined && !isApplicationAreaSlugV1(row.copiedArea))
    )
      throw new TypeError("application write outcome is invalid");
    const assembly =
      row.assembly === undefined
        ? undefined
        : exactOwnRecord(row.assembly, ["id", "parts"], [], "application write created assembly");
    if (
      assembly !== undefined &&
      (typeof assembly.id !== "string" || !/^a:[a-z0-9]+$/u.test(assembly.id))
    )
      throw new TypeError("application write created assembly is invalid");
    const parts =
      assembly === undefined
        ? undefined
        : exactOwnRecord(
            assembly.parts,
            [],
            Object.keys(
              assembly.parts !== null && typeof assembly.parts === "object" ? assembly.parts : {},
            ),
            "application write created parts",
          );
    return {
      changed: row.changed,
      ...(row.dropped === undefined ? {} : { dropped: ownDropped(row.dropped) }),
      ...(row.merged === undefined
        ? {}
        : { merged: row.merged as NonNullable<ApplicationBatchEntryOutcomeV1["merged"]> }),
      ...(row.cardHeaders === undefined
        ? {}
        : {
            cardHeaders: row.cardHeaders as NonNullable<
              ApplicationBatchEntryOutcomeV1["cardHeaders"]
            >,
          }),
      ...(row.removedChildren === undefined
        ? {}
        : {
            removedChildren: row.removedChildren as NonNullable<
              ApplicationBatchEntryOutcomeV1["removedChildren"]
            >,
          }),
      ...(row.stale === undefined
        ? {}
        : { stale: row.stale as NonNullable<ApplicationBatchEntryOutcomeV1["stale"]> }),
      ...(row.restored === undefined
        ? {}
        : {
            restored: row.restored as NonNullable<ApplicationBatchEntryOutcomeV1["restored"]>,
          }),
      ...(row.area === undefined ? {} : { area: ownApplicationWriteLoweredEntryV1(row.area) }),
      ...(row.copiedArea === undefined ? {} : { copiedArea: row.copiedArea }),
      ...(row.removal === undefined ? {} : { removal: ownRemoval(row.removal) }),
      ...(row.collection === undefined ? {} : { collection: row.collection as string }),
      ...(row.instance === undefined ? {} : { instance: ownCreatedInstance(row.instance) }),
      ...(row.name === undefined ? {} : { name: row.name as string }),
      ...(row.declared === undefined ? {} : { declared: ownDeclaredChildren(row.declared) }),
      ...(row.covered === undefined ? {} : { covered: row.covered as boolean }),
      ...(assembly === undefined
        ? {}
        : {
            assembly: {
              id: assembly.id as string,
              parts: Object.fromEntries(
                Object.entries(parts!).map(([part, made]) => [part, ownCreatedPart(made)]),
              ),
            },
          }),
      ...(row.refactor === undefined ? {} : { refactor: ownRefactorOutcome(row.refactor) }),
      ...(row.moved === undefined
        ? {}
        : { moved: ownApplicationNodeHandleV1(row.moved, "application write moved element") }),
      ...(row.unlinked === undefined ? {} : { unlinked: [...(row.unlinked as string[])] }),
      ...(row.unlinkedReason === undefined
        ? {}
        : {
            unlinkedReason: Object.fromEntries(
              Object.entries(row.unlinkedReason as object).map(([path, reason]) => [
                path,
                ownUnlinkedReason(reason),
              ]),
            ),
          }),
      ...(row.unrendered === undefined ? {} : { unrendered: true as const }),
      ...(row.places === undefined
        ? {}
        : { places: row.places as readonly ApplicationFieldPlaceV1[] }),
      ...(row.headers === undefined
        ? {}
        : { headers: row.headers as NonNullable<ApplicationBatchEntryOutcomeV1["headers"]> }),
      ...(row.enumMerges === undefined
        ? {}
        : {
            enumMerges: row.enumMerges as NonNullable<ApplicationBatchEntryOutcomeV1["enumMerges"]>,
          }),
      ...(row.replanned === undefined
        ? {}
        : {
            replanned: row.replanned as NonNullable<ApplicationBatchEntryOutcomeV1["replanned"]>,
          }),
      ...(row.blocked === undefined
        ? {}
        : { blocked: row.blocked as NonNullable<ApplicationBatchEntryOutcomeV1["blocked"]> }),
      ...(row.lowContrast === undefined ? {} : { lowContrast: row.lowContrast }),
    };
  });
}
/** One page's `unlinkedReason`, closed: a reason kind with its modules, or `none`. */
function ownUnlinkedReason(value: unknown): ApplicationUnlinkedReasonV1 {
  const row = exactOwnRecord(value, ["kind"], ["modules"], "application write unlinked reason");
  if (row.kind === "none" && row.modules === undefined) return { kind: "none" };
  if (
    !(APPLICATION_UNLINKED_REASONS_V1 as readonly unknown[]).includes(row.kind) ||
    !Array.isArray(row.modules) ||
    row.modules.length === 0 ||
    row.modules.some((path) => typeof path !== "string" || path === "")
  )
    throw new TypeError("application write unlinked reason is invalid");
  return {
    kind: row.kind as (typeof APPLICATION_UNLINKED_REASONS_V1)[number],
    modules: [...(row.modules as string[])],
  };
}
/** Module changes of a catalog create or update: at least one row, each a closed arm of `SourceTargetModuleChangeV1`. */
function ownModules(value: unknown): readonly SourceTargetModuleChangeV1[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new TypeError("target module changes must be a non-empty array");
  const count = (field: unknown): field is number =>
    typeof field === "number" && Number.isSafeInteger(field) && field >= 0;
  return value.map((item): SourceTargetModuleChangeV1 => {
    const fields =
      item !== null && typeof item === "object" ? (item as Record<string, unknown>) : {};
    if (fields.change === "removed") {
      const row = exactOwnRecord(item, ["path", "change"], [], "target module change");
      if (typeof row.path !== "string" || row.path.length === 0)
        throw new TypeError("target module change is invalid");
      return { path: row.path, change: "removed" };
    }
    const shown = Object.hasOwn(fields, "diff")
      ? ["lineCount", "changedLines", "diff"]
      : ["lineCount", "utf8Bytes", "text", "shownLines", "continues"];
    const row = exactOwnRecord(
      item,
      ["path", "change", ...(fields.change === "reprinted" ? ["reason"] : []), ...shown],
      [],
      "target module change",
    );
    if (
      typeof row.path !== "string" ||
      row.path.length === 0 ||
      !["spliced", "reprinted", "created", "replaced"].includes(row.change as string) ||
      (row.change === "reprinted" && typeof row.reason !== "string") ||
      !count(row.lineCount) ||
      (row.change === "spliced" && !Object.hasOwn(row, "diff")) ||
      ((row.change === "created" || row.change === "replaced") && Object.hasOwn(row, "diff"))
    )
      throw new TypeError("target module change is invalid");
    if (Object.hasOwn(row, "diff")) {
      if (
        typeof row.diff !== "string" ||
        !Array.isArray(row.changedLines) ||
        !row.changedLines.every(
          (range: unknown) =>
            Array.isArray(range) && range.length === 2 && range.every((line) => count(line)),
        )
      )
        throw new TypeError("target module change diff is invalid");
    } else if (
      typeof row.text !== "string" ||
      !count(row.utf8Bytes) ||
      !count(row.shownLines) ||
      typeof row.continues !== "boolean"
    )
      throw new TypeError("target module change text is invalid");
    return JSON.parse(JSON.stringify(row)) as SourceTargetModuleChangeV1;
  });
}
function ownReplacementOutcomes(value: unknown): NonNullable<SourceTargetResultV1["replacements"]> {
  if (!Array.isArray(value) || value.length === 0 || value.length > 128)
    throw new TypeError("replacement outcomes must contain 1..128 rows");
  const next = new Map<string, number>();
  return value.map((item) => {
    const row = exactOwnRecord(
      item,
      ["path", "replacement", "matches", "changed"],
      ["skipped", "by"],
      "replacement outcome",
    );
    // A skipped replacement matched and changed nothing; `rewritten` and `merged` name an earlier one.
    const skipped = row.skipped as ReplacementSkipV1 | undefined;
    if (
      typeof row.path !== "string" ||
      row.path.length === 0 ||
      row.replacement !== (next.get(row.path) ?? 0) ||
      (skipped === undefined
        ? !Number.isSafeInteger(row.matches) ||
          (row.matches as number) < 1 ||
          row.changed !== row.matches ||
          row.by !== undefined
        : !["identical", "rewritten", "merged", "drafted"].includes(skipped) ||
          row.matches !== 0 ||
          row.changed !== 0 ||
          (skipped === "rewritten" || skipped === "merged"
            ? !Number.isSafeInteger(row.by) ||
              (row.by as number) < 0 ||
              (row.by as number) >= (row.replacement as number)
            : row.by !== undefined))
    )
      throw new TypeError("replacement outcome counts are invalid");
    next.set(row.path, (row.replacement as number) + 1);
    return {
      path: row.path,
      replacement: row.replacement as number,
      matches: row.matches as number,
      changed: row.changed as number,
      ...(skipped === undefined ? {} : { skipped }),
      ...(row.by === undefined ? {} : { by: row.by as number }),
    };
  });
}
function replacementOutcomes(
  replacements: SourceTargetResultV1["replacements"],
): Pick<SourceTargetResultV1, "replacements"> {
  return replacements === undefined || replacements.length === 0 ? {} : { replacements };
}
function ownRewrites(value: unknown): readonly RouterLinkRewriteV1[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 128)
    throw new TypeError("target invocation link rewrites must contain 1..128 rows");
  return value.map((item) => {
    const row = exactOwnRecord(item, ["path", "component", "elements"], [], "router link rewrite");
    if (
      typeof row.path !== "string" ||
      (row.component !== "A" && row.component !== "Link") ||
      !Number.isSafeInteger(row.elements) ||
      (row.elements as number) < 0
    )
      throw new TypeError("router link rewrite is invalid");
    return { path: row.path, component: row.component, elements: row.elements as number };
  });
}
function rewriteOutcomes(
  rewrites: readonly RouterLinkRewriteV1[] | undefined,
): Pick<TargetInvocation, "linkRewrites"> {
  return rewrites === undefined || rewrites.length === 0 ? {} : { linkRewrites: rewrites };
}
/** A draft key: the `b3:` hash of a conversation's attachment key (`attachment`). */
const DRAFT_ATTACHMENT = /^b3:[0-9a-f]{32}$/u;

function ownState(value: unknown): SourceTargetAuthoringStateV1 {
  const row = exactOwnRecord(
    value,
    ["target", "drafts", "invocations"],
    [],
    "source target authoring state",
  );
  const target = ownSourceTargetV1(row.target);
  const drafts: Record<string, TargetDraft> = Object.create(null) as Record<string, TargetDraft>;
  if (row.drafts === null || typeof row.drafts !== "object" || Array.isArray(row.drafts))
    throw new TypeError("target drafts must be a record");
  for (const [key, value] of Object.entries(row.drafts)) {
    if (!DRAFT_ATTACHMENT.test(key))
      throw new TypeError("target draft attachment identity is invalid");
    const dirty = (value as { readonly dirty?: unknown } | null)?.dirty === true;
    const draft = exactOwnRecord(
      value,
      dirty
        ? ["basis", "generation", "files", "changes", "dirty", "invalidated"]
        : ["basis", "generation", "dirty", "invalidated"],
      ["metadata", "refusal"],
      "target draft",
    );
    if (
      !Number.isSafeInteger(draft.generation) ||
      (draft.generation as number) < 0 ||
      typeof draft.dirty !== "boolean" ||
      typeof draft.invalidated !== "boolean" ||
      (!dirty && draft.invalidated)
    )
      throw new TypeError("target draft status is invalid");
    const common = {
      basis: ownSourceTargetBasisV1(draft.basis, target),
      generation: draft.generation as number,
      ...(draft.metadata === undefined
        ? {}
        : { metadata: parseRevisionMetadataInputV1(draft.metadata) }),
      ...(draft.refusal === undefined ? {} : { refusal: ownDraftRefusal(draft.refusal) }),
    };
    if (dirty) {
      const files = ownFiles(draft.files);
      drafts[key] = {
        ...common,
        files,
        changes: ownDraftChanges(draft.changes, files),
        dirty: true,
        invalidated: draft.invalidated as boolean,
      };
    } else drafts[key] = { ...common, dirty: false, invalidated: false };
  }
  if (
    row.invocations === null ||
    typeof row.invocations !== "object" ||
    Array.isArray(row.invocations)
  )
    throw new TypeError("target invocations must be a record");
  const invocations: Record<string, TargetInvocation> = Object.create(null) as Record<
    string,
    TargetInvocation
  >;
  for (const [key, value] of Object.entries(row.invocations)) {
    if (!isToolInvocationIdV1(key)) throw new TypeError("target invocation identity is invalid");
    const invocation = ownInvocation(value, target);
    if (drafts[invocation.attachment] === undefined)
      throw new TypeError("target invocation binding is invalid");
    invocations[key] = invocation;
  }
  // Owned invocations are frozen already.
  return Object.freeze({
    target: freezeJson(target),
    drafts: freezeJson(drafts),
    invocations: Object.freeze(invocations),
  });
}
/**
 * Owned invocations and the canonical target they were owned for: a state rebuilt around a stored
 * invocation (each mutation and save) owns only the invocations it adds.
 */
const OWNED_INVOCATIONS = new WeakMap<object, string>();
function ownInvocation(value: unknown, target: SourceTargetV1): TargetInvocation {
  const targetKey = canonicalJson(target);
  if (value !== null && typeof value === "object" && OWNED_INVOCATIONS.get(value) === targetKey)
    return value as TargetInvocation;
  const invocation = exactOwnRecord(
    value,
    ["fingerprint", "attachment", "basis"],
    [
      "result",
      "plan",
      "metadata",
      "created",
      "templates",
      "instance",
      "assembly",
      "dropped",
      "modules",
      "replacements",
      "linkRewrites",
      "application",
      "origins",
      "removal",
      "skippedChecks",
      "rewrites",
      "binding",
      "accepting",
      "routed",
      "related",
      "app",
    ],
    "target invocation",
  );
  if (
    typeof invocation.fingerprint !== "string" ||
    !/^b3:[0-9a-f]{32}$/u.test(invocation.fingerprint) ||
    (invocation.binding !== undefined &&
      (typeof invocation.binding !== "string" || !/^b3:[0-9a-f]{32}$/u.test(invocation.binding))) ||
    typeof invocation.attachment !== "string" ||
    (invocation.accepting !== undefined && invocation.accepting !== true) ||
    (invocation.routed !== undefined && !isApplicationRoutedMarkerV1(invocation.routed)) ||
    (invocation.related !== undefined && !applicationRelatedListsFitV1(invocation.related)) ||
    (invocation.app !== undefined && !isApplicationAppUpdateOutcomeV1(invocation.app))
  )
    throw new TypeError("target invocation binding is invalid");
  const result = invocation.result as SourceTargetResultV1 | undefined;
  if (result !== undefined) {
    exactOwnRecord(
      result,
      ["revision", "target", "basis", "status", "draft", "diagnostics"],
      [
        "savedBasis",
        "confirmation",
        "template",
        "templates",
        "instance",
        "assembly",
        "parts",
        "covered",
        "skippedChecks",
        "dropped",
        "modules",
        "persistence",
        "settledHead",
        "savedHead",
        "replacements",
        "application",
        "removal",
        "routed",
        "related",
        "app",
        "paths",
        "repeat",
      ],
      "target invocation result",
    );
    if (result.repeat !== undefined) {
      const repeat = exactOwnRecord(
        result.repeat,
        ["note"],
        ["draftUnchanged"],
        "target invocation result repeat",
      );
      if (
        typeof repeat.note !== "string" ||
        (repeat.draftUnchanged !== undefined && repeat.draftUnchanged !== true)
      )
        throw new TypeError("target invocation result repeat is invalid");
    }
    if (
      result.paths !== undefined &&
      !(
        Array.isArray(result.paths) &&
        result.paths.length > 0 &&
        result.paths.every((path) => typeof path === "string" && path.length > 0)
      )
    )
      throw new TypeError("target invocation result paths are invalid");
    if (result.routed !== undefined && !isApplicationRoutedMarkerV1(result.routed))
      throw new TypeError("target invocation result routed kind is invalid");
    if (result.related !== undefined && !applicationRelatedListsFitV1(result.related))
      throw new TypeError("target invocation result related lists are invalid");
    if (result.app !== undefined && !isApplicationAppUpdateOutcomeV1(result.app))
      throw new TypeError("target invocation result app settings are invalid");
    if (result.application !== undefined)
      exactOwnRecord(
        result.application,
        ["entries"],
        ["areaDiagnostics"],
        "target invocation application result",
      );
    if (
      result.revision !== 1 ||
      canonicalJson(ownSourceTargetV1(result.target)) !== canonicalJson(target)
    )
      throw new TypeError("target invocation result belongs to another target");
    ownSourceTargetBasisV1(result.basis, target);
    if (result.savedBasis !== undefined) ownSourceTargetBasisV1(result.savedBasis, target);
    // A program result reports its persistence with both heads, or none of them (an ended
    // program); a project result reports none. An ephemeral program has no saved head and a
    // durable one's saved head is its settled head.
    const reported = ["persistence", "settledHead", "savedHead"].filter((key) =>
      Object.hasOwn(result, key),
    ).length;
    const head = (value: unknown) =>
      value === null || (typeof value === "string" && /^mpr1_b3:[0-9a-f]{32}$/u.test(value));
    if (
      reported !== 0 &&
      (reported !== 3 ||
        target.kind !== "program" ||
        !head(result.settledHead) ||
        (result.persistence === "ephemeral"
          ? result.savedHead !== null
          : result.persistence !== "durable" || result.savedHead !== result.settledHead))
    ) {
      throw new TypeError("target invocation result heads are invalid");
    }
  }
  const ownSkippedChecks = (
    value: unknown,
  ): NonNullable<TargetTemplateOutcome["skippedChecks"]> => {
    const checks = exactOwnRecord(
      value,
      ["normalization", "moduleTypeChecks"],
      [],
      "template skipped checks",
    );
    if (
      ![checks.normalization, checks.moduleTypeChecks].every(
        (paths) => Array.isArray(paths) && paths.every((path) => typeof path === "string"),
      )
    ) {
      throw new TypeError("template skipped checks need source paths");
    }
    return {
      normalization: checks.normalization as string[],
      moduleTypeChecks: checks.moduleTypeChecks as string[],
    };
  };
  const ownDeclared = (rows: unknown) => {
    if (!Array.isArray(rows))
      throw new TypeError("target invocation declarations must be an array");
    return rows.map((item) => {
      const child = exactOwnRecord(
        item,
        ["slot", "name", "key"],
        [],
        "target invocation declared child",
      );
      if (
        typeof child.slot !== "string" ||
        typeof child.name !== "string" ||
        typeof child.key !== "string"
      )
        throw new TypeError("target invocation declared child is invalid");
      return { slot: child.slot, name: child.name, key: child.key };
    });
  };
  /** A created assembly's outcome: its identity and parts. */
  const ownAssemblyOutcome = (
    value: unknown,
  ): Extract<TargetTemplateOutcome, { readonly assembly: unknown }> => {
    const row = exactOwnRecord(
      value,
      ["covered", "assembly", "parts"],
      ["skippedChecks"],
      "target invocation assembly",
    );
    const assembly = exactOwnRecord(
      row.assembly,
      ["id", "path", "blueprint", "params"],
      [],
      "target invocation assembly identity",
    );
    const blueprint = exactOwnRecord(
      assembly.blueprint,
      ["name", "version"],
      [],
      "target invocation assembly blueprint",
    );
    if (
      typeof row.covered !== "boolean" ||
      typeof assembly.id !== "string" ||
      !/^a:[a-z0-9]+$/u.test(assembly.id) ||
      typeof assembly.path !== "string" ||
      typeof blueprint.name !== "string" ||
      typeof blueprint.version !== "string" ||
      typeof assembly.params !== "object" ||
      assembly.params === null ||
      Array.isArray(assembly.params) ||
      !Array.isArray(row.parts) ||
      row.parts.length === 0
    )
      throw new TypeError("target invocation assembly is invalid");
    const parts = row.parts.map(
      (item): Extract<TargetTemplateOutcome, { readonly assembly: unknown }>["parts"][number] => {
        // A borrowed collection part.
        if (typeof item === "object" && item !== null && Object.hasOwn(item, "state")) {
          const borrowed = exactOwnRecord(
            item,
            ["part", "state", "collection"],
            [],
            "target invocation borrowed part",
          );
          if (
            typeof borrowed.part !== "string" ||
            borrowed.state !== "borrowed" ||
            typeof borrowed.collection !== "string"
          ) {
            throw new TypeError("target invocation borrowed part is invalid");
          }
          return { part: borrowed.part, state: "borrowed", collection: borrowed.collection };
        }
        const part = exactOwnRecord(
          item,
          ["part", "instance", "name", "declared"],
          ["link"],
          "target invocation template part",
        );
        if (
          typeof part.part !== "string" ||
          typeof part.instance !== "string" ||
          typeof part.name !== "string" ||
          (part.link !== undefined &&
            part.link !== "added" &&
            part.link !== "listed" &&
            part.link !== "absent")
        )
          throw new TypeError("target invocation template part is invalid");
        return {
          part: part.part,
          instance: part.instance,
          name: part.name,
          declared: ownDeclared(part.declared),
          ...(part.link === undefined ? {} : { link: part.link as "added" | "listed" | "absent" }),
        };
      },
    );
    return {
      covered: row.covered,
      ...(row.skippedChecks === undefined
        ? {}
        : { skippedChecks: ownSkippedChecks(row.skippedChecks) }),
      assembly: {
        id: assembly.id,
        path: assembly.path,
        blueprint: { name: blueprint.name, version: blueprint.version },
        params: assembly.params as Extract<
          TargetTemplateOutcome,
          { readonly assembly: unknown }
        >["assembly"]["params"],
      },
      parts,
    };
  };
  const ownTemplate = (value: unknown): TargetTemplateOutcome => {
    if (typeof value === "object" && value !== null && Object.hasOwn(value, "assembly"))
      return ownAssemblyOutcome(value);
    const row = exactOwnRecord(
      value,
      ["instance", "name", "covered", "declared"],
      ["skippedChecks", "link", "unrendered"],
      "target invocation template",
    );
    if (
      typeof row.instance !== "string" ||
      !/^i:[a-z0-9]+$/u.test(row.instance) ||
      typeof row.name !== "string" ||
      typeof row.covered !== "boolean" ||
      (row.unrendered !== undefined && row.unrendered !== true) ||
      (row.link !== undefined &&
        row.link !== "added" &&
        row.link !== "listed" &&
        row.link !== "absent")
    ) {
      throw new TypeError("target invocation template is invalid");
    }
    return {
      instance: row.instance,
      name: row.name,
      covered: row.covered,
      ...(row.skippedChecks === undefined
        ? {}
        : { skippedChecks: ownSkippedChecks(row.skippedChecks) }),
      ...(row.link === undefined ? {} : { link: row.link as "added" | "listed" | "absent" }),
      ...(row.unrendered === undefined ? {} : { unrendered: true as const }),
      declared: ownDeclared(row.declared),
    };
  };
  const created = invocation.created === undefined ? undefined : ownTemplate(invocation.created);
  if (
    invocation.instance !== undefined &&
    (typeof invocation.instance !== "string" || !/^i:[a-z0-9]+$/u.test(invocation.instance))
  ) {
    throw new TypeError("target invocation instance is invalid");
  }
  const changedAssembly =
    invocation.assembly === undefined
      ? undefined
      : exactOwnRecord(
          invocation.assembly,
          ["id"],
          ["part"],
          "target invocation assembly reference",
        );
  if (
    changedAssembly !== undefined &&
    (typeof changedAssembly.id !== "string" ||
      !/^a:[a-z0-9]+$/u.test(changedAssembly.id) ||
      (changedAssembly.part !== undefined && typeof changedAssembly.part !== "string"))
  )
    throw new TypeError("target invocation assembly reference is invalid");
  if (
    invocation.templates !== undefined &&
    (!Array.isArray(invocation.templates) || invocation.templates.length === 0)
  ) {
    throw new TypeError("target invocation templates are invalid");
  }
  const templates =
    invocation.templates === undefined
      ? undefined
      : (invocation.templates as unknown[]).map(ownTemplate);
  const dropped = invocation.dropped === undefined ? undefined : ownDropped(invocation.dropped);
  if (result?.dropped !== undefined) ownDropped(result.dropped);
  const modules = invocation.modules === undefined ? undefined : ownModules(invocation.modules);
  if (result?.modules !== undefined) ownModules(result.modules);
  const application =
    invocation.application === undefined
      ? undefined
      : ownApplicationOutcomes(invocation.application);
  const origins =
    invocation.origins === undefined ? undefined : ownApplicationBatchOriginsV1(invocation.origins);
  if (origins !== undefined && origins.length !== application?.length)
    throw new TypeError("target invocation origins name another batch");
  const skippedChecks =
    invocation.skippedChecks === undefined ? undefined : ownSkippedChecks(invocation.skippedChecks);
  const rewrites =
    invocation.rewrites === undefined
      ? undefined
      : ownApplicationWriteRewriteRowsV1(invocation.rewrites);
  const removal = invocation.removal === undefined ? undefined : ownRemoval(invocation.removal);
  if (result?.removal !== undefined) ownRemoval(result.removal);
  const replacements =
    invocation.replacements === undefined
      ? undefined
      : ownReplacementOutcomes(invocation.replacements);
  if (result?.replacements !== undefined) ownReplacementOutcomes(result.replacements);
  const linkRewrites =
    invocation.linkRewrites === undefined ? undefined : ownRewrites(invocation.linkRewrites);
  const owned: TargetInvocation = freezeJson({
    ...(replacements === undefined ? {} : { replacements }),
    ...(linkRewrites === undefined ? {} : { linkRewrites }),
    fingerprint: invocation.fingerprint,
    ...(invocation.binding === undefined ? {} : { binding: invocation.binding as string }),
    attachment: invocation.attachment,
    basis: ownSourceTargetBasisV1(invocation.basis, target),
    ...(result === undefined ? {} : { result }),
    ...(invocation.plan === undefined ? {} : { plan: invocation.plan as JsonValue }),
    ...(invocation.metadata === undefined
      ? {}
      : { metadata: parseRevisionMetadataInputV1(invocation.metadata) }),
    ...(created === undefined ? {} : { created }),
    ...(templates === undefined ? {} : { templates }),
    ...(invocation.instance === undefined ? {} : { instance: invocation.instance as string }),
    ...(changedAssembly === undefined
      ? {}
      : {
          assembly: {
            id: changedAssembly.id as string,
            ...(changedAssembly.part === undefined ? {} : { part: changedAssembly.part as string }),
          },
        }),
    ...(dropped === undefined ? {} : { dropped }),
    ...(modules === undefined ? {} : { modules }),
    ...(application === undefined ? {} : { application }),
    ...(origins === undefined ? {} : { origins }),
    ...(removal === undefined ? {} : { removal }),
    ...(invocation.routed === undefined
      ? {}
      : { routed: invocation.routed as ApplicationRoutedMarkerV1 }),
    ...(invocation.related === undefined
      ? {}
      : { related: invocation.related as readonly ApplicationRelatedListV1[] }),
    ...(invocation.app === undefined
      ? {}
      : { app: invocation.app as ApplicationAppUpdateOutcomeV1 }),
    ...(skippedChecks === undefined ? {} : { skippedChecks }),
    ...(rewrites === undefined ? {} : { rewrites }),
    ...(invocation.accepting === true ? { accepting: true as const } : {}),
  });
  OWNED_INVOCATIONS.set(owned, targetKey);
  return owned;
}
/** Owns a complete authoring state: drafts and every retained invocation. */
export const ownSourceTargetAuthoringStateV1: (value: unknown) => SourceTargetAuthoringStateV1 =
  ownState;
export function sourceTargetAuthoringKeyV1(target: SourceTargetV1): string {
  return hashCanonicalId("b3:", UTF8.encode(canonicalJson(ownSourceTargetV1(target))));
}
/**
 * The state record: drafts, a dirty one by its changes against its basis (without its files), and
 * each settled invocation by its record's digest.
 */
export interface StoredAuthoringStateV1 {
  readonly target: JsonValue;
  readonly drafts: JsonValue;
  readonly invocations: Readonly<Record<string, `b3:${string}`>>;
}
const RECORD_BYTES = 32 * 1024 * 1024;
// The state record is owned whole once its invocations are read and its dirty drafts' basis files
// applied (`ownState`); here only its index.
export const SOURCE_TARGET_AUTHORING_STATE_CODEC_V2: AtomicEnvelopeCodec<StoredAuthoringStateV1> = {
  // 2: a clean draft is stored by its basis, without files.
  // 3: the pending invocation is stored in the state, not as its own record.
  // 4: kept in two slot files with a sequence (`FsSlottedEnvelopeStore`), not by rename.
  // 5: a dirty draft is stored as its changes against its basis, not as its complete files.
  // 6: a project plan carries no revision metadata; the pending invocation stores it beside the plan.
  // 7: no pending invocation (the commit records the invocation key), and no project `saved` record.
  // 8: a draft may carry its refusal record (`refusal`).
  format: 8,
  kind: "source-target-authoring-v2",
  maxBytes: RECORD_BYTES,
  own(value) {
    const row = exactOwnRecord(
      value,
      ["target", "drafts", "invocations"],
      [],
      "source target authoring state",
    );
    const index = exactOwnRecord(
      row.invocations,
      [],
      Object.keys(row.invocations ?? {}),
      "target invocation index",
    );
    for (const [id, digest] of Object.entries(index)) {
      if (
        !isToolInvocationIdV1(id) ||
        typeof digest !== "string" ||
        !/^b3:[0-9a-f]{32}$/u.test(digest)
      )
        throw new TypeError("target invocation index is invalid");
    }
    return {
      target: row.target as JsonValue,
      drafts: row.drafts as JsonValue,
      invocations: index as Record<string, `b3:${string}`>,
    };
  },
};
export interface StoredInvocationV1 {
  readonly id: ToolInvocationIdV1;
  readonly invocation: TargetInvocation;
}
export function sourceTargetInvocationCodecV1(
  target: SourceTargetV1,
): AtomicEnvelopeCodec<StoredInvocationV1> {
  return {
    // 2: module changes carry their line counts and changed lines, and created text bounded.
    // 3: a routed `application_write` keeps its entry's kind on the invocation and its results.
    // 4: an application write outcome no longer lists the components a page at `/` took the route from.
    // 5: a project plan carries no revision metadata; the invocation stores it beside the plan.
    // 6: batch origins carry a CRUD create's related lists (`related`, `appended`), and a routed CRUD create its `related`.
    // 7: a saved result of a draft carries the draft's changed `paths`.
    // 8: a refused result may carry `repeat`.
    // 9: an application write outcome's unlinked pages carry `unlinkedReason`.
    // 10: an application write's invocation may carry the short handles it resolved (`shortHandles`).
    // 11: a batch origin's related list may be planned on a page the batch creates (`{field, collection}`).
    // 12: an `app.update`'s invocation and results carry its settings and low-contrast pairs (`app`).
    // 13: a batched `app.update`'s outcome may carry its low-contrast pairs (`lowContrast`).
    // 14: an `app.update`'s settings read carries the config's `navLayout`.
    // 15: a field add's outcome may carry the column headers it gave (`headers`).
    // 16: the short handles an application write resolved are its `readings`, which also hold near-member addresses.
    // 17: an application write's invocation may carry the rewrites it was planned with (`rewrites`).
    // 18: a source edit's replacement outcome may be skipped (`skipped`, `by`).
    // 19: a source write's invocation may carry its Router link rewrites (`linkRewrites`).
    // 20: a skipped replacement outcome may be `merged` or `drafted`.
    // 21: a field add's outcome may carry the enum values its rename merged (`enumMerges`).
    // 22: an entry outcome may carry the recorded field lists it left undeclared fields out of (`stale`).
    // 23: a create's declared child carries its child key (`key`).
    // 24: an entry outcome may carry the fields it put back in a hand-edited declaration (`restored`).
    // 25: an entry outcome may carry the cards lists whose column headers it hid (`cardHeaders`).
    // 26: a reading is only `near-member`: a short handle without base refuses.
    // 27: an application write's invocation carries no `readings`: an address it does not hold refuses.
    // 28: a low-contrast pair carries the color its repair moves (`move`).
    format: 28,
    kind: "source-target-invocation-v1",
    maxBytes: RECORD_BYTES,
    own(value) {
      const row = exactOwnRecord(value, ["id", "invocation"], [], "stored target invocation");
      if (!isToolInvocationIdV1(row.id))
        throw new TypeError("target invocation identity is invalid");
      return { id: row.id, invocation: ownInvocation(row.invocation, target) };
    },
  };
}
/**
 * `.karst/outcomes/source-targets/<key>/`: the state record in the slot files `state.0.json` and
 * `state.1.json` (`FsSlottedEnvelopeStore`), and each settled invocation in
 * `invocations/<hex of its digest>.json`, so a mutation writes only the invocations it settled or
 * changed. A project's `saved` results are never written: history's commit records the invocation
 * key, and the coordinator rebuilds a reduced result from it. A replacement writes the new
 * invocation records (each by temporary file and rename, since its name is its content's digest),
 * then the state record that names them, then deletes the records it superseded; a load deletes
 * records no state names (a replacement cut short). The backing is its directory's only writer, so
 * it keeps the last state it read or wrote, and a held state over it until the next replacement
 * writes it. A failed replacement drops both, and the next read loads the directory again.
 *
 * A dirty draft is stored as its changes against its basis; a load applies them to the basis files
 * the target's adapter reads from history (`basisFiles`), which retains every basis a draft can
 * name. A dirty draft whose basis history no longer holds (`SourceTargetBasisGoneErrorV1`) is
 * dropped on its own: it loads as a clean draft of the next generation at that basis, the load
 * stores that at once, counts it (`project-service.source-target.draft.basis-unreadable`) and
 * reports it to `onDroppedDraft`; the rest of the state loads as written. Any other read failure,
 * or no reader, fails the load and writes nothing, so the next read tries again.
 *
 * The state is working state (`openWorkingState`): a load that finds content it cannot read (a
 * slot of another format or kind, an unowned state, a named invocation record missing or
 * unreadable) moves the directory's files into `unreadable-<time>/`, reports it to `onSetAside`
 * and loads empty, so every draft is a clean one at the accepted head. An I/O failure, and a basis
 * read that fails, fail the load as above.
 */
export function createFsSourceTargetAuthoringBackingV1(
  directory: string,
  target: SourceTargetV1,
  options: AtomicEnvelopeStoreOptions = {},
  basis?: Pick<SourceTargetAdapterV1, "basisFiles">,
  onDroppedDraft?: (dropped: { readonly attachment: string; readonly reason: string }) => void,
  onSetAside?: (aside: WorkingStateSetAside) => void,
): SourceTargetAuthoringBackingV1 {
  const root = resolve(directory, "outcomes", "source-targets", sourceTargetAuthoringKeyV1(target));
  const records = join(root, "invocations");
  const fileSystem = options.fileSystem ?? nodeAtomicFileSystem;
  const stateStore = new FsSlottedEnvelopeStore(
    root,
    "state",
    SOURCE_TARGET_AUTHORING_STATE_CODEC_V2,
    options,
  );
  const codec = sourceTargetInvocationCodecV1(target);
  const recordStore = (digest: `b3:${string}`) =>
    new FsAtomicEnvelopeStore(join(records, `${digest.slice(3)}.json`), codec, options);
  interface Known {
    readonly state: SourceTargetAuthoringStateV1;
    readonly digests: ReadonlyMap<string, `b3:${string}`>;
  }
  let known: Promise<Known | null> | undefined;
  const unlinkQuietly = async (name: string) => {
    try {
      await fileSystem.unlink(join(records, name));
    } catch (error) {
      if ((error as { code?: unknown }).code !== "ENOENT") throw error;
    }
  };
  /** Stored drafts with each dirty draft's files: its changes applied to its basis files. */
  async function storedDrafts(
    drafts: JsonValue,
    dropped: { attachment: string; reason: string }[],
  ): Promise<JsonValue> {
    if (drafts === null || typeof drafts !== "object" || Array.isArray(drafts)) return drafts;
    const loaded: Record<string, JsonValue> = {};
    for (const [key, draft] of Object.entries(drafts)) {
      if ((draft as { readonly dirty?: unknown } | null)?.dirty !== true) {
        loaded[key] = draft;
        continue;
      }
      const stored = draft as {
        readonly changes?: unknown;
        readonly basis?: unknown;
        readonly generation?: unknown;
      };
      let owned: {
        readonly basis: SourceTargetBasisV1;
        readonly changes: readonly SourceTargetDraftChangeV1[];
      };
      try {
        owned = {
          basis: ownSourceTargetBasisV1(stored.basis, target),
          changes: ownDraftChanges(stored.changes),
        };
      } catch (error) {
        throw new AtomicRecordError(
          SOURCE_TARGET_AUTHORING_STATE_CODEC_V2.kind,
          `dirty draft ${key} is malformed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      let basisFiles: readonly TargetSourceFileV1[];
      try {
        if (basis?.basisFiles === undefined) throw new TypeError("no basis reader");
        basisFiles = await basis.basisFiles(owned.basis);
      } catch (error) {
        // A read that failed (or no reader) fails the load and writes nothing: the next read tries
        // again, and the draft is kept.
        // Not the record's content: the record is kept (`unreadableContent`).
        if (!(error instanceof SourceTargetBasisGoneErrorV1))
          throw new Error(
            `${SOURCE_TARGET_AUTHORING_STATE_CODEC_V2.kind}: dirty draft ${key} cannot be read against its basis: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          );
        // History no longer holds the basis, so only this draft is lost: it loads as a clean draft
        // of the next generation at its basis, which the next observation moves to the accepted
        // head. Other attachments' drafts and every stored invocation load as written.
        workCount("project-service.source-target.draft.basis-unreadable");
        dropped.push({
          attachment: key,
          reason: error instanceof Error ? error.message : String(error),
        });
        loaded[key] = {
          basis: stored.basis as JsonValue,
          generation:
            typeof stored.generation === "number"
              ? stored.generation + 1
              : (stored.generation as JsonValue),
          dirty: false,
          invalidated: false,
        };
        continue;
      }
      const files = appliedDraftChanges(basisFiles, owned.changes);
      loaded[key] = {
        ...(draft as Record<string, JsonValue>),
        files: files as unknown as JsonValue,
      };
    }
    return loaded;
  }
  /** The state record's drafts: a dirty one without its files. */
  const storedForm = (drafts: SourceTargetAuthoringStateV1["drafts"]): JsonValue =>
    Object.fromEntries(
      Object.entries(drafts).map(([key, draft]) => {
        if (!draft.dirty) return [key, draft];
        const { files: _files, ...stored } = draft;
        return [key, stored];
      }),
    ) as unknown as JsonValue;
  async function load(): Promise<Known | null> {
    const stored = await stateStore.read();
    if (stored === null) return null;
    const invocations: Record<string, TargetInvocation> = {};
    const digests = new Map<string, `b3:${string}`>();
    for (const [id, digest] of Object.entries(stored.invocations)) {
      const record = await recordStore(digest).read();
      if (record === null || record.id !== id || canonicalDigest(record) !== digest) {
        throw new AtomicRecordError(
          SOURCE_TARGET_AUTHORING_STATE_CODEC_V2.kind,
          `invocation ${id} has no record of digest ${digest}`,
        );
      }
      invocations[id] = record.invocation;
      digests.set(id, digest);
    }
    const dropped: { attachment: string; reason: string }[] = [];
    const drafts = await storedDrafts(stored.drafts, dropped);
    let state: SourceTargetAuthoringStateV1;
    try {
      state = ownState({ target: stored.target, drafts, invocations });
    } catch (error) {
      throw new AtomicRecordError(
        SOURCE_TARGET_AUTHORING_STATE_CODEC_V2.kind,
        `state is not owned: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (dropped.length > 0) {
      // The state is stored without the dropped drafts now, so a drop is reported once.
      await stateStore.replace({ ...stored, drafts: storedForm(state.drafts) });
      for (const row of dropped) onDroppedDraft?.(row);
    }
    const named = new Set([...digests.values()].map((digest) => `${digest.slice(3)}.json`));
    let present: readonly string[] = [];
    try {
      present = await readdir(records);
    } catch (error) {
      if ((error as { code?: unknown }).code !== "ENOENT") throw error;
    }
    for (const name of present) if (!named.has(name)) await unlinkQuietly(name);
    return { state, digests };
  }
  const current = () =>
    (known ??= openWorkingState({
      karstDirectory: directory,
      directory: root,
      // The invocation records first and the state slots last.
      entries: () => workingStateEntries(root, ["state.0.json", "state.1.json"]),
      open: load,
      label: `Unfinished edit drafts${target.kind === "project" ? "" : ` of program ${target.programId}`}`,
      ...(onSetAside === undefined ? {} : { onSetAside }),
    }).catch((error: unknown) => {
      known = undefined;
      throw error;
    }));
  /** A state held since the last write (`hold`); `known` stays the last state read or written. */
  let held: SourceTargetAuthoringStateV1 | undefined;
  /** A project's saved result is history's to answer, not the state record's. */
  const written = (invocation: TargetInvocation) =>
    target.kind !== "project" || invocation.result?.status !== "saved";
  /** The record of a settled invocation, written by temporary file and rename; its digest. */
  const writeRecord = async (id: string, invocation: TargetInvocation) => {
    const record: StoredInvocationV1 = { id: id as ToolInvocationIdV1, invocation };
    const digest = canonicalDigest(record);
    // Named by its content: a rename over a record of this digest leaves the same bytes.
    await recordStore(digest).replace(record);
    return digest;
  };
  return {
    read: async () => held ?? (await current())?.state ?? null,
    async hold(value) {
      const state = ownState(value);
      await current();
      held = state;
    },
    async replace(value) {
      const state = ownState(value);
      held = undefined;
      try {
        // Records are compared with what was last written.
        const before = await current();
        const digests = new Map<string, `b3:${string}`>();
        for (const [id, invocation] of Object.entries(state.invocations)) {
          if (!written(invocation)) continue;
          const digest =
            (before?.state.invocations[id] === invocation ? before.digests.get(id) : undefined) ??
            (await writeRecord(id, invocation));
          digests.set(id, digest);
        }
        const replaced = await stateStore.replace({
          target: state.target as unknown as JsonValue,
          drafts: storedForm(state.drafts),
          invocations: Object.fromEntries(digests),
        });
        known = Promise.resolve({ state, digests });
        // The state no longer names them; a record left behind is deleted at the next load.
        const kept = new Set(digests.values());
        for (const digest of before?.digests.values() ?? []) {
          if (!kept.has(digest))
            await unlinkQuietly(`${digest.slice(3)}.json`).catch(() => undefined);
        }
        return replaced;
      } catch (error) {
        known = undefined;
        throw error;
      }
    },
  };
}
/** A live ephemeral program's state: owned, never encoded. */
export function createMemorySourceTargetAuthoringBackingV1(): SourceTargetAuthoringBackingV1 {
  let state: SourceTargetAuthoringStateV1 | null = null;
  return {
    read: async () => state,
    async replace(value) {
      state = ownState(value);
    },
    async hold(value) {
      state = ownState(value);
    },
  };
}
function sameBasis(left: SourceTargetBasisV1, right: SourceTargetBasisV1): boolean {
  return canonicalJson(left) === canonicalJson(right);
}
/**
 * The preparation input of a save (`SourceTargetCallInputKeyV1`), which its call session compares
 * with the step running at its arrival and with the candidate it adopts: an `application_write`
 * batch's host-owned operations, or a source request (its renames and answers are declared on the
 * plan, apart from the key). Undefined for any other save (an accept, a catalog operation), which
 * no candidate equals, and for a request owning refuses. An `application_write` entry the save
 * routes on its turn keeps its batch key for the arrival only: the routed save adopts nothing
 * (`mutate`).
 */
function saveCallInputKey(
  request: SourceTargetAuthoringRequestV1,
): SourceTargetCallInputKeyV1 | undefined {
  try {
    if (request.operation === "application-write" && request.applicationWrite !== undefined) {
      const owned = ownApplicationWriteRequestV1(request.applicationWrite, {
        host: true,
        ...(request.routable === true ? { routable: true as const } : {}),
      });
      return applicationCallInputKeyV1(owned.operations);
    }
    if (request.adapter === undefined) return undefined;
    return sourceCallInputKeyV1({
      adapter: request.adapter,
      request: request.adapter.ownRequest(request.request),
    });
  } catch {
    return undefined;
  }
}
/** Subject labels a KST_PREVIEW_ANSWERS_AT_SAVE note names; `count` is how many subjects there are in all. */
const NOTED_SUBJECTS = 8;
function notedSubjects(subjects: readonly AdmissionReasonSubjectV1[]) {
  return {
    subjects: subjects.slice(0, NOTED_SUBJECTS).map((subject) => subject.label),
    count: subjects.length,
  };
}
/**
 * The person's `answer_preview` answers during a call's preview, merged into the parts a replay
 * re-sends (design karstbox-replays D23): `consent`, derived from the subjects answered, once a
 * question asked admission (false once a subject was declined); the misfit choices by misfit id
 * and the rename answers by rename question id; each left out when none. A delete's selection is
 * not among them: `answer_preview` sends none, the server stores the one its question listed.
 */
function previewAnswerPool(answers: SourceTargetPreviewAnswersV1 | undefined) {
  if (answers === undefined) return {};
  const consented = answers.allowed.size > 0 || answers.declined.size > 0;
  return {
    ...(consented ? { consent: answers.declined.size === 0 } : {}),
    ...(Object.keys(answers.choices).length === 0 ? {} : { choices: answers.choices }),
    ...(Object.keys(answers.renames).length === 0 ? {} : { renames: answers.renames }),
  };
}
/**
 * KST_PREVIEW_ANSWERS_AT_SAVE `applied`: the save carried the person's preview answers. `covered` is the consent's
 * coverage when it approved the reasons; `answers` what the person answered during the call.
 * Undefined when the save carried neither a consent nor a misfit or rename answer (a consent its
 * save did not ask for, or one a relayed confirmation stood in for, is not noted).
 */
function appliedPreviewAnswersNote(
  covered: SourceTargetConfirmationCoverageV1 | undefined,
  answers: SourceTargetPreviewAnswersV1 | undefined,
): GateDiagnostic | undefined {
  const pool = previewAnswerPool(answers);
  if (covered === undefined && pool.choices === undefined && pool.renames === undefined)
    return undefined;
  return diagnostic(
    "KST_PREVIEW_ANSWERS_AT_SAVE",
    "Saved with the answers the person gave during this call's preview; nothing was asked again",
    "review-preview-answers",
    {
      reason: "applied",
      reasons: covered?.reasons ?? [],
      ...notedSubjects(covered?.subjects ?? []),
      ...pool,
    },
  );
}
/**
 * KST_PREVIEW_ANSWERS_AT_SAVE `declined`: the person declined, during this call's preview, what the save would
 * change; `answers` is what they answered during the call.
 */
function declinedPreviewAnswersNote(
  subjects: readonly AdmissionReasonSubjectV1[],
  answers: SourceTargetPreviewAnswersV1 | undefined,
): GateDiagnostic {
  return diagnostic(
    "KST_PREVIEW_ANSWERS_AT_SAVE",
    "The person declined, during this call's preview, a change this save still makes or cannot show it no longer makes; nothing was saved. Leave those objects as they are, or ask the person",
    "review-preview-answers",
    { reason: "declined", ...notedSubjects(subjects), ...previewAnswerPool(answers) },
  );
}
/** What a row's own value is written as in a `data_update` example, by the misfit's `set-value` input. */
const ROW_VALUE_EXAMPLE: Readonly<
  Record<
    Exclude<Extract<HistoryShapeMisfitOptionV1, { readonly input: unknown }>["input"], "values">,
    string
  >
> = {
  string: `"<its text>"`,
  number: "<its number>",
  boolean: "<true or false>",
  date: `"<its date, YYYY-MM-DD>"`,
  json: "<its JSON value>",
};
/**
 * KST_REQUIRED_FIELD_ROW_VALUES for each `not-null` misfit that offers a typed `set-value` (no
 * blob or reference field): the person's options give every row one value or delete them, so the
 * note gives the agent's steps that keep each row's own value: save the field optional, fill each
 * row with `data_update` (filling an empty value runs at once), then make it required. `dirty`:
 * the held change stays in the draft, which the first step edits; else the write is sent again.
 */
function requiredFieldRowValuesNotes(
  misfits: readonly HistoryShapeMisfitV1[],
  dirty: boolean,
): GateDiagnostic[] {
  return misfits.flatMap(({ kind, entity, field, rows, options }) => {
    const input = options.find(
      (option): option is Extract<typeof option, { readonly input: unknown }> =>
        option.action === "set-value" && "input" in option,
    );
    if (kind !== "not-null" || input === undefined) return [];
    const collection = JSON.stringify(entity);
    const value =
      input.input === "values"
        ? `[<its values, such as ${JSON.stringify(input.values[0])}>]`
        : ROW_VALUE_EXAMPLE[input.input];
    const data = `{${JSON.stringify(field)}:${value}}`;
    const optional = dirty
      ? `1. Edit the pending change (the draft keeps it) so ${field} is declared without required: true, and declare again any field you read the old values from; that save asks nothing. `
      : `1. Send the write again with ${field} without required: true; that save asks nothing. `;
    return [
      diagnostic(
        "KST_REQUIRED_FIELD_ROW_VALUES",
        `${rows} ${entity} rows have no ${field}, which this change makes required. This confirmation can only give every row the same value or delete those rows, and only the person answers it. ` +
          "To give each row its own value instead: " +
          optional +
          `2. If data_find is not loaded, call load_tools with {"groups":["data"]}. Call data_find with collection ${collection}; once the save is live it lists every row with its id, and the ${rows} rows without a value show ${field}: null (if no row shows ${field} yet, call data_find again; pass nextOffset as offset for more rows). ` +
          `For each row, call data_update with collection ${collection}, where {"id":{"equals":"<that row's id>"}} and data ${data}; filling an empty value runs at once. ` +
          `Rows that take the same value can share one call with where {"id":{"in":[<their ids>]}}. ` +
          `3. Edit the collection's declaration in source: declare ${field} with required: true and remove the field it replaced, if any. ` +
          'Check: step 3 returns status "saved" (or asks to delete the removed field\'s values, when data.database.removedData is "delete").',
        "fill-required-field-per-row",
        { entity, field, rows },
      ),
    ];
  });
}
/** The consent a save carries from the call's preview answers, with the keep-one digests they hold. */
function carriedConsent(answers: SourceTargetPreviewAnswersV1): SourceTargetCarriedConsentV1 {
  return Object.keys(answers.selections).length === 0
    ? { carried: true }
    : { carried: true, selections: answers.selections };
}
/** The carried misfit and rename answers a save passes to `confirmationPlan`; undefined when none. */
function carriedShapeAnswers(answers: SourceTargetPreviewAnswersV1 | undefined) {
  if (answers === undefined) return undefined;
  const choices = Object.keys(answers.choices).length === 0 ? undefined : answers.choices;
  const renames = Object.keys(answers.renames).length === 0 ? undefined : answers.renames;
  if (choices === undefined && renames === undefined) return undefined;
  return { choices, renames };
}
function diagnostic(
  code: string,
  message: string,
  id: string,
  params: Record<string, unknown> = {},
): GateDiagnostic {
  return Object.freeze({
    code,
    fault: code === "KST_PROGRAM_SAVE_UNSETTLED" ? "system" : "user",
    message,
    repair: Object.freeze({ id, params: Object.freeze(params) }),
  });
}
/**
 * KST_APPLICATION_WRITE_REWRITTEN for a write's rewrites: the order its entries ran in when that is
 * not the order sent (read from `origins`), then `rows`.
 */
function rewriteNotes(
  origins: readonly ApplicationBatchOriginV1[] | undefined,
  rows: readonly ApplicationWriteRewriteRowV1[],
  status: "refused" | "settled",
): GateDiagnostic[] {
  return applicationWriteRewrittenNoticesV1(
    [...applicationEntryOrderRowsV1(origins), ...rows],
    status,
  );
}
/**
 * The notes of what a write rewrote, on every result of that write; `status` says whether the
 * result saved nothing (`refused`, a refusal or a draft) for the rewrite notices' last line.
 */
function writeNotes(
  row: Pick<TargetInvocation, "rewrites" | "origins">,
  status: "refused" | "settled" = "settled",
): GateDiagnostic[] {
  return rewriteNotes(row.origins, row.rewrites ?? [], status);
}
/**
 * Whether a save refused because a stored record holds an enum value a field add left out
 * unnamed (`enumUnnamedRemovalRefusalV1`): the save took no `enum-value-removed` reading.
 */
function heldEnumValueRefusal(rows: readonly GateDiagnostic[]): boolean {
  return rows.some(
    (row) =>
      row.code === "KST_COLLECTION_FIELD_ADD_REFUSED" &&
      (row.repair?.params as { reason?: unknown } | undefined)?.reason === "enum-values",
  );
}
/** `row` without its `enum-value-removed` rewrites. */
function withoutEnumRemovals<Row extends Pick<TargetInvocation, "rewrites">>(row: Row): Row {
  return row.rewrites === undefined
    ? row
    : { ...row, rewrites: row.rewrites.filter((one) => one.reason !== "enum-value-removed") };
}
function caughtDiagnostic(error: unknown): GateDiagnostic {
  if (error instanceof Error) {
    const row = error as Error & {
      code?: string;
      reason?: string;
      index?: number;
      operation?: string;
      field?: string;
      path?: string;
      repair?: GateDiagnostic["repair"];
      fault?: GateDiagnostic["fault"];
    };
    if (row.code !== undefined && row.repair !== undefined)
      return {
        code: row.code,
        fault: row.fault ?? "user",
        message: row.message,
        repair: row.repair,
      };
    return diagnostic(
      "KST_SOURCE_REQUEST_INVALID",
      row.message,
      "fix-source-request",
      Object.fromEntries(
        ["reason", "index", "operation", "field", "path"].flatMap((key) => {
          const value = row[key as keyof typeof row];
          return value === undefined ? [] : [[key, value]];
        }),
      ),
    );
  }
  return {
    code: "KST_SOURCE_TARGET_OPERATION_FAILED",
    fault: "system",
    message: "Target authoring failed",
    repair: { id: "report-system-fault", params: { reason: "target-authoring" } },
  };
}
/**
 * Refusals about a path this conversation's draft deleted name that pending delete. Without it an
 * agent reads a missing path, or a revision with no client entry, as its own delete having failed,
 * and edits the deleted file instead of adding it again.
 */
function draftDeletionDiagnosticsV1(
  diagnostics: readonly GateDiagnostic[],
  draft: readonly TargetSourceFileV1[],
  accepted: readonly TargetSourceFileV1[],
): readonly GateDiagnostic[] {
  const present = new Set(draft.map((file) => file.path));
  const deleted = accepted.map((file) => file.path).filter((path) => !present.has(path));
  if (deleted.length === 0) return diagnostics;
  const restore =
    "add it again as a new file (Add File, or source_edit write), or discard_draft to restore the accepted source";
  return diagnostics.map((row) => {
    const path = row.repair?.params?.path;
    if (
      row.code === "KST_SOURCE_PATH_CONFLICT" &&
      row.repair?.params?.reason === "missing-source" &&
      typeof path === "string" &&
      deleted.includes(path)
    ) {
      return Object.freeze({
        ...row,
        message: `${JSON.stringify(path)} is deleted in this conversation's working draft (pending, not saved); ${restore}`,
        repair: Object.freeze({
          id: row.repair.id,
          params: Object.freeze({ path, reason: "deleted-in-draft" }),
        }),
      });
    }
    if (row.code === "KST_CLIENT_ENTRY_MISSING") {
      return Object.freeze({
        ...row,
        message:
          `KST_CLIENT_ENTRY_MISSING: the working draft has no client declaration to enter. It deletes ${deleted.map((path) => JSON.stringify(path)).join(", ")}; ` +
          `that delete is pending in the draft, not saved. To replace the entry, ${restore}`,
        repair: Object.freeze({
          id: row.repair?.id ?? "add-client-entry",
          params: Object.freeze({ action: "add a client entry", deleted }),
        }),
      });
    }
    return row;
  });
}
/** Program revisions carry no revision metadata (title, description, milestone); only project source changes do. */
export const PROGRAM_METADATA_REFUSAL =
  "Revision metadata (title, description, milestone) is supported only for project authoring; omit metadata on a program target";
/** Exact shared Patch/Source Edit candidate lowering, with no draft or save writes. */
export async function prepareSourceTargetCandidateV1(request: {
  readonly snapshot: SourceTargetSnapshotV1;
  readonly files: readonly TargetSourceFileV1[];
  readonly dirty: boolean;
  readonly adapter: SourceMutationAdapterV1;
  readonly request: unknown;
  readonly targetAdapter: SourceTargetAdapterV1;
}): Promise<
  | { readonly kind: "candidate"; readonly candidate: SourceTargetCandidateV1 }
  | { readonly kind: "unchanged"; readonly replacements?: SourceTargetResultV1["replacements"] }
  | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] }
> {
  try {
    const ownedRequest = request.adapter.ownRequest(request.request);
    if (ownedRequest.metadata !== undefined && request.snapshot.target.kind === "program")
      return {
        kind: "refused",
        diagnostics: [
          diagnostic("KST_SOURCE_REQUEST_INVALID", PROGRAM_METADATA_REFUSAL, "fix-source-request", {
            component: "source-target",
            reason: "request-shape",
          }),
        ],
      };
    const parsed = request.adapter.parseRequest(ownedRequest);
    if (!parsed.ok) return { kind: "refused", diagnostics: [parsed.failure.diagnostic] };
    const outside = parsed.paths.find((path) => !request.targetAdapter.allowsWrite(path));
    if (outside !== undefined) {
      const message =
        request.snapshot.target.kind === "project" && outside.startsWith("karst-programs/")
          ? `The selected target is the project, but ${outside} belongs to a program. To create it, supply ` +
            'target:{kind:"program"} and basis:{kind:"program",intent:"create",head:null}; ' +
            'to edit an existing program, supply target:{kind:"program",programId:"<programId>"}. ' +
            "For either program edit, omit metadata. Keep application edits in a separate project call."
          : "The mutation names source outside its authorized target";
      return {
        kind: "refused",
        diagnostics: [
          diagnostic("KST_PROGRAM_SOURCE_INVALID", message, "fix-program-paths", {
            reason: "outside-program",
            path: outside,
          }),
        ],
      };
    }
    const prepared = await parsed.prepare(
      request.files
        .filter((file) => parsed.paths.includes(file.path))
        .map((file) => ({
          path: file.path,
          source: file.source,
          contentHash: sourceContentHashSync(UTF8.encode(file.source)),
        })),
      // A dirty draft's saved files let a replacement the draft already made be skipped.
      request.dirty
        ? { draft: request.files, saved: request.snapshot.files }
        : { draft: request.files },
    );
    // A source edit names every replacement that matched several places, one diagnostic each.
    if (!prepared.ok) return { kind: "refused", diagnostics: [...prepared.diagnostics] };
    // A no-op edit is unchanged with or without metadata; metadata alone never creates a revision.
    if (prepared.value.kind === "unchanged")
      return { kind: "unchanged", ...replacementOutcomes(prepared.value.replacements) };
    const next = new Map(request.files.map((file) => [file.path, file.source]));
    const { originMaps: _draftOriginMaps, ...plainSourceChange } = prepared.value.sourceChange;
    // A written file's `A` or `Link` from the Router becomes `<a>` before admission, so the gate
    // checks the rewritten text; the origin maps then describe other text, so the change drops them.
    const rewritten = new Map<string, NonNullable<ReturnType<typeof rewriteRouterLinksV1>>>();
    for (const change of prepared.value.sourceChange.changes) {
      if (!request.targetAdapter.allowsWrite(change.path))
        throw new TypeError("lowered mutation escaped write membership");
      if (change.operation === "remove-source-unit") {
        next.delete(change.path);
        continue;
      }
      const text = UTF8_FATAL.decode(change.source);
      next.set(change.path, text);
      const links = rewriteRouterLinksV1(change.path, text);
      if (links !== undefined) rewritten.set(change.path, links);
    }
    // The old `A` prefixed a Router's `base`, an `<a>` does not: under one (any file of the
    // candidate) no rewrite applies. Only a write with a rewrite reads the other files.
    const applied =
      rewritten.size > 0 && ![...next.values()].some(routerBaseDeclaredV1)
        ? rewritten
        : new Map<string, never>();
    const rewrites: RouterLinkRewriteV1[] = [...applied.values()].flatMap((row) => row.rewrites);
    const changes = prepared.value.sourceChange.changes.map((change) => {
      const links =
        change.operation === "remove-source-unit" ? undefined : applied.get(change.path);
      if (links === undefined) return change;
      next.set(change.path, links.source);
      return { ...change, source: UTF8.encode(links.source) };
    }) as unknown as SourceChangeV1["changes"];
    const sourceChange: SourceChangeV1 =
      rewrites.length > 0
        ? { ...plainSourceChange, changes }
        : request.dirty
          ? plainSourceChange
          : prepared.value.sourceChange;
    const files = ownFiles([...next].map(([path, source]) => ({ path, source })));
    return {
      kind: "candidate",
      candidate: {
        target: request.snapshot.target,
        basis: request.snapshot.basis,
        files,
        ...replacementOutcomes(prepared.value.replacements),
        ...(rewrites.length === 0 ? {} : { rewrites }),
        sourceChange,
      },
    };
  } catch (error) {
    return { kind: "refused", diagnostics: [caughtDiagnostic(error)] };
  }
}

/**
 * The working draft a caller observed (`draft.generation` and `draft.dirty` of an observation). A
 * mutation or preview that carries it refuses KST_SOURCE_TARGET_STALE `draft-moved` when this conversation's draft
 * differs from it, so a whole-file write computed from that observation never overwrites a later edit.
 */
type SourceTargetExpectedDraftV1 = Pick<SourceTargetDraftV1, "generation" | "dirty">;
function ownExpectedDraft(
  value: SourceTargetExpectedDraftV1 | undefined,
): SourceTargetExpectedDraftV1 | undefined {
  if (value === undefined) return undefined;
  // An observation's whole `draft` may be passed; `invalidated` is not part of the expectation.
  const row = exactOwnRecord(value, ["generation", "dirty"], ["invalidated"], "expected draft");
  if (
    !Number.isSafeInteger(row.generation) ||
    (row.generation as number) < 0 ||
    typeof row.dirty !== "boolean"
  )
    throw new TypeError("expected draft is invalid");
  return { generation: row.generation as number, dirty: row.dirty };
}
function draftMoved(
  draft: TargetDraft,
  expected: SourceTargetExpectedDraftV1 | undefined,
): boolean {
  return (
    expected !== undefined &&
    (draft.generation !== expected.generation || draft.dirty !== expected.dirty)
  );
}
/** An `asset-save` request's asset: a project target's, its bytes copied once. */
function ownAssetSave(
  value: SourceTargetAuthoringRequestV1["asset"],
  target: SourceTargetV1,
): { readonly path: string; readonly bytes: Uint8Array } {
  if (
    target.kind !== "project" ||
    value === undefined ||
    typeof value.path !== "string" ||
    !(value.bytes instanceof Uint8Array)
  )
    throw new TypeError("An asset save needs a project target, a path and bytes");
  return Object.freeze({ path: value.path, bytes: Uint8Array.from(value.bytes) });
}
/**
 * Why an asset save cannot run on this draft: it saves at the accepted head, which would move under
 * pending edits (KST_WORKING_DRAFT_PENDING), and a draft-only turn saves nothing but `accept_draft`
 * (KST_DRAFT_TURN_WRITE_REFUSED).
 */
function assetSaveRefusal(draft: TargetDraft, draftOnly: boolean): GateDiagnostic | undefined {
  if (draftOnly)
    return diagnostic(
      "KST_DRAFT_TURN_WRITE_REFUSED",
      "This turn is draft-only: only accept_draft saves. Call accept_draft to save the draft, then call attachment_save again, or call it in the next turn",
      "edit-draft-with-source-tools",
      { tool: "attachment_save" },
    );
  if (draft.dirty)
    return diagnostic(
      "KST_WORKING_DRAFT_PENDING",
      "Settle the working draft before saving an attachment: call accept_draft or discard_draft, then save it again",
      "settle-working-draft",
      { tool: "attachment_save", pendingCount: draft.files.length },
    );
  return undefined;
}
/** An invocation's binding, carried when the record is rewritten. */
function bindingOf(invocation: TargetInvocation): { readonly binding?: string } {
  return invocation.binding === undefined ? {} : { binding: invocation.binding };
}
const DRAFT_MOVED_MESSAGE =
  "This conversation's working draft changed after the observation this request was computed from; reread before editing";
export interface SourceTargetAuthoringRequestV1 {
  readonly invocationId: ToolInvocationIdV1;
  readonly attachmentKey: string;
  /** Omitted means this conversation’s durable observed basis, initialized on its first source call. */
  readonly basis?: SourceTargetBasisV1;
  /**
   * Checked after the stored-invocation lookup (a retry returns its stored result) and against the
   * stored draft before a clean draft takes a head that changed no source. A mismatch is a terminal
   * KST_SOURCE_TARGET_STALE `draft-moved` refusal; nothing is applied. Part of the invocation fingerprint.
   */
  readonly expectedDraft?: SourceTargetExpectedDraftV1;
  /**
   * A `b3:` id of the work that produced this request (a `bash` run's target, view and script),
   * stored on the invocation record and part of its fingerprint; `recover` compares it.
   */
  readonly binding?: string;
  readonly adapter?: SourceMutationAdapterV1;
  readonly request?: unknown;
  readonly operation?:
    | "accept-draft"
    | "discard-draft"
    | "set-program-profile"
    | "set-program-attachment"
    | "fill-template"
    | "catalog-instance-create-set"
    | "catalog-instance-detach"
    | "catalog-instance-update"
    | "catalog-instance-remove"
    | "catalog-assembly-update"
    | "catalog-assembly-detach"
    | "catalog-assembly-remove"
    | "nf-edit"
    | "application-write"
    | "application-draft"
    | "asset-save";
  /**
   * `asset-save` (project target, host callers: `attachment_save`): create or replace the asset at
   * `asset.path` with `asset.bytes` on the accepted head, as one revision, or not at all; bytes equal
   * to the head's answer `unchanged`. The conversation's working draft must be clean
   * (KST_WORKING_DRAFT_PENDING) and the turn not draft-only (KST_DRAFT_TURN_WRITE_REFUSED); a clean
   * draft behind the head moves to it, since the save changes no source. The bytes are part of the
   * invocation fingerprint by digest; no record holds them.
   */
  readonly asset?: { readonly path: string; readonly bytes: Uint8Array };
  /**
   * `application-write`: the owned `application_write`
   * request, lowered against the projection at the observed clean project basis and saved as one
   * revision, or not at all. A draft-only turn refuses KST_DRAFT_TURN_WRITE_REFUSED and a dirty draft KST_WORKING_DRAFT_PENDING. The
   * result's `application` gives each entry's outcome. It takes revision `metadata`.
   * `application-draft` (the classifier's recipe
   * expansion) plans the same batch on the clean draft and writes it into the working draft
   * (`drafted`, nothing saved), draft-only or not; a dirty draft refuses KST_WORKING_DRAFT_PENDING.
   */
  readonly applicationWrite?: ApplicationWriteRequestV1;
  /**
   * `application-write` from the tool's path alone. A request of one entry may hold a repair or a
   * detach, and one a batch cannot run (`applicationWriteRouteV1`) runs as its catalog operation.
   * Without it, a request always runs as a batch. Part of the invocation fingerprint.
   */
  readonly routable?: true;
  /**
   * `application-write` from the tool's path: the rewrites the tool took before owning the request
   * (`self-reference`), reported first on every result. Part of the invocation fingerprint.
   */
  readonly rewrites?: readonly ApplicationWriteRewriteRowV1[];
  /**
   * `nf-edit` (host callers): attributes and the text of one existing element, or new fields of one
   * collection declaration, saved on the clean head like a catalog update. A draft-only turn refuses
   * KST_DRAFT_TURN_WRITE_REFUSED and a dirty draft KST_WORKING_DRAFT_PENDING. It takes no revision metadata.
   */
  readonly nfEdit?: SourceTargetNfEditV1;
  /** `catalog-instance-update`, `-detach` and `-remove`: the template instance's id. */
  readonly instanceId?: string;
  /** `catalog-assembly-update`, `-detach` and `-remove`: the assembly's own id. */
  readonly assemblyId?: string;
  /** `catalog-assembly-detach`: release only this part's membership. */
  readonly assemblyPart?: string;
  /**
   * `catalog-instance-remove` and `catalog-assembly-remove`:
   * the collections the removed code declares go too. A removal is planned against the
   * working draft, dirty or clean, joins it, and saves through ordinary draft admission; a
   * draft-only turn drafts it. The result's `removal` reports what went and what stayed.
   */
  readonly collections?: "remove";
  /**
   * `catalog-instance-update` and `catalog-assembly-update`: the request's changes. The
   * catalog-instance module decides which its object takes. A template instance's `rebind` repair
   * is planned as a marker-only source edit.
   */
  readonly catalogChanges?: SourceTargetCatalogChangesV1;
  readonly programProfile?: InterpreterProfile | null;
  /** `set-program-attachment`: the declaration to save on the head, or null to clear it. */
  readonly programAttachment?: SourceTargetAttachmentDeclarationV1 | null;
  /**
   * `fill-template`: the fill to place. A clean draft saves it on the head; a dirty draft takes it
   * as pending source (`drafted`, nothing saved). A target without a saved head refuses unless
   * the draft is dirty.
   */
  readonly templateFill?: SourceTargetTemplateSetEntryV1;
  /**
   * `catalog-instance-create-set` (host callers): several fills as one change. As `fill-template`, and a
   * target without a saved head is created from the synthesized entry with its first revision.
   */
  readonly templateFills?: readonly SourceTargetTemplateSetEntryV1[];
  /**
   * Write to the working draft and never save; `accept-draft` admits the draft later and, with
   * `discard-draft`, ignores this (the classifier handoff).
   * Fills and Patch/Source Edit edits join the draft even when it is clean (`drafted`, nothing is
   * prepared); a fill set on a program without a saved head starts from its synthesized entry.
   * Profile and attachment changes, which cannot be held as draft source, refuse KST_DRAFT_TURN_WRITE_REFUSED.
   */
  readonly draftOnly?: boolean;
  /**
   * `fill-template`, `catalog-instance-create-set`, `catalog-instance-update`,
   * `catalog-assembly-update`, `application-write` and `accept-draft` on a project target: the saved revision's metadata,
   * as a source edit gives it. A fill that joins the draft, a routed rebind, detach or remove that
   * changes it, and an accept of a dirty draft add it to the draft's pending metadata. A program
   * target refuses it.
   */
  readonly metadata?: RevisionMetadataInputV1;
  readonly confirmation?: AuthoringConfirmationV3;
  /**
   * The agent's declared renames for the save this request prepares: each answers the
   * rename question it settles. A target without database collections, or a draft-only turn, refuses
   * them KST_SHAPE_RENAMES_INVALID; a declaration that does not fit the transition refuses KST_SHAPE_RENAMES_INVALID at save.
   */
  readonly renames?: readonly ShapeRename[];
  /**
   * `accept-draft`: the agent's answers to the rename questions its save asked, by question
   * id, as a restore takes them. A target without database collections refuses them KST_SHAPE_RENAMES_INVALID.
   */
  readonly renameAnswers?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
}
interface SourceTargetAuthoringObservationV1 extends SourceTargetSnapshotV1 {
  readonly draft: SourceTargetDraftV1;
  readonly acceptedFiles: readonly TargetSourceFileV1[];
  readonly draftBasis: SourceTargetBasisV1;
}
export interface SourceTargetPreviewCandidateRequestV1 {
  readonly attachmentKey: string;
  /** Omitted means this conversation’s durable observed basis, initialized on its first source call. */
  readonly basis?: SourceTargetBasisV1;
  /** As a mutation checks it: a draft that differs refuses KST_SOURCE_TARGET_STALE `draft-moved`. */
  readonly expectedDraft?: SourceTargetExpectedDraftV1;
  readonly adapter: SourceMutationAdapterV1;
  readonly request: unknown;
  /** The call's declared renames, carried in the prepared plan as its save declares them. */
  readonly renames?: readonly ShapeRename[];
  /** Host-only projection, evaluated against the exact working source on the mutation queue. */
  readonly project?: (context: {
    readonly basis: SourceTargetBasisV1;
    readonly files: readonly TargetSourceFileV1[];
    readonly draft: SourceTargetDraftV1;
    readonly execution: SourceTargetSnapshotV1["previewExecution"];
  }) => unknown;
}
/**
 * The approval a plan's save would ask for and its subjects: what each reason is about, keyed
 * stably across candidates at one basis (`admissionReasonSubjectsV1`). A consent covers a reason by
 * its `(reason, key)` pairs.
 */
export interface SourceTargetConfirmationCoverageV1 extends Pick<
  NonNullable<SourceTargetResultV1["confirmation"]>,
  "assessmentId" | "reasons"
> {
  readonly subjects: readonly AdmissionReasonSubjectV1[];
}
/**
 * The approval a prepared preview's save would ask for (`confirmationForPlan`), or null.
 * `subjects` is `confirmationCoverage`'s, read while the plan was live; absent, no reason is
 * covered (the target names no subjects, or a reason has none).
 */
export type SourceTargetPreviewConfirmationV1 =
  | (Pick<NonNullable<SourceTargetResultV1["confirmation"]>, "assessmentId" | "reasons"> & {
      readonly subjects?: readonly AdmissionReasonSubjectV1[];
    })
  | null;
/** The preview form's `confirmation`: the coverage when there is one, else the bare approval. */
function previewConfirmation(
  adapter: SourceTargetAdapterV1,
  plan: JsonValue,
): SourceTargetPreviewConfirmationV1 {
  const confirmation = adapter.confirmationForPlan?.(plan) ?? null;
  if (confirmation === null) return null;
  return adapter.confirmationCoverage?.(plan) ?? confirmation;
}
/** A preview whose declarations are the acknowledged activation's. */
export const UNCHANGED_PREVIEW_SHAPE: SourceTargetPreviewShapeV1 = Object.freeze({
  kind: "unchanged",
});
/** The call's answers a preview's shape assessment takes, as the save takes them. */
export interface SourceTargetPreviewShapeInputV1 {
  readonly answers?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
  readonly choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
  /** Beside a `keep-one` or `delete-rows` choice: the selection the answer stored. */
  readonly selections?: Readonly<Record<string, string>>;
}
/** Why a preview's data shape change holds it. */
export type SourceTargetPreviewShapeHoldV1 =
  | "shape-question"
  | "shape-misfit"
  | "shape-retype"
  | "shape-refused";
/**
 * A prepared preview's data shape change: `unchanged` (its declarations are the acknowledged
 * activation's; nothing was read), `previewable` with the transition inputs activation would take,
 * or `held` with the rename questions and misfits its save would list (same ids, one snapshot).
 */
export type SourceTargetPreviewShapeV1 =
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "previewable";
      readonly renames: readonly ShapeRename[];
      readonly rowRules: readonly ShapeRowRule[];
    }
  | {
      readonly kind: "held";
      readonly reason: SourceTargetPreviewShapeHoldV1;
      readonly renameQuestions: readonly ShapeRenameQuestion[];
      readonly misfits: readonly AssessedShapeMisfit[];
      /**
       * Beside a misfit offering `keep-one` or `delete-rows`: what that delete selects, which an
       * answer stores so the save applies it only to the same selection.
       */
      readonly selections?: Readonly<Record<string, string>>;
      /** An uncoded error the read threw (`shape-refused`), for the coordinator's log. */
      readonly fault?: unknown;
    };
/**
 * Assesses a prepared preview's data shape change (`previewShape`) while the callback runs. A
 * call passes its memo, so an equal assessment in a later candidate reads nothing.
 */
export type SourceTargetPreviewShapeReadV1 = (
  given?: SourceTargetPreviewShapeInputV1,
  memo?: Map<string, SourceTargetPreviewShapeV1>,
) => Promise<SourceTargetPreviewShapeV1>;
/**
 * A source preview candidate prepared as its write would prepare it: `plan` names the adapter's
 * live preparation while the callback runs, `confirmation` is the approval its save would ask
 * for, and `shape` assesses its data shape change. `typeErrors`: a session step's candidate only
 * type errors refused (the adapter's `typeErrors`), which paints and which no save adopts.
 * `result` is a refusal or `unchanged`; nothing was prepared.
 */
type SourceTargetPreparedPreviewV1 =
  | {
      readonly kind: "prepared";
      readonly candidate: SourceTargetCandidateV1;
      readonly draft: SourceTargetDraftV1;
      readonly plan: JsonValue;
      readonly confirmation: SourceTargetPreviewConfirmationV1;
      readonly shape: SourceTargetPreviewShapeReadV1;
      readonly isCurrent: () => Promise<boolean>;
      readonly typeErrors?: readonly GateDiagnostic[];
    }
  | { readonly kind: "result"; readonly result: SourceTargetResultV1 };
/** A session step after its call's save ran: it prepared nothing and holds nothing. */
export type SourceTargetCancelledPreviewV1 = { readonly kind: "cancelled" };
/**
 * A prefix of an `application_write` call: the entries received so far, with the call's basis. Its
 * target is the coordinator's.
 */
export interface SourceTargetApplicationPreviewRequestV1 {
  readonly attachmentKey: string;
  /** Omitted means this conversation's durable observed basis, as for a write. */
  readonly basis?: SourceTargetBasisV1;
  readonly applicationWrite: ApplicationWriteRequestV1;
  /** The call's turn is draft-only: the write refuses KST_DRAFT_TURN_WRITE_REFUSED, and so does its prefix. */
  readonly draftOnly?: boolean;
}
/**
 * A prefix prepared as its write would prepare it: `plan` names the adapter's live preparation
 * while the callback runs, `confirmation` is the approval its save would ask for
 * (`confirmationForPlan`), or null, and `shape` assesses its data shape change. `typeErrors`: a
 * prefix only type errors refused, as for a source candidate. `modules`: how the preparation wrote
 * each module, as the batch reported it. `result` is a refusal (`refused`, as the write would
 * report it) or `unchanged`; nothing was prepared.
 */
export type SourceTargetPreparedApplicationPreviewV1 =
  | {
      readonly kind: "prepared";
      readonly basis: SourceTargetBasisV1;
      readonly draft: SourceTargetDraftV1;
      readonly plan: JsonValue;
      readonly confirmation: SourceTargetPreviewConfirmationV1;
      readonly shape: SourceTargetPreviewShapeReadV1;
      readonly isCurrent: () => Promise<boolean>;
      readonly typeErrors?: readonly GateDiagnostic[];
      readonly modules?: readonly SourceTargetModuleChangeV1[];
    }
  | { readonly kind: "result"; readonly result: SourceTargetResultV1 };
/**
 * One step of a call session: the candidate it prepares, as `withPreparedCandidate` would, and its
 * view's handling of it with the answers the step read (`consume`), which answers the step's
 * outcome (its `call-session.step` mark; `painted` once delivery painted it). The session's basis
 * replaces the request's once pinned. A step whose `key` equals its session's live candidate's, at
 * the same basis, stored draft generation and preparation context, hands that candidate on again
 * without preparing; any other releases it and prepares, and keeps a prepared complete candidate
 * (one with a `key`; a partial projection has none) live. `fault`: the preparation threw, or the
 * target ended (KST_PROGRAM_ENDED).
 */
export type SourceTargetCallStepV1 =
  | SourceTargetCallSourceStepV1
  | SourceTargetCallApplicationStepV1;
export interface SourceTargetCallSourceStepV1 {
  readonly key?: SourceTargetCallInputKeyV1;
  readonly request: SourceTargetPreviewCandidateRequestV1;
  consume(
    preview: SourceTargetPreparedPreviewV1 | SourceTargetCancelledPreviewV1,
    answers: SourceTargetPreviewAnswersV1 | undefined,
  ): Promise<string | undefined>;
  fault(error: unknown): string | undefined;
}
export interface SourceTargetCallApplicationStepV1 {
  readonly key?: SourceTargetCallInputKeyV1;
  readonly request: SourceTargetApplicationPreviewRequestV1;
  consume(
    preview: SourceTargetPreparedApplicationPreviewV1 | SourceTargetCancelledPreviewV1,
    answers: SourceTargetPreviewAnswersV1 | undefined,
  ): Promise<string | undefined>;
  fault(error: unknown): string | undefined;
}
const isApplicationStep = (
  step: SourceTargetCallStepV1,
): step is SourceTargetCallApplicationStepV1 => "applicationWrite" in step.request;
export interface SourceTargetAuthoringCoordinatorV1 {
  /**
   * The call session of `invocationId` on this target, opened when none is; `view` attaches to it
   * (`source-target-call-session.ts`). A session whose save ran closes at its first step.
   */
  session(
    attachmentKey: string,
    invocationId: ToolInvocationIdV1,
    view?: SourceTargetCallSessionViewV1,
  ): SourceTargetCallSessionV1;
  /**
   * Hold the compiler candidate through consumption, in the same FIFO as saves, and release it
   * when `consume` settles. It releases a call session's live candidate first.
   */
  withPreparedCandidate<T>(
    request: SourceTargetPreviewCandidateRequestV1,
    consume: (preview: SourceTargetPreparedPreviewV1) => Promise<T>,
  ): Promise<T>;

  observe(
    attachmentKey: string,
    view?: "draft" | "accepted",
  ): Promise<SourceTargetAuthoringObservationV1>;
  /**
   * What `observe` would serve this conversation now, read without reconciling or resetting and
   * without writing authoring state: the accepted head as a clean draft. (The adapter's snapshot
   * may record its roster evidence, an idempotent write `observe` makes too.) Undefined when `observe` would have to
   * change state first or could not serve accepted facts: a dirty draft.
   * For host helpers that must not move the conversation's draft basis (classifier context selection).
   */
  peek(attachmentKey: string): Promise<SourceTargetAuthoringObservationV1 | undefined>;
  /**
   * The accepted head with no attachment: read without reconciling and without writing
   * authoring state, so no conversation's draft basis moves.
   */
  peekAccepted(): Promise<SourceTargetSnapshotV1>;
  /**
   * The application projection's inputs, observed and built in one turn so they share one basis.
   * `from` is a conversation's attachment, observed as `observe` does, or `"accepted"`,
   * read as `peekAccepted` does. Refused: a dirty conversation draft (KST_WORKING_DRAFT_PENDING), or the adapter's
   * NF or catalog refusal, including a head that moved (KST_SOURCE_TARGET_STALE).
   * `reuse` is asked once the basis is observed and before anything is built; when it answers
   * true, the result is `reused` and nothing is built (the caller's cache).
   */
  applicationProjectionInputs(
    from: ApplicationProjectionReaderV1,
    reuse?: (basis: SourceTargetBasisV1) => boolean,
  ): Promise<ApplicationProjectionInputsResultV1>;
  /**
   * Observe like `observe`, then read the adapter's template catalog at the observed head. A
   * project's list also names the library recipes, and a recipe read derives the application
   * projection at the accepted head; a program has neither.
   */
  templates(
    attachmentKey: string,
    query: SourceTargetTemplateQueryV1,
  ): Promise<{
    readonly observation: SourceTargetAuthoringObservationV1;
    readonly result: SourceTargetTemplateResultV1;
  }>;
  instances(
    attachmentKey: string,
    query: Extract<
      SourceTargetCatalogInstanceQueryV1,
      { kind: "list" | "read" | "assembly-list" | "assembly-read" }
    >,
  ): Promise<{
    readonly observation: SourceTargetAuthoringObservationV1;
    readonly result: SourceTargetCatalogInstanceResultV1;
  }>;
  /** A fresh-create refusal may discard its empty lifetime while this target's turn is held. */
  mutate(
    request: SourceTargetAuthoringRequestV1,
    discardEmptyRefusal?: () => Promise<boolean>,
  ): Promise<SourceTargetResultV1>;
  /**
   * What `mutate` would report for this `application_write`, with no draft, revision or invocation
   * record changed. Its assessment can still store an ecosystem candidate, as a preview's does.
   * It refuses as the write refuses, and a request the write would route refuses KST_SOURCE_REQUEST_INVALID.
   */
  dryRunApplicationWrite(
    request: Pick<
      SourceTargetAuthoringRequestV1,
      | "invocationId"
      | "attachmentKey"
      | "basis"
      | "applicationWrite"
      | "rewrites"
      | "draftOnly"
      | "metadata"
      | "confirmation"
    >,
  ): Promise<SourceTargetApplicationDryRunV1>;
  /**
   * The invocation's result as `mutate`'s retry would return it, without running anything: its
   * stored result, or a save its commit point recorded (`known`); null when neither. With
   * `binding`, a record that binds other work (or none) is a changed request under the same id: it
   * throws the retry TypeError `mutate` throws.
   */
  recover(invocationId: ToolInvocationIdV1, binding?: string): Promise<SourceTargetResultV1 | null>;
  inspectConfirmations(): Promise<readonly SourceTargetResultV1[]>;
  /** Whether any conversation's draft of this target has pending edits, an invalidated one included. */
  hasDirtyDraft(): Promise<boolean>;
  /**
   * The person's confirmation from a control or Helm channel, never the agent's. `choices` answers
   * each misfit the confirmation lists; none when it lists none. `renames` answers its rename
   * questions, and repeats the answers a confirmation listing misfits carries.
   */
  confirm(
    invocationId: ToolInvocationIdV1,
    choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>,
    renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>,
  ): Promise<SourceTargetResultV1 | null>;
}

/**
 * One FIFO per source target: every coordinator operation on
 * a target runs in turn, whichever backing holds its authoring state, so a target keeps one queue
 * when its state moves between backings (an ephemeral program's save). Not reentrant:
 * an action holding a target's turn must not await another action it queues for that target. A
 * save that holds the turn uses the coordinator's internal, unqueued operations instead.
 */
export interface SourceTargetQueueV1 {
  run<T>(target: SourceTargetV1, action: () => Promise<T>): Promise<T>;
}
export function createSourceTargetQueueV1(): SourceTargetQueueV1 {
  const tails = new Map<string, Promise<unknown>>();
  const run = <T>(target: SourceTargetV1, action: () => Promise<T>): Promise<T> => {
    const key = sourceTargetAuthoringKeyV1(target);
    const current = (tails.get(key) ?? Promise.resolve()).then(action);
    const settled = current.catch(() => undefined);
    tails.set(key, settled);
    void settled.then(() => {
      if (tails.get(key) === settled) tails.delete(key);
    });
    return current;
  };
  return Object.freeze({ run });
}
/** Wrong-owner implicit edits are FIX NOW: this is the shared write membership chokepoint. */
/**
 * One line counting how a catalog call's batch wrote its modules, with the guard of each whole
 * print: `1 spliced, 2 reprinted (auto-reprint, guard:comment), 1 created`, then the replaced and
 * removed ones when there are any.
 */
export function summarizeSourceTargetModulesV1(
  modules: readonly SourceTargetModuleChangeV1[],
): string {
  const count = (change: SourceTargetModuleChangeV1["change"]) =>
    modules.filter((row) => row.change === change).length;
  const reasons = [
    ...new Set(modules.flatMap((row) => (row.change === "reprinted" ? [row.reason] : []))),
  ].sort();
  const more = (["replaced", "removed"] as const)
    .filter((change) => count(change) > 0)
    .map((change) => `, ${count(change)} ${change}`)
    .join("");
  return `${count("spliced")} spliced, ${count("reprinted")} reprinted${reasons.length === 0 ? "" : ` (${reasons.join(", ")})`}, ${count("created")} created${more}`;
}

export function createSourceTargetAuthoringCoordinatorV1(input: {
  readonly target: SourceTargetV1;
  readonly adapter: SourceTargetAdapterV1;
  readonly backing: SourceTargetAuthoringBackingV1;
  /**
   * The target FIFO. A runtime passes its own so every owner of a target shares it; without one
   * the coordinator serializes only its own operations.
   */
  readonly queue?: SourceTargetQueueV1;
  /** Called once per catalog create or update with the modules its batch wrote. */
  readonly observeModules?: (modules: readonly SourceTargetModuleChangeV1[]) => void;
  /**
   * A save held for the person's answer to misfit rows, once per operation, and its
   * confirmation by the person. Observation only: it never changes a result.
   */
  readonly observeHold?: (event: SourceTargetHoldEventV1) => void;
  /**
   * A project's recorded starter placeholders (`recordedStarterPlaceholders`), path to text, which
   * a saved application write's KST_HOME_PAGE_STILL_PLACEHOLDER check reads. None when absent.
   */
  readonly starterPlaceholders?: () => ReadonlyMap<string, string>;
}): SourceTargetAuthoringCoordinatorV1 {
  const target = ownSourceTargetV1(input.target);
  const queue = input.queue ?? createSourceTargetQueueV1();
  /** Operations reported as held for misfits, so a repeated ask reports none twice. */
  const reportedHolds = new Set<string>();
  const observeHold = (event: SourceTargetHoldEventV1): void => {
    try {
      input.observeHold?.(event);
    } catch {
      /* a listener is not this owner's business */
    }
  };
  /**
   * The answers of the save's call session (its intake closed at the save's arrival), when the
   * session pinned the save's basis; answers at another basis carry nothing.
   */
  function sessionAnswers(
    session: SourceTargetCallSessionV1 | undefined,
    basis: SourceTargetBasisV1,
  ): SourceTargetPreviewAnswersV1 | undefined {
    const pinned = session?.basis;
    return pinned !== undefined && sameBasis(pinned, basis) ? session!.answers : undefined;
  }
  /**
   * What the call's answers say about the reasons `plan`'s save asks for (`current`). `covered`:
   * every `(reason, key)` subject of the save is one the person allowed, so the consent carries.
   * `declined`: the save's subjects the person declined. A relayed confirmation decides the reasons
   * itself, so only `declined` is read for it (the person's no wins). Without coverage (no live
   * preparation, a reason without a subject) nothing is covered, and every subject the person
   * declined in the call counts as declined: the save cannot show it no longer has them.
   */
  function previewConsent(
    answers: SourceTargetPreviewAnswersV1,
    current: NonNullable<ReturnType<NonNullable<SourceTargetAdapterV1["confirmationForPlan"]>>>,
    plan: JsonValue,
    relayed: boolean,
  ): {
    readonly covered?: SourceTargetConfirmationCoverageV1;
    readonly declined: readonly AdmissionReasonSubjectV1[];
  } {
    const coverage = input.adapter.confirmationCoverage?.(plan);
    if (coverage === undefined) return { declined: [...answers.declined.values()] };
    const covers =
      !relayed &&
      coverage.assessmentId === current.assessmentId &&
      canonicalJson(coverage.reasons) === canonicalJson(current.reasons) &&
      current.reasons.every((reason) => coverage.subjects.some((row) => row.reason === reason)) &&
      coverage.subjects.every((subject) => answers.allowed.has(admissionSubjectPairV1(subject)));
    if (covers) return { covered: coverage, declined: [] };
    return {
      declined: coverage.subjects.filter((subject) =>
        answers.declined.has(admissionSubjectPairV1(subject)),
      ),
    };
  }
  /** A project save's KST_LINK_PATH_UNROUTED notes, from the snapshots of its basis and of its saved revision. */
  const unservedLinks = target.kind === "project" ? createUnservedLinksV1() : undefined;
  /** The last project snapshots read, by basis: a save's basis is the snapshot its call read. */
  const readSnapshots = new Map<string, SourceTargetSnapshotV1>();
  // Observed stages of one mutation (work counters); the adapter and backing own the work.
  const adapterSnapshot = async (basis?: SourceTargetBasisV1): Promise<SourceTargetSnapshotV1> => {
    const snapshot = await workTimedAsync("project-service.source-target.snapshot", () =>
      input.adapter.snapshot(basis),
    );
    if (unservedLinks !== undefined) {
      const key = canonicalJson(snapshot.basis);
      readSnapshots.delete(key);
      readSnapshots.set(key, snapshot);
      if (readSnapshots.size > 3) readSnapshots.delete(readSnapshots.keys().next().value!);
    }
    return snapshot;
  };
  /**
   * The links a project save from `basis` left pointing at a path no route serves (KST_LINK_PATH_UNROUTED), from
   * the snapshots already read; it reads none. Then KST_HOME_PAGE_REMOVED when the save took `/`
   * from a page to none (`homeRemovedNoticeV1`). A note never changes the save: a failed check
   * counts `project-service.source-target.unserved-links-failed` (`home-removed-failed`) and leaves
   * the result without its notes.
   */
  function unservedLinkNotes(
    basis: SourceTargetBasisV1,
    saved: SourceTargetSnapshotV1,
  ): readonly GateDiagnostic[] {
    if (unservedLinks === undefined) return [];
    let checked: ReturnType<typeof unservedLinks.check>;
    try {
      checked = workTimed("project-service.source-target.unserved-links", () =>
        unservedLinks.check(basis, readSnapshots.get(canonicalJson(basis)), saved),
      );
    } catch {
      workCount("project-service.source-target.unserved-links-failed");
      return [];
    }
    if (!checked.homeRemoved) return checked.notes;
    try {
      // The home notice leads, and replaces the link notes to `/` that the same removal made.
      return [
        homeRemovedNoticeV1(saved),
        ...checked.notes.filter((note) => note.repair?.params?.path !== "/"),
      ];
    } catch {
      workCount("project-service.source-target.home-removed-failed");
      return checked.notes;
    }
  }
  /**
   * A project save's app stylesheet notes (KST_STYLESHEET_RULES, KST_APP_THEME_DROPPED) from
   * `invocation.basis` to `saved`, from the snapshots already read; without the basis's, none.
   * A lone `app.update`, every `application_write` batch (in which only an `app.update` writes a
   * stylesheet) and Helm's projection writes, a person's own theme edits in Settings, are not
   * checked for dropped theme values. Like a link note, a failed check
   * counts `project-service.source-target.app-stylesheet-failed` and adds nothing.
   */
  function stylesheetNotes(
    invocation: TargetInvocation,
    saved: SourceTargetSnapshotV1,
  ): readonly GateDiagnostic[] {
    if (target.kind !== "project") return [];
    try {
      return workTimed("project-service.source-target.app-stylesheet", () =>
        appStylesheetNotesV1(
          readSnapshots.get(canonicalJson(invocation.basis))?.files,
          saved.files,
          invocation.app !== undefined ||
            invocation.application !== undefined ||
            invocation.attachment === HELM_PROJECTION_ATTACHMENT,
        ),
      );
    } catch {
      workCount("project-service.source-target.app-stylesheet-failed");
      return [];
    }
  }
  /**
   * KST_OFF_TOKEN_COLOR for the raw color classes a project save added, from its gate assessment's
   * rows (`offTokenColorNotesV1`), the basis snapshot its call read and the saved one; without the
   * basis's, none. Like a link note, a failed read counts
   * `project-service.source-target.off-token-failed` and adds nothing.
   */
  function offTokenNotes(
    invocation: TargetInvocation,
    assessed: readonly GateDiagnostic[],
    saved: SourceTargetSnapshotV1,
  ): readonly GateDiagnostic[] {
    try {
      return workTimed("project-service.source-target.off-token", () =>
        offTokenColorNotesV1(
          assessed,
          readSnapshots.get(canonicalJson(invocation.basis))?.files,
          saved.files,
        ),
      );
    } catch {
      workCount("project-service.source-target.off-token-failed");
      return [];
    }
  }
  /**
   * KST_INSTANCE_UNRENDERED for a saved application write's creates that nothing renders
   * (`unrenderedNoticesV1`). Like a link note, a failed check counts
   * `project-service.source-target.unrendered-failed` and adds nothing.
   */
  function unrenderedNotices(
    entries: readonly ApplicationWriteEntryResultV1[],
    files: SourceTargetSnapshotV1["norm"]["files"],
  ): readonly GateDiagnostic[] {
    if (!entries.some((entry) => entry.unrendered === true)) return [];
    try {
      return unrenderedNoticesV1({ entries, files });
    } catch {
      workCount("project-service.source-target.unrendered-failed");
      return [];
    }
  }
  /**
   * KST_HOME_PAGE_STILL_PLACEHOLDER for a saved application write (`homePlaceholderNoticeV1`), from
   * what the save holds. Like a link note, a failed check counts
   * `project-service.source-target.home-placeholder-failed` and adds nothing.
   */
  function homePlaceholderNotice(
    entries: readonly ApplicationWriteEntryResultV1[],
    saved: SourceTargetSnapshotV1,
    placeholders: () => ReadonlyMap<string, string>,
  ): GateDiagnostic | undefined {
    try {
      return workTimed("project-service.source-target.home-placeholder", () =>
        homePlaceholderNoticeV1({ entries, saved, placeholders }),
      );
    } catch {
      workCount("project-service.source-target.home-placeholder-failed");
      return undefined;
    }
  }
  /**
   * The slot pointer notices (KST_TEMPLATE_INSTANCE_EDITED, KST_ASSEMBLY_PART_REMOVED,
   * KST_TEMPLATE_INSTANCE_MARKERS_REMOVED) of a source write from `source`, the basis snapshot its
   * call read, with the draft `draft`, that saved the target as `saved`. None for a clean or
   * invalidated draft or another basis. Like a link note, a failed read counts
   * `project-service.source-target.slot-pointers-failed` and adds nothing.
   */
  function slotPointerNotices(
    source: SourceTargetSnapshotV1 | undefined,
    draft: TargetDraft,
    saved: SourceTargetSnapshotV1,
  ): readonly GateDiagnostic[] {
    if (
      source === undefined ||
      !draft.dirty ||
      draft.invalidated ||
      !sameBasis(draft.basis, source.basis)
    )
      return [];
    try {
      return workTimed("project-service.source-target.slot-pointers", () =>
        savedSlotPointerNoticesV1({
          basis: source.norm.files,
          saved: saved.norm.files,
          paths: draft.changes.map((change) => change.path),
          ...(target.kind === "program" ? { program: target.programId } : {}),
        }),
      );
    } catch {
      workCount("project-service.source-target.slot-pointers-failed");
      return [];
    }
  }
  /**
   * KST_RECORD_ROUTE_REMOVED for each record route a saved project write's image dropped while it
   * lists the collection (`recordRoutesRemoved`), naming the page file of the basis snapshot that
   * served it and whether `saved` still has that file. A route whose assembly part the write
   * turned off or removed (`routePartsOffV1`) lost its page and links on purpose, and gets none.
   * A write that passes no basis snapshot reads the one its call read, else reads it again; a
   * failed read counts `project-service.source-target.record-routes-failed` and adds nothing.
   */
  async function recordRouteNotices(
    basis: SourceTargetSnapshotV1 | SourceTargetBasisV1,
    removed: readonly RemovedRecordRouteV1[],
    saved: SourceTargetSnapshotV1,
  ): Promise<readonly GateDiagnostic[]> {
    let source: SourceTargetSnapshotV1;
    try {
      source =
        "context" in basis
          ? basis
          : (readSnapshots.get(canonicalJson(basis)) ?? (await adapterSnapshot(basis)));
    } catch {
      workCount("project-service.source-target.record-routes-failed");
      return [];
    }
    const off = routePartsOffV1(source, saved);
    const pages = source.filePages?.routes.filter((row) => row.role === "page") ?? [];
    return recordRouteRemovedNoticesV1(
      removed.filter((row) => !off.has(row.route)),
      (route) => pages.find((row) => row.fullPath === route)?.file,
      (file) => saved.context.some((row) => row.path === file),
    );
  }
  /**
   * KST_FIELD_ADD_WROTE_TEMPLATE_INSTANCE for each instance a saved application write's field adds
   * wrote (`places` outcome `written`), then KST_FIELD_ADD_SKIPPED_TEMPLATE_INSTANCE for the lists
   * they skipped and KST_FIELD_ADD_BADGE_AVAILABLE for the badges slots they skipped, read from
   * the saved snapshot's NF; a failed read counts
   * `project-service.source-target.slot-pointers-failed` and adds nothing.
   */
  function writtenSlotNotices(
    invocation: TargetInvocation,
    saved: SourceTargetSnapshotV1,
  ): readonly GateDiagnostic[] {
    const places = (invocation.application ?? []).flatMap((entry) => entry.places ?? []);
    const written = places.some((place) => "instance" in place && place.outcome === "written");
    const skipped = places.some(
      (place) => "instance" in place && place.outcome === "skipped" && place.reason !== "badges",
    );
    const badges = places.some((place) => "reason" in place && place.reason === "badges");
    const notices = (build: () => readonly GateDiagnostic[]): readonly GateDiagnostic[] => {
      try {
        return workTimed("project-service.source-target.slot-pointers", build);
      } catch {
        workCount("project-service.source-target.slot-pointers-failed");
        return [];
      }
    };
    return [
      ...(written
        ? notices(() => writtenSlotPointerNoticesV1({ files: saved.norm.files, places }))
        : []),
      ...(skipped
        ? notices(() => skippedFieldAddNoticesV1({ files: saved.norm.files, places }))
        : []),
      ...(badges ? notices(() => fieldAddBadgeNoticesV1({ files: saved.norm.files, places })) : []),
    ];
  }
  /**
   * `basis`: the session's live plan the preparation derives from (`prepareOnTip`). `step`: a
   * session step's, which keeps a candidate only the checker refuses (`keepRefused`).
   */
  const adapterPrepare = (
    candidate: SourceTargetCandidateV1,
    basis?: JsonValue,
    step = false,
  ): ReturnType<SourceTargetAdapterV1["prepare"]> =>
    workTimedAsync("project-service.source-target.prepare", () =>
      step
        ? input.adapter.prepare(candidate, basis, true)
        : basis === undefined
          ? input.adapter.prepare(candidate)
          : input.adapter.prepare(candidate, basis),
    );
  /** Saves invocation `id`'s plan with the metadata stored beside it, under its key. */
  const adapterSave = (
    id: ToolInvocationIdV1,
    invocation: TargetInvocation,
  ): Promise<SourceTargetSaveOutcomeV1> =>
    workTimedAsync("project-service.source-target.save", () =>
      input.adapter.save(invocation.plan!, {
        ...(invocation.metadata === undefined ? {} : { metadata: invocation.metadata }),
        invocation: {
          invocationId: id,
          attachment: invocation.attachment,
          fingerprint: invocation.fingerprint,
          ...bindingOf(invocation),
        },
      }),
    );
  /**
   * What the save of `plan` records beside it: its revision metadata, the milestone captured now.
   * A failed read releases `plan`, which no record names yet.
   */
  async function capturedMetadata(
    plan: JsonValue,
    metadata: RevisionMetadataInputV1 | undefined,
  ): Promise<Pick<TargetInvocation, "metadata">> {
    if (input.adapter.captureMetadata === undefined) return {};
    try {
      return { metadata: await input.adapter.captureMetadata(metadata) };
    } catch (error) {
      await input.adapter.releasePrepared?.(plan);
      throw error;
    }
  }
  const backing: SourceTargetAuthoringBackingV1 = Object.freeze({
    read: () =>
      workTimedAsync("project-service.source-target.state-read", () => input.backing.read()),
    replace: (value: SourceTargetAuthoringStateV1) =>
      workTimedAsync("project-service.source-target.state-replace", () =>
        input.backing.replace(value),
      ).catch((error: unknown) => {
        // The backing dropped what it held; the drafts it loads again follow their saves again.
        followed = false;
        throw error;
      }),
    hold: (value: SourceTargetAuthoringStateV1) => input.backing.hold(value),
  });
  /** Run on the target's turn, after refusing a target that ended (its retained state is never served). */
  function serial<T>(action: () => Promise<T>): Promise<T> {
    return queue.run(target, async () => {
      const ended = await input.adapter.ended();
      if (ended !== null) throw Object.assign(new Error(ended.message), ended);
      return action();
    });
  }
  /** The call sessions of this target, by invocation id (`source-target-call-session.ts`). */
  const sessions = new Map<ToolInvocationIdV1, SourceTargetCallSessionV1>();
  function session(
    attachmentKey: string,
    invocationId: ToolInvocationIdV1,
    view?: SourceTargetCallSessionViewV1,
  ): SourceTargetCallSessionV1 {
    let open = sessions.get(invocationId);
    if (open === undefined) {
      open = createSourceTargetCallSessionV1({
        invocationId,
        attachmentKey,
        turn: (action) => queue.run(target, action).catch(() => undefined),
        step: (current, step, answers) => sessionStep(current, step, answers),
        async closed(closing, release) {
          if (sessions.get(invocationId) === closing) sessions.delete(invocationId);
          // Its live candidate, on a turn of its own once its running step reached it. A save's
          // turn released it already.
          if (release) await queue.run(target, () => releaseLive(closing)).catch(() => undefined);
        },
      });
      sessions.set(invocationId, open);
    }
    if (view !== undefined) open.attach(view);
    return open;
  }
  /** A session step's own context: its session, its input's key (none for a projection). */
  interface StepContext {
    readonly session: SourceTargetCallSessionV1;
    readonly key: SourceTargetCallInputKeyV1 | undefined;
  }
  /**
   * A session's step on its turn: its candidate at the session's basis, prepared as
   * `withPreparedCandidate` prepares it or its session's live one handed on again, and handed to
   * its view; answers the view's outcome. Never rejects: a fault is the view's.
   */
  async function sessionStep(
    current: SourceTargetCallSessionV1,
    step: SourceTargetCallStepV1,
    answers: SourceTargetPreviewAnswersV1 | undefined,
  ): Promise<string | undefined> {
    let outcome: string | undefined;
    try {
      const ended = await input.adapter.ended();
      if (ended !== null) throw Object.assign(new Error(ended.message), ended);
      const basis = current.basis ?? step.request.basis;
      const pinned = basis === undefined ? {} : { basis };
      // The key is read as the candidate is kept: a step's preparation may leave it keyless.
      const own: StepContext = {
        session: current,
        get key() {
          return step.key;
        },
      };
      outcome = isApplicationStep(step)
        ? await withPreparedApplicationWrite(
            { ...step.request, ...pinned },
            (preview) => step.consume(preview, answers),
            own,
          )
        : await withPreparedCandidate(
            { ...step.request, ...pinned },
            (preview) => step.consume(preview, answers),
            own,
          );
    } catch (error) {
      return step.fault(error);
    }
    // The live candidate this step kept or handed on painted: a save adopting it paints nothing.
    if (
      outcome === "painted" &&
      live?.session === current &&
      sameCallInputKeyV1(live.key, step.key)
    )
      live.painted = true;
    return outcome;
  }
  /** What a live candidate's view was handed: a prepared source candidate or prefix. */
  type LivePreview =
    | Extract<SourceTargetPreparedPreviewV1, { kind: "prepared" }>
    | Extract<SourceTargetPreparedApplicationPreviewV1, { kind: "prepared" }>;
  /**
   * The one live candidate of this target: the last candidate a call session's step prepared, a
   * projection or a candidate only the checker refused included, kept between turns for that
   * session's later steps (their derivation basis, `tipOf`) and its save. Every other turn that
   * prepares, saves, confirms or recovers releases it first, so it never coexists with another
   * preparation of this coordinator; read turns keep it. A preparation from any other caller
   * preempts it (`keepPrepared`).
   */
  let live:
    | {
        readonly session: SourceTargetCallSessionV1;
        /**
         * None for a projection, a refused candidate, or a tip a refused step derived from: no save
         * adopts it (`liveFor`).
         */
        key?: SourceTargetCallInputKeyV1;
        readonly basis: SourceTargetBasisV1;
        /** The stored draft generation the candidate read. */
        readonly generation: number;
        /** The `preparationContext` of the snapshot it was prepared from. */
        readonly context: string | undefined;
        /** The plan as the save takes it: a source candidate's with its renames declared. */
        plan: JsonValue;
        /** `shapeRenamesKey` of the renames `plan` declares. */
        declared: string;
        /**
         * What the session's view was handed; a step of the same input hands it on again. None
         * for a refused candidate.
         */
        preview?: LivePreview;
        /** An application prefix's whole preparation, which the adopting save uses as its own. */
        readonly application?: Extract<ApplicationPreparationV1, { kind: "prepared" }>;
        /** The session's view painted it. */
        painted: boolean;
      }
    | undefined;
  type Live = NonNullable<typeof live>;
  /**
   * Another writer prepares on the target: every open session's operations chain but `by`'s
   * closes (`chained-call-preparation.md` §2.9).
   */
  function closeChains(by?: SourceTargetCallSessionV1): void {
    for (const open of sessions.values()) if (open !== by) delete open.chain.tip;
  }
  /** Keep a step's candidate live, preemptible; false (nothing kept) when its plan is not live. */
  function keepLive(entry: Live): boolean {
    live = entry;
    const kept =
      input.adapter.keepPrepared?.(entry.plan, () => {
        if (live === entry) live = undefined;
        closeChains();
      }) ?? true;
    if (!kept) live = undefined;
    return kept;
  }
  /**
   * Release the live candidate, only `owner`'s when one is named. A failed release fails no turn:
   * nothing refers to a preview's plan once it left the slot.
   */
  async function releaseLive(owner?: SourceTargetCallSessionV1): Promise<void> {
    const held = live;
    if (held === undefined || (owner !== undefined && held.session !== owner)) return;
    live = undefined;
    try {
      await input.adapter.releasePrepared?.(held.plan);
    } catch {
      // Released or lost already.
    }
  }
  /**
   * `session`'s live candidate when it is what `key` prepares now: an equal input key at the same
   * basis, stored draft generation and preparation context. A `key` of no session step, or
   * undefined, equals none, as does a projection's keyless candidate.
   */
  function liveFor(
    session: SourceTargetCallSessionV1 | undefined,
    key: () => SourceTargetCallInputKeyV1 | undefined,
    basis: SourceTargetBasisV1,
    generation: number,
    context: string | undefined,
  ): Live | undefined {
    const held = live;
    return held !== undefined &&
      held.session === session &&
      sameBasis(held.basis, basis) &&
      held.generation === generation &&
      held.context === context &&
      sameCallInputKeyV1(held.key, key())
      ? held
      : undefined;
  }
  /**
   * `session`'s live candidate at `basis`, stored draft generation and preparation context,
   * whatever its input: the derivation basis of the session's next preparation.
   */
  function tipOf(
    session: SourceTargetCallSessionV1 | undefined,
    basis: SourceTargetBasisV1,
    generation: number,
    context: string | undefined,
  ): Live | undefined {
    const held = live;
    return held !== undefined &&
      held.session === session &&
      sameBasis(held.basis, basis) &&
      held.generation === generation &&
      held.context === context
      ? held
      : undefined;
  }
  /**
   * The save's own preparation when its session's live candidate is it (`liveFor`, by the save's
   * input `key`), taken from the slot; otherwise the live candidate is released and the save
   * prepares. Revision metadata is no preparation input: the save commits its own.
   */
  async function adoptLive(
    session: SourceTargetCallSessionV1 | undefined,
    snapshot: SourceTargetSnapshotV1,
    generation: number,
    key: () => SourceTargetCallInputKeyV1 | undefined,
  ): Promise<Live | undefined> {
    const held = liveFor(session, key, snapshot.basis, generation, snapshot.preparationContext);
    if (held === undefined) {
      await releaseLive();
      return undefined;
    }
    live = undefined;
    // Preempted already (its owner was told synchronously, so this only guards the contract).
    if (input.adapter.takeKept?.(held.plan) === false) return undefined;
    return held;
  }
  /**
   * A program mutation result with the program's persistence and heads. A saved result's settled
   * head is the revision it saved; otherwise the program's current settled head. When the heads
   * cannot be read the result is served without them rather than losing the outcome; a project
   * target, or a program that ended meanwhile, reports none.
   */
  async function withHeads(value: SourceTargetResultV1): Promise<SourceTargetResultV1> {
    if (value.persistence !== undefined) return value;
    let current: Awaited<ReturnType<SourceTargetAdapterV1["heads"]>>;
    try {
      current = await input.adapter.heads();
    } catch {
      return value;
    }
    if (current === null) return value;
    const saved =
      value.status === "saved" &&
      value.savedBasis?.kind === "program" &&
      value.savedBasis.intent === "update"
        ? value.savedBasis.head
        : undefined;
    const settledHead = saved ?? current.settledHead;
    return freezeJson({
      ...value,
      persistence: current.persistence,
      settledHead,
      savedHead: current.persistence === "durable" ? settledHead : null,
    });
  }
  /** Whether this owner's drafts followed their own saves since the state was loaded (`state`). */
  let followed = false;
  async function state(): Promise<SourceTargetAuthoringStateV1> {
    let row = (await backing.read()) ?? ownState({ target, drafts: {}, invocations: {} });
    if (canonicalJson(row.target) !== canonicalJson(target))
      throw new TypeError("authoring backing belongs to another target");
    if (!followed && Object.keys(row.drafts).length > 0) {
      try {
        const next = await followOwnSaves(row, await adapterSnapshot(), Object.keys(row.drafts));
        followed = true;
        if (next !== row) {
          await backing.hold(next);
          row = next;
        }
      } catch {
        /* the next read tries again; until then a draft behind its own saves refuses as stale */
      }
    }
    return row;
  }
  function attachment(key: string): string {
    return sourceTargetAttachmentIdV1(key);
  }
  function clean(snapshot: SourceTargetSnapshotV1, generation = 0): TargetDraft {
    return { basis: snapshot.basis, generation, dirty: false, invalidated: false };
  }
  /**
   * A draft holding `files` at `snapshot`'s basis: clean (files not kept) when they are the
   * snapshot's. A dirty one keeps the edited draft's `refusal` record for this call's result.
   */
  function holding(
    snapshot: SourceTargetSnapshotV1,
    generation: number,
    files: readonly TargetSourceFileV1[],
    metadata: RevisionMetadataInputV1 | undefined,
    refusal: DraftRefusal | undefined,
  ): TargetDraft {
    const kept = metadata === undefined ? {} : { metadata };
    const changes = sourceTargetDraftChangesV1(snapshot.files, files);
    return changes.length === 0
      ? { ...clean(snapshot, generation), ...kept }
      : {
          basis: snapshot.basis,
          generation,
          files,
          changes,
          dirty: true,
          invalidated: false,
          ...kept,
          ...(refusal === undefined ? {} : { refusal }),
        };
  }
  /** What the draft holds, at `snapshot`, which names a clean draft's basis. */
  function draftFiles(
    draft: TargetDraft,
    snapshot: SourceTargetSnapshotV1,
  ): readonly TargetSourceFileV1[] {
    if (draft.dirty) return draft.files;
    if (!sameBasis(draft.basis, snapshot.basis))
      throw new TypeError("a clean draft is read only at its basis");
    return snapshot.files;
  }
  /**
   * A clean draft whose head moved without any source change (a library swap admits one) still
   * holds exactly what the agent read, so an edit takes the new head instead of refusing KST_SOURCE_TARGET_STALE.
   * Preparation assesses the edit against that head. Its basis's files are read from history; a
   * basis history cannot load is a moved source, and the edit refuses KST_SOURCE_TARGET_STALE (the draft holds
   * nothing unsaved).
   */
  async function sourceUnchanged(
    draft: TargetDraft,
    snapshot: SourceTargetSnapshotV1,
  ): Promise<boolean> {
    if (draft.dirty || sameBasis(draft.basis, snapshot.basis)) return false;
    let files: readonly TargetSourceFileV1[];
    try {
      files =
        input.adapter.basisFiles === undefined
          ? (await adapterSnapshot(draft.basis)).files
          : await input.adapter.basisFiles(draft.basis);
    } catch {
      return false;
    }
    return canonicalJson(files) === canonicalJson(snapshot.files);
  }
  function heldDraftCurrent(
    held: SourceTargetResultV1,
    draft: TargetDraft,
    snapshot: SourceTargetSnapshotV1,
  ): boolean {
    return (
      draft.generation === held.draft.generation &&
      draft.dirty === held.draft.dirty &&
      sameBasis(draft.basis, snapshot.basis)
    );
  }
  function facts(draft: TargetDraft): SourceTargetDraftV1 {
    return Object.freeze({
      generation: draft.generation,
      dirty: draft.dirty,
      invalidated: draft.invalidated,
    });
  }
  function result(
    status: SourceTargetResultV1["status"],
    basis: SourceTargetBasisV1,
    draft: TargetDraft,
    diagnostics: readonly GateDiagnostic[] = [],
    savedBasis?: SourceTargetBasisV1,
  ): SourceTargetResultV1 {
    return freezeJson({
      revision: 1,
      target,
      basis,
      status,
      draft: facts(draft),
      // A rewrite param is the planner's: a result shows its notice, never the param.
      diagnostics: diagnostics.map(withoutRewriteV1),
      ...(savedBasis === undefined ? {} : { savedBasis }),
    });
  }
  function catalogOutcomes(row: CatalogOutcomes): CatalogOutcomes {
    return {
      ...(row.created === undefined ? {} : { created: row.created }),
      ...(row.templates === undefined ? {} : { templates: row.templates }),
      ...(row.instance === undefined ? {} : { instance: row.instance }),
      ...(row.assembly === undefined ? {} : { assembly: row.assembly }),
      ...(row.dropped === undefined ? {} : { dropped: row.dropped }),
      ...(row.modules === undefined ? {} : { modules: row.modules }),
      ...(row.removal === undefined ? {} : { removal: row.removal }),
      ...(row.skippedChecks === undefined ? {} : { skippedChecks: row.skippedChecks }),
    };
  }
  /**
   * Outcomes as a result reports them. A created template instance is `template`; a created
   * assembly is its identity in `assembly` with `parts` and `covered` beside it; an update or
   * detach names the `instance` or `assembly` it changed.
   */
  function reportedOutcomes({ created, ...row }: CatalogOutcomes): Partial<SourceTargetResultV1> {
    return {
      ...catalogOutcomes(row),
      ...(created === undefined
        ? {}
        : "assembly" in created
          ? { ...created }
          : { template: created }),
    };
  }
  /** The routing marker a routed invocation keeps, on its record and on each result it settles to. */
  function routedOf({
    routed,
    related,
    app,
  }: TargetInvocation): Pick<TargetInvocation, "routed" | "related" | "app"> {
    return {
      ...(routed === undefined ? {} : { routed }),
      ...(related === undefined ? {} : { related }),
      ...(app === undefined ? {} : { app }),
    };
  }
  /** An adapter's module changes as a result reports them: omitted when no module was written. */
  function moduleOutcomes(
    modules: readonly SourceTargetModuleChangeV1[] | undefined,
    observe = true,
  ): Pick<TargetInvocation, "modules"> {
    if (modules === undefined || modules.length === 0) return {};
    if (observe) input.observeModules?.(modules);
    return { modules };
  }
  /**
   * The modules a saved source edit landed other than as sent: each written file whose saved text
   * differs from the draft text the save admitted (auto-repair or auto-reprint changed it), with
   * the line diff from the text sent to the text saved. Empty when every file landed as sent. The
   * sent text is a draft no normalization issued, so its hunks open bare (`@@`).
   */
  function alteredModules(
    sent: readonly TargetSourceFileV1[],
    saved: readonly TargetSourceFileV1[],
  ): readonly SourceTargetModuleChangeV1[] {
    const landed = new Map(saved.map((file) => [file.path, file.source] as const));
    return sent.flatMap((file): SourceTargetModuleChangeV1[] => {
      const text = landed.get(file.path);
      if (text === undefined || text === file.source) return [];
      return [
        {
          path: file.path,
          change: "reprinted",
          reason: "host-altered",
          lineCount: nfSourceLinesV1(text).length,
          ...renderNfModuleHunksV1(file.source, nfLineDiffHunksV1(file.source, text), []),
        },
      ];
    });
  }
  /**
   * `carried`: what the call's preview answers did to this save. A saved result notes what it
   * applied (KST_PREVIEW_ANSWERS_AT_SAVE `applied`), and a save that asks again notes the subjects the person declined
   * (KST_PREVIEW_ANSWERS_AT_SAVE `declined`).
   */
  async function settle(
    row: SourceTargetAuthoringStateV1,
    id: ToolInvocationIdV1,
    invocation: TargetInvocation,
    outcome: SourceTargetSaveOutcomeV1,
    carried?: {
      readonly covered?: SourceTargetConfirmationCoverageV1;
      readonly declined?: readonly AdmissionReasonSubjectV1[];
      /** The call's preview answers, which the notes record. */
      readonly answers?: SourceTargetPreviewAnswersV1;
    },
    /** A source write's basis snapshot, which its slot pointer notices read (`slotPointerNotices`). */
    source?: SourceTargetSnapshotV1,
  ): Promise<SourceTargetResultV1> {
    const draft = row.drafts[invocation.attachment]!;
    if (outcome.kind === "uncertain")
      return result("uncertain", invocation.basis, draft, [
        ...outcome.diagnostics,
        ...writeNotes(invocation),
        ...routerLinkRewriteNoticesV1(invocation.linkRewrites, "drafted"),
      ]);
    // A clean draft holds no confirmable source: only misfit rows and rename questions,
    // which `confirm` answers, keep a plan-carrying save (catalog, element edit) held. A held
    // start's repair confirms the head's source itself (`repairsCleanDraft`).
    if (
      outcome.kind === "confirmation-required" &&
      !draft.dirty &&
      !(invocation.accepting === true && input.adapter.repairsCleanDraft?.() === true) &&
      (outcome.confirmation.misfits?.length ?? 0) === 0 &&
      (outcome.confirmation.renameQuestions?.length ?? 0) === 0
    ) {
      outcome = {
        kind: "refused",
        diagnostics: [
          diagnostic(
            "KST_SOURCE_REQUEST_INVALID",
            "This change asked for a confirmation its request did not carry, and a clean draft holds nothing to confirm; nothing was saved. Send the request again: a confirmation-required result lists the reasons to approve",
            "fix-source-request",
            { component: "source-target", reason: "request-shape" },
          ),
        ],
      };
    }
    if (outcome.kind === "confirmation-required") {
      // A held catalog change names what it changes, as a drafted one does.
      const declined =
        carried?.declined === undefined || carried.declined.length === 0
          ? []
          : [declinedPreviewAnswersNote(carried.declined, carried.answers)];
      const final = await withHeads(
        freezeJson({
          ...result("confirmation-required", invocation.basis, draft, [
            ...(outcome.diagnostics ?? []),
            ...declined,
            ...requiredFieldRowValuesNotes(outcome.confirmation.misfits ?? [], draft.dirty),
            ...writeNotes(invocation),
            ...routerLinkRewriteNoticesV1(invocation.linkRewrites, "drafted"),
          ]),
          ...reportedOutcomes(invocation),
          ...replacementOutcomes(invocation.replacements),
          ...routedOf(invocation),
          confirmation: { ...outcome.confirmation, operationId: id },
        }),
      );
      const kept = withoutRefusal(draft);
      await backing.replace(
        ownState({
          ...row,
          drafts: kept === draft ? row.drafts : { ...row.drafts, [invocation.attachment]: kept },
          invocations: { ...row.invocations, [id]: { ...invocation, result: final } },
        }),
      );
      const misfits = outcome.confirmation.misfits?.length ?? 0;
      const renameQuestions = outcome.confirmation.renameQuestions?.length ?? 0;
      if ((misfits > 0 || renameQuestions > 0) && !reportedHolds.has(id)) {
        reportedHolds.add(id);
        observeHold({
          kind: "held",
          operationId: id,
          reasons: outcome.confirmation.reasons,
          misfits,
          ...(renameQuestions === 0 ? {} : { renameQuestions }),
        });
      }
      return final;
    }
    const savedBasis =
      outcome.kind === "saved" ? ownSourceTargetBasisV1(outcome.basis, target) : undefined;
    const savedSnapshot = savedBasis === undefined ? undefined : await adapterSnapshot(savedBasis);
    if (savedSnapshot !== undefined && !sameBasis(savedSnapshot.basis, savedBasis!))
      throw new TypeError("saved target snapshot returned another basis");
    const ownedDraft =
      savedSnapshot === undefined
        ? draft
        : clean(savedSnapshot, draft.generation + (draft.dirty ? 0 : 1));
    const applied =
      outcome.kind === "saved" && carried !== undefined
        ? appliedPreviewAnswersNote(carried.covered, carried.answers)
        : undefined;
    const notes = [
      ...writeNotes(invocation),
      ...routerLinkRewriteNoticesV1(invocation.linkRewrites, "saved"),
      ...(applied === undefined ? [] : [applied]),
      ...(savedSnapshot === undefined ? [] : unservedLinkNotes(invocation.basis, savedSnapshot)),
      ...(savedSnapshot === undefined ? [] : stylesheetNotes(invocation, savedSnapshot)),
      ...(savedSnapshot !== undefined && outcome.kind === "saved" && outcome.assessed !== undefined
        ? offTokenNotes(invocation, outcome.assessed, savedSnapshot)
        : []),
      ...(savedSnapshot === undefined ? [] : slotPointerNotices(source, draft, savedSnapshot)),
      ...(outcome.kind === "saved" &&
      outcome.recordRoutesRemoved !== undefined &&
      savedSnapshot !== undefined
        ? await recordRouteNotices(
            source ?? invocation.basis,
            outcome.recordRoutesRemoved,
            savedSnapshot,
          )
        : []),
      ...(outcome.kind === "saved" ? (outcome.notices ?? []) : []),
      ...(savedSnapshot === undefined ? [] : writtenSlotNotices(invocation, savedSnapshot)),
      // A sent child list that left out recorded children removed them: the append that adds them back.
      ...(outcome.kind === "saved" ? removedChildrenNoticesV1(invocation.application ?? []) : []),
      // A cards list hides the headers of columns the write sent: the writes that show them.
      ...(outcome.kind === "saved"
        ? (invocation.application ?? []).flatMap((row) =>
            cardHeadersNoticesV1(row.cardHeaders ?? []),
          )
        : []),
      ...(outcome.kind === "saved" ? staleFieldsNoticesV1(invocation.application ?? []) : []),
      ...(outcome.kind === "saved" ? restoredFieldsNoticesV1(invocation.application ?? []) : []),
      // A batched app.update's theme is checked for contrast as a lone one is (`routedWriteToolResult`).
      ...(outcome.kind !== "saved"
        ? []
        : (invocation.application ?? []).flatMap((row) =>
            (row.lowContrast ?? []).map(lowContrastNoteV1),
          )),
      // A field add's new columns: the header each got and the writes that change it.
      ...(outcome.kind !== "saved"
        ? []
        : (invocation.application ?? []).flatMap((row) =>
            row.headers === undefined ? [] : [applicationFieldHeaderNoticeV1(row.headers)],
          )),
      // A field add whose rename gave two values one: the merged records.
      ...(outcome.kind !== "saved"
        ? []
        : (invocation.application ?? []).flatMap((row) =>
            row.enumMerges === undefined ? [] : [enumValuesMergedNoticeV1(row.enumMerges)],
          )),
    ];
    const refusals =
      outcome.kind === "saved"
        ? []
        : invocation.origins === undefined
          ? outcome.diagnostics
          : applicationOriginRefusalV1(invocation.origins, outcome.diagnostics).diagnostics;
    const reported = freezeJson({
      ...result(
        outcome.kind === "saved"
          ? "saved"
          : draft.dirty && invocation.accepting !== true
            ? "drafted"
            : "refused",
        savedBasis ?? invocation.basis,
        // A batch planned again at the save names its refused entries as the request does.
        ownedDraft,
        outcome.kind === "saved"
          ? notes
          : [
              ...refusals,
              // A held value refused the removal its rewrite names: the refusal says what to send.
              ...writeNotes(
                heldEnumValueRefusal(refusals) ? withoutEnumRemovals(invocation) : invocation,
                "refused",
              ),
              ...routerLinkRewriteNoticesV1(invocation.linkRewrites, "drafted"),
            ],
        savedBasis,
      ),
      ...replacementOutcomes(invocation.replacements),
      ...routedOf(invocation),
    });
    // An application write's entries: each member's area and rule, and the area problems, read from the saved
    // revision's projection when an area entry has them, and a moved element's address from its roster. A
    // copied area (`copiedArea`) is no area entry: its area and rule come from the write, so it reads none.
    // A coded refusal of that read reports what lowering knows; the save stands. A program
    // has no projection.
    let application: SourceTargetResultV1["application"];
    if (invocation.application !== undefined && savedSnapshot !== undefined) {
      const read =
        target.kind === "project" && invocation.application.some((row) => row.area !== undefined)
          ? await applicationProjectionAtV1(input.adapter, savedSnapshot)
          : undefined;
      application = applicationWriteResultV1(
        invocation.application,
        read?.kind === "projection" ? read.projection : undefined,
        invocation.origins,
        savedSnapshot.roster,
      );
    }
    // A recipe's link taken from its fields under the reverse side's name: a note on the save.
    const links =
      application === undefined
        ? []
        : [
            ...applicationRecipeLinkNoticesV1(invocation.origins),
            // A link collection a collection.create made that no page lists: the ManyToMany entry that lists it.
            ...(savedSnapshot === undefined
              ? []
              : applicationLinkCollectionNoticesV1(application.entries, savedSnapshot.norm.files)),
            // A borrowed collection keeps its title: the source edit that sets the CRUD's titleField.
            ...(savedSnapshot === undefined
              ? []
              : applicationBorrowedTitleNoticesV1(application.entries, savedSnapshot.norm.files)),
          ];
    const home =
      application === undefined || input.starterPlaceholders === undefined
        ? undefined
        : homePlaceholderNotice(application.entries, savedSnapshot!, input.starterPlaceholders);
    // A create whose component nothing renders: the write that shows it.
    const unrendered =
      application === undefined || savedSnapshot === undefined
        ? []
        : unrenderedNotices(application.entries, savedSnapshot.norm.files);
    // A refused save changed nothing; a drafted one (a marker change kept in a dirty draft) changed the draft.
    // A source edit's text the host changed on the way in is shown as it landed.
    const altered =
      savedSnapshot === undefined || !draft.dirty || invocation.modules !== undefined
        ? []
        : alteredModules(draft.files, savedSnapshot.files);
    // A save of a draft saved every path its changes hold, which its request may not name (an
    // accepted draft, or an edit on a dirty draft): the tool surface adds the request's first.
    const changedPaths =
      savedSnapshot !== undefined && draft.dirty
        ? { paths: draft.changes.map((change) => change.path) }
        : {};
    // A save's refusal is no admission refusal of the draft: it sets the record's diagnostics only.
    const noted = noteRefusal(
      ownedDraft,
      await withHeads(
        reported.status === "refused"
          ? reported
          : freezeJson({
              ...reported,
              ...(home === undefined && links.length === 0 && unrendered.length === 0
                ? {}
                : {
                    diagnostics: [
                      ...reported.diagnostics,
                      ...links,
                      ...unrendered,
                      ...(home === undefined ? [] : [home]),
                    ],
                  }),
              ...reportedOutcomes(invocation),
              ...(application === undefined ? {} : { application }),
              ...(altered.length === 0 ? {} : { modules: altered }),
              ...changedPaths,
            }),
      ),
      false,
    );
    const final = noted.result;
    const next = ownState({
      ...row,
      drafts: { ...row.drafts, [invocation.attachment]: noted.draft },
      invocations: {
        ...row.invocations,
        [id]: {
          fingerprint: invocation.fingerprint,
          ...bindingOf(invocation),
          attachment: invocation.attachment,
          basis: invocation.basis,
          // A settled save's plan is spent: no retry saves it again.
          result: final,
          ...catalogOutcomes(invocation),
          ...replacementOutcomes(invocation.replacements),
          ...(invocation.application === undefined ? {} : { application: invocation.application }),
          ...(invocation.origins === undefined ? {} : { origins: invocation.origins }),
          ...(invocation.accepting === true ? { accepting: true } : {}),
          ...routedOf(invocation),
        },
      },
    });
    // A project save that changed nothing the state record stores (no dirty draft, metadata or
    // refusal record before it) is held, not written: its commit records its key (`known`
    // rebuilds its result), and its clean draft follows its own saves (`followOwnSaves`). Any
    // other result is stored before the reply.
    const stored = await backing.read();
    const before = stored?.drafts[invocation.attachment];
    if (
      outcome.kind === "saved" &&
      target.kind === "project" &&
      before?.dirty !== true &&
      before?.metadata === undefined &&
      before?.refusal === undefined &&
      stored?.invocations[id] === undefined
    )
      await backing.hold(next);
    else await backing.replace(next);
    return final;
  }
  /** A save whose outcome the commit point cannot say yet; its retry asks again. */
  const unknownSave = (): GateDiagnostic =>
    diagnostic(
      "KST_PROGRAM_SAVE_UNSETTLED",
      "The save's outcome is unknown; send the same invocation again, which finds it if it was committed",
      "retry-program-save",
      {
        outcome: "unknown",
        programId: target.kind === "program" ? target.programId : null,
      },
    );
  /** Saves invocation `id`'s plan under its key and settles it; any throw asks the commit point. */
  async function save(
    row: SourceTargetAuthoringStateV1,
    id: ToolInvocationIdV1,
    invocation: TargetInvocation,
    carried?: Parameters<typeof settle>[4],
    source?: SourceTargetSnapshotV1,
  ): Promise<SourceTargetResultV1> {
    try {
      return await settle(row, id, invocation, await adapterSave(id, invocation), carried, source);
    } catch {
      return afterThrow(row, id, invocation);
    }
  }
  /**
   * After a save threw (a state write included): a commit the commit point recorded answers its
   * reduced `saved` (`committed`); anything else answers `uncertain` (KST_PROGRAM_SAVE_UNSETTLED `unknown`), and a
   * retry asks again.
   */
  async function afterThrow(
    row: SourceTargetAuthoringStateV1,
    id: ToolInvocationIdV1,
    invocation: TargetInvocation,
  ): Promise<SourceTargetResultV1> {
    try {
      const found = await input.adapter.lookupInvocation(id);
      if (found.kind === "saved") return await committed(row, id, found);
    } catch {
      /* uncertain below */
    }
    return result("uncertain", invocation.basis, row.drafts[invocation.attachment]!, [
      unknownSave(),
    ]);
  }
  /**
   * `row` with each draft of `keys` behind `snapshot` moved to it when only that attachment's own
   * saves moved the target since (`savesSince`): what those saves' settles did to it in memory,
   * which a held settle does not write and a restart or a failed write lost. A dirty draft's bytes
   * are in the first of those saves. An invalidated draft stays.
   */
  async function followOwnSaves(
    row: SourceTargetAuthoringStateV1,
    snapshot: SourceTargetSnapshotV1,
    keys: readonly string[],
  ): Promise<SourceTargetAuthoringStateV1> {
    let drafts: Record<string, TargetDraft> | undefined;
    for (const key of keys) {
      const draft = row.drafts[key];
      if (draft === undefined || draft.invalidated || sameBasis(draft.basis, snapshot.basis))
        continue;
      let saves: number | null;
      try {
        saves = await input.adapter.savesSince(draft.basis, key);
      } catch {
        saves = null;
      }
      if (saves === null || saves === 0) continue;
      // A clean save advances the generation; a dirty draft's save keeps it.
      (drafts ??= { ...row.drafts })[key] = clean(
        snapshot,
        draft.generation + saves - (draft.dirty ? 1 : 0),
      );
    }
    return drafts === undefined ? row : ownState({ ...row, drafts });
  }
  /**
   * The reduced `saved` result of a save its commit point recorded: its revision, its attachment's
   * draft having followed its own saves (`followOwnSaves`), and heads; no entries, module changes,
   * catalog outcomes or notes. Its record and draft are held in memory (a program's written; a
   * failed write leaves the next retry to ask again).
   */
  async function committed(
    row: SourceTargetAuthoringStateV1,
    id: ToolInvocationIdV1,
    found: Extract<SourceTargetInvocationLookupV1, { kind: "saved" }>,
  ): Promise<SourceTargetResultV1> {
    const snapshot = await adapterSnapshot();
    const { attachment: key, fingerprint, binding } = found.key;
    const followed = await followOwnSaves(row, snapshot, [key]);
    // A saved result ends the run of refusals.
    const draft = withoutRefusal(followed.drafts[key] ?? clean(snapshot));
    const final = await withHeads(result("saved", found.basis, draft, [], found.basis));
    const next = ownState({
      ...followed,
      drafts: { ...followed.drafts, [key]: draft },
      invocations: {
        ...followed.invocations,
        [id]: {
          fingerprint,
          ...(binding === undefined ? {} : { binding }),
          attachment: key,
          basis: found.basis,
          result: final,
        },
      },
    });
    try {
      await (target.kind === "project" ? backing.hold(next) : backing.replace(next));
    } catch {
      /* the next retry asks the commit point again */
    }
    return final;
  }
  /**
   * What invocation `id` already answers, the one rule every retry, recovery and confirmation
   * reads: its stored result, unless that is a held confirmation; else, or with none, the commit
   * point's (`lookupInvocation`). A save recorded there settles `saved` (`committed`); none
   * answers the held result or undefined (a new call); a commit
   * point that cannot say answers `uncertain`, storing nothing. `check` throws on a request that
   * changed under the id; `attachment` is the caller's, for a result with no record.
   */
  /**
   * `id`'s answer: this coordinator's record, else the save history recorded under it. A save keyed
   * by another attachment than the record's or `attachment` (another conversation's), or by one no
   * draft of this coordinator can have (`reprint`'s `engine:` key), is not this call's: it
   * conflicts, or with `ownOnly` (a confirmation, which needs this coordinator's record) it is
   * absent.
   */
  async function known(
    row: SourceTargetAuthoringStateV1,
    id: ToolInvocationIdV1,
    check: (record: { readonly fingerprint: string; readonly binding?: string }) => void,
    attachment?: string,
    ownOnly = false,
  ): Promise<SourceTargetResultV1 | undefined> {
    const stored = row.invocations[id];
    if (stored !== undefined) check(stored);
    if (stored?.result !== undefined && stored.result.status !== "confirmation-required")
      return stored.result;
    let found: SourceTargetInvocationLookupV1;
    try {
      found = await input.adapter.lookupInvocation(id);
    } catch {
      found = { kind: "uncertain", diagnostics: [] };
    }
    if (found.kind === "absent") return stored?.result;
    if (found.kind === "uncertain") {
      const snapshot = await adapterSnapshot();
      const draft = row.drafts[stored?.attachment ?? attachment ?? ""] ?? clean(snapshot);
      return result("uncertain", stored?.basis ?? snapshot.basis, draft, [
        unknownSave(),
        ...found.diagnostics,
      ]);
    }
    const own = stored?.attachment ?? attachment;
    if (
      own === undefined
        ? ownOnly || !DRAFT_ATTACHMENT.test(found.key.attachment)
        : found.key.attachment !== own
    ) {
      if (ownOnly) return stored?.result;
      throw new TypeError("invocation retry changed its exact target request");
    }
    check(found.key);
    return committed(row, id, found);
  }
  /**
   * `template_read {recipe}`: a library recipe read against the
   * application projection at the accepted head, which candidates and expansion read. A
   * program takes no recipe.
   */
  async function readRecipe(
    query: Extract<SourceTargetTemplateQueryV1, { kind: "read-recipe" }>,
  ): Promise<SourceTargetTemplateResultV1> {
    if (target.kind !== "project")
      return {
        kind: "refused",
        diagnostics: [
          diagnostic(
            "KST_SOURCE_REQUEST_INVALID",
            "A recipe writes the project's application; a program has none",
            "fix-source-request",
            {
              component: "template_read",
              reason: "request-shape",
              field: "target",
              expected: "project",
            },
          ),
        ],
      };
    const record = libraryRecipeV1(query.recipe);
    if (record === undefined)
      return {
        kind: "refused",
        diagnostics: [recipeNotFoundV1(query.recipe, "read", query.params)],
      };
    const snapshot = await adapterSnapshot();
    const at = await applicationProjectionAtV1(input.adapter, snapshot);
    if (at.kind === "refused") return at;
    const { recipe, description, area, params, entries, keys, diagnostics } = readRecipeV1(
      record,
      query.params,
      recipeFactsV1(
        at.projection,
        snapshot.norm,
        snapshotRoutingV1(snapshot),
        snapshot.entryModule,
      ),
    );
    return {
      kind: "recipe",
      recipe,
      description,
      area,
      params,
      ...(entries === undefined ? {} : { entries, keys: keys! }),
      diagnostics,
    };
  }
  async function observe(
    attachmentKey: string,
    view: "draft" | "accepted" = "draft",
  ): Promise<SourceTargetAuthoringObservationV1> {
    let row = await state();
    const snapshot = await adapterSnapshot();
    const key = attachment(attachmentKey);
    let draft = row.drafts[key] ?? clean(snapshot);
    if (!sameBasis(draft.basis, snapshot.basis))
      draft = draft.dirty ? invalidatedDraft(draft) : clean(snapshot, draft.generation + 1);
    if (row.drafts[key] !== draft) {
      row = ownState({ ...row, drafts: { ...row.drafts, [key]: draft } });
      await backing.replace(row);
    }
    return Object.freeze({
      ...snapshot,
      files: view === "accepted" ? snapshot.files : draftFiles(draft, snapshot),
      acceptedFiles: snapshot.files,
      draftBasis: draft.basis,
      draft: facts(draft),
    });
  }
  async function peek(
    attachmentKey: string,
  ): Promise<SourceTargetAuthoringObservationV1 | undefined> {
    const row = await state();
    if (row.drafts[attachment(attachmentKey)]?.dirty === true) return undefined;
    const snapshot = await adapterSnapshot();
    return Object.freeze({
      ...snapshot,
      acceptedFiles: snapshot.files,
      draftBasis: snapshot.basis,
      draft: Object.freeze({
        generation: row.drafts[attachment(attachmentKey)]?.generation ?? 0,
        dirty: false,
        invalidated: false,
      }),
    });
  }
  async function peekAccepted(): Promise<SourceTargetSnapshotV1> {
    return adapterSnapshot();
  }
  async function applicationProjectionInputs(
    from: ApplicationProjectionReaderV1,
    reuse: ((basis: SourceTargetBasisV1) => boolean) | undefined,
  ): Promise<ApplicationProjectionInputsResultV1> {
    const { applicationCatalog } = input.adapter;
    if (target.kind !== "project")
      throw new Error("This source target has no application projection");
    const refused = (diagnostics: readonly GateDiagnostic[]): ApplicationProjectionInputsResultV1 =>
      freezeJson({ kind: "refused", diagnostics });
    let snapshot: SourceTargetSnapshotV1, draft: SourceTargetDraftV1 | undefined;
    if (from === "accepted") {
      snapshot = await peekAccepted();
    } else {
      const {
        draft: observed,
        acceptedFiles: _accepted,
        draftBasis: _draftBasis,
        ...observedSnapshot
      } = await observe(from.attachmentKey);
      // The projection reads accepted source; a dirty draft would show the agent another application.
      if (observed.dirty)
        return refused([
          diagnostic(
            "KST_WORKING_DRAFT_PENDING",
            "Settle this conversation's working draft before reading the application",
            "settle-working-draft",
            { tool: "application_read", pendingCount: observedSnapshot.files.length },
          ),
        ]);
      snapshot = observedSnapshot;
      draft = observed;
    }
    if (snapshot.semanticUnavailable !== undefined) return refused([snapshot.semanticUnavailable]);
    if (reuse?.(snapshot.basis) === true)
      return { kind: "reused", basis: snapshot.basis, ...(draft === undefined ? {} : { draft }) };
    // The catalog port reads exactly the head `snapshot` names and refuses rather than serve another.
    const catalog =
      applicationCatalog === undefined ? undefined : await applicationCatalog(snapshot);
    if (catalog?.kind === "refused") return refused(catalog.diagnostics);
    return {
      kind: "inputs",
      inputs: Object.freeze({
        snapshot,
        ...(draft === undefined ? {} : { draft }),
        collections: applicationProjectionCollectionsV1(snapshot.norm),
        ...(catalog === undefined ? {} : { catalog: catalog.catalog }),
      }),
    };
  }
  /**
   * An `application_write` refusal as its result reports it: a diagnostic an NF operation of a
   * lowered area entry raised names that entry's kind, and `application.entries` names the refused
   * entries.
   */
  function applicationRefusalResult(
    basis: SourceTargetBasisV1,
    draft: TargetDraft,
    operations: readonly ApplicationOperationV1[],
    { diagnostics, indexes }: ApplicationRefusalV1,
  ): SourceTargetResultV1 {
    return freezeJson({
      ...result(
        "refused",
        basis,
        draft,
        diagnostics.map((row) => {
          const params = row.repair?.params as Record<string, unknown> | undefined;
          const entry = typeof params?.index === "number" ? operations[params.index] : undefined;
          return entry === undefined ||
            !isApplicationAreaWriteV1(entry) ||
            !Object.hasOwn(params!, "operation")
            ? row
            : {
                ...row,
                repair: { ...row.repair!, params: { ...params, operation: entry.kind } },
              };
        }),
      ),
      ...(indexes.length === 0
        ? {}
        : {
            application: {
              entries: [
                ...new Map(
                  indexes.map((row) =>
                    typeof row === "number"
                      ? [row, { index: row, outcome: "refused" as const }]
                      : [row.index, row],
                  ),
                ).values(),
              ].sort((a, b) => a.index - b.index),
            },
          }),
    });
  }
  const refusedApplication = (
    diagnostics: readonly GateDiagnostic[],
    indexes: readonly (number | ApplicationWriteEntryResultV1)[] = [],
    basis?: JsonValue,
    typeErrors?: readonly GateDiagnostic[],
    modules?: readonly SourceTargetModuleChangeV1[],
  ): ApplicationRefusalV1 => ({
    kind: "refused",
    diagnostics,
    indexes,
    ...(basis === undefined ? {} : { basis }),
    ...(basis === undefined || typeErrors === undefined
      ? {}
      : { typeErrors, ...(modules === undefined ? {} : { modules }) }),
  });
  /** KST_SOURCE_TARGET_STALE for the operation at `index`, whose `field` names an address the basis does not hold. */
  const staleApplicationAddress = (
    field: string,
    stale: Extract<ApplicationSiteRefusalV1, { readonly kind: "stale" }>,
    index: number,
  ): ApplicationRefusalV1 =>
    refusedApplication(
      [
        diagnostic("KST_SOURCE_TARGET_STALE", `${field}: ${stale.message}`, "reread-source-basis", {
          reason: stale.reason,
          index,
        }),
      ],
      [index],
    );
  /**
   * An `application_write`'s entries lowered at `snapshot` into the batch its planner takes. Each NF
   * node address resolves to its node handle and each refactor to its NF operation, so the batch
   * retained is the host form a replay plans into the same bytes without the roster that issued
   * the addresses; each recipe expands, and the NF node operations group into element edits. It
   * reads the projection or the NF of the basis only when an entry needs them, and writes nothing.
   */
  async function lowerApplicationWrite(
    operations: readonly ApplicationOperationV1[],
    snapshot: SourceTargetSnapshotV1,
  ): Promise<ApplicationLoweringV1> {
    // Before the projection is read: an entry no planner takes on this target refuses without it.
    const supported = applicationSupportedEntriesV1(
      operations,
      target.kind === "project" ? "project" : "program",
    );
    if (supported.kind === "refused")
      return refusedApplication(supported.diagnostics, [supported.index]);
    // The projection at the basis, only when an entry plans with its facts, a recipe expands against
    // it, or a CRUD create looks for its relationship targets' record details.
    const recipes = operations.some((entry) => entry.kind === "recipe.expand");
    const related = !recipes && operations.some(crudRelatesV1);
    let projection: ApplicationProjectionV1 | undefined;
    if (recipes || related || applicationBatchNeedsFactsV1(operations)) {
      const at = await applicationProjectionAtV1(input.adapter, snapshot);
      if (at.kind === "refused") return refusedApplication(at.diagnostics);
      projection = at.projection;
    }
    const norm = snapshot.norm;
    const entries: ApplicationOperationV1[] = [];
    let refactor: ApplicationRefactorOperationV1 | undefined;
    for (const [index, entry] of operations.entries()) {
      if (isApplicationRefactorKindV1(entry.kind)) {
        // A refactor names a decl: or collection: node, or a site address, resolved at the basis to the NF node handle the host form carries.
        refactor = entry as ApplicationRefactorOperationV1;
        const files = norm.files;
        let collections: ReturnType<typeof applicationProjectionCollectionsV1> | undefined;
        const lowered = lowerApplicationRefactorV1(
          {
            roster: snapshot.roster,
            files,
            collection: (name) =>
              (collections ??= applicationProjectionCollectionsV1({ files })).find(
                (row) => row.name === name,
              )?.declaration,
          },
          refactor,
        );
        if (lowered.kind === "lowered") {
          entries.push(lowered.entry);
          continue;
        }
        const field =
          lowered.kind === "missing"
            ? `operations[${index}].target`
            : `operations[${index}].${lowered.field}`;
        if (lowered.kind === "missing") {
          return refusedApplication(
            [
              diagnostic(
                "KST_SOURCE_TARGET_NOT_FOUND",
                `${field}: ${lowered.target} is not a node of this basis: ${lowered.message}; application_read lists the nodes`,
                "reread-source-basis",
                {
                  component: "application_write",
                  reason: "missing-target",
                  target: lowered.target,
                  index,
                },
              ),
            ],
            [index],
          );
        }
        if (lowered.kind === "stale") return staleApplicationAddress(field, lowered, index);
        const { code, fault, repair } = applicationWriteRequestShapeErrorV1(
          lowered.message,
          field,
          lowered.kind === "request-shape" ? lowered.expected : undefined,
          index,
        ) as Error & GateDiagnostic;
        return refusedApplication(
          [{ code, fault, message: `${field}: ${lowered.message}`, repair: repair! }],
          [index],
        );
      }
      if (!isApplicationNfOperationV1(entry)) {
        entries.push(entry);
        continue;
      }
      // A value address resolves through the declaration facts of the basis NF.
      const resolved = resolveApplicationNfOperationV1(
        { roster: snapshot.roster, files: norm.files },
        entry,
      );
      if (resolved.kind === "resolved") {
        entries.push(resolved.operation);
        continue;
      }
      const field = `operations[${index}].${resolved.field}`;
      if (resolved.kind === "stale") return staleApplicationAddress(field, resolved, index);
      const { code, fault, repair } = applicationWriteRequestShapeErrorV1(
        resolved.message,
        field,
        undefined,
        index,
      ) as Error & GateDiagnostic;
      return refusedApplication(
        [{ code, fault, message: `${field}: ${resolved.message}`, repair: repair! }],
        [index],
      );
    }
    // An entry naming a collection by name that a later entry creates plans after that entry; its
    // origins keep each entry's request index, so the result and a refusal name entries as sent.
    const ordering = applicationEntryOrderV1(
      entries,
      () =>
        new Set(applicationProjectionCollectionsV1({ files: norm.files }).map((row) => row.name)),
    );
    if (ordering.kind === "refused")
      return refusedApplication([ordering.diagnostic], ordering.entries);
    const order = ordering.kind === "ordered" ? ordering.order : undefined;
    const ordered = order === undefined ? entries : order.map((index) => entries[index]!);
    const sent = order?.map((index): ApplicationBatchOriginV1 => ({ index }));
    // Each recipe expands before planning, so the batch retained and replayed is its entries, with their origins kept beside the outcomes:
    // a replay plans the same recipe, and its result names the same keys.
    let expandedEntries: readonly ApplicationOperationV1[] = ordered,
      origins: readonly ApplicationBatchOriginV1[] | undefined = sent,
      expansionRewrites: readonly ApplicationWriteRewriteRowV1[] = [];
    if (recipes || related) {
      const expanded = expandApplicationRecipesV1(
        ordered,
        recipes
          ? recipeFactsV1(projection!, norm, snapshotRoutingV1(snapshot), snapshot.entryModule)
          : recipeInstanceFactsV1(projection!),
      );
      if (expanded.kind === "refused") {
        if (sent === undefined) return refusedApplication(expanded.diagnostics, [expanded.index]);
        const named = applicationOriginRefusalV1(
          sent,
          expanded.diagnostics,
          [expanded.index],
          operations,
        );
        return { ...refusedApplication(named.diagnostics, named.entries), origins: sent };
      }
      expandedEntries = expanded.entries;
      expansionRewrites = expanded.rewrites;
      origins =
        order === undefined
          ? expanded.origins
          : expanded.origins.map((row) => ({ ...row, index: order[row.index]! }));
    }
    // NF node operations become the host's nf-edit entries: the element operations on one element one
    // element edit, each other its own. The grouped batch is retained, and its origins name each operation the request sent.
    const grouped = groupApplicationNfOperationsV1(expandedEntries, origins);
    if (grouped.kind === "refused")
      return {
        ...refusedApplication(grouped.diagnostics, grouped.indexes),
        ...(origins === undefined ? {} : { origins }),
      };
    const planned = grouped.entries;
    origins = grouped.origins;
    const facts =
      projection !== undefined && applicationBatchNeedsFactsV1(planned)
        ? applicationBatchFactsV1(projection)
        : undefined;
    const recipeWritten = (origins ?? []).flatMap((row, index) => ("key" in row ? [index] : []));
    return {
      kind: "lowered",
      batch: {
        entries: planned,
        ...(facts === undefined ? {} : { facts }),
        ...(recipeWritten.length === 0 ? {} : { recipeWritten }),
      },
      ...(projection === undefined ? {} : { projection }),
      ...(origins === undefined ? {} : { origins }),
      ...(refactor === undefined ? {} : { refactor }),
      ...(expansionRewrites.length === 0 ? {} : { rewrites: expansionRewrites }),
    };
  }
  /**
   * `prepare` derived from `tip`, the session's live candidate (none: from the accepted revision),
   * which only this path releases: when it ends prepared or refused with a kept `basis` (replaced),
   * throws, or is a save's (A13). Any other session `step` that prepares nothing leaves it to the
   * next step and the save, keyless: a candidate a successor derived from cannot commit.
   */
  async function prepareOnTip<T extends { readonly kind: string; readonly basis?: unknown }>(
    tip: Live | undefined,
    step: boolean,
    prepare: () => Promise<T>,
  ): Promise<T> {
    try {
      const prepared = await prepare();
      if (
        step &&
        prepared.kind !== "prepared" &&
        prepared.basis === undefined &&
        tip !== undefined &&
        live === tip
      ) {
        delete tip.key;
        tip = undefined;
      }
      return prepared;
    } finally {
      if (tip !== undefined && live === tip) await releaseLive();
    }
  }
  /**
   * An `application_write` lowered at `snapshot` and planned and prepared through the adapter's
   * `prepareBatch`: its one save's plan, which holds the adapter's live preparation until it is saved
   * or released, and what each entry did. It saves nothing and writes no authoring state.
   * `chain`: its call session's operations chain, which the plan continues and replaces. `basis`:
   * the plan of the session's live candidate, the preparation's derivation basis (`prepareOnTip`).
   * `step`: a session step's, which keeps a refused candidate the adapter can keep (`keepRefused`).
   */
  async function prepareLoweredApplicationWrite(
    lowered: ApplicationLoweringV1,
    operations: readonly ApplicationOperationV1[],
    snapshot: SourceTargetSnapshotV1,
    chain: ApplicationBatchChainV1 | undefined,
    basis: JsonValue | undefined,
    step = false,
  ): Promise<ApplicationPreparationV1> {
    if (lowered.kind === "refused") return lowered;
    const { batch, projection, origins, refactor } = lowered;
    if (input.adapter.prepareBatch === undefined)
      throw new TypeError("application_write needs a target that plans batches");
    // The batch counterpart of `project-service.source-target.prepare`: a prefix's or the save's.
    const prepared = await workTimedAsync("project-service.source-target.prepare-batch", () =>
      step
        ? input.adapter.prepareBatch!(batch, snapshot, chain, basis, true)
        : chain === undefined
          ? input.adapter.prepareBatch!(batch, snapshot)
          : basis === undefined
            ? input.adapter.prepareBatch!(batch, snapshot, chain)
            : input.adapter.prepareBatch!(batch, snapshot, chain, basis),
    );
    if (prepared.kind === "refused") {
      try {
        const diagnostics = applicationRefusedEntryNamedV1(prepared.diagnostics, prepared.entries);
        const origin =
          origins === undefined
            ? { diagnostics, entries: prepared.entries }
            : applicationOriginRefusalV1(origins, diagnostics, prepared.entries, operations);
        // An aggregate entry that belongs on another record page names that page's instance.
        const named = {
          ...origin,
          diagnostics: await aggregateEntryHolderV1(
            origin.diagnostics,
            origin.entries,
            operations,
            async () => {
              if (projection !== undefined) return projection;
              const at = await applicationProjectionAtV1(input.adapter, snapshot);
              return at.kind === "refused" ? undefined : at.projection;
            },
          ),
        };
        // The executor names a refactor's malformed field relative to its NF operation, whose fields are the entry's: name it in the request.
        const refusal = refusedApplication(
          refactor === undefined
            ? named.diagnostics
            : named.diagnostics.map((row) => {
                const params = row.repair?.params as Record<string, unknown> | undefined;
                return row.code !== "KST_SOURCE_REQUEST_INVALID" ||
                  params?.component !== "nf-operations" ||
                  typeof params.field !== "string"
                  ? row
                  : {
                      ...row,
                      repair: {
                        ...row.repair!,
                        params: {
                          ...params,
                          component: "application_write",
                          field: `operations[0].${params.field}`,
                          index: 0,
                        },
                      },
                    };
              }),
          named.entries,
          prepared.basis,
          prepared.typeErrors,
          prepared.modules,
        );
        return prepared.rewrites === undefined
          ? refusal
          : { ...refusal, rewrites: prepared.rewrites };
      } catch (error) {
        // A kept basis is the step's only once returned.
        if (prepared.basis !== undefined) await input.adapter.releasePrepared?.(prepared.basis);
        throw error;
      }
    }
    if (prepared.kind === "unchanged") {
      const outcomes =
        prepared.entries?.map(batchOutcome) ?? batch.entries.map(() => ({ changed: false }));
      const rewrites = (prepared.entries ?? []).flatMap((row) => row.rewrites ?? []);
      return {
        kind: "unchanged",
        application: applicationWriteResultV1(outcomes, projection, origins),
        ...(rewrites.length === 0 ? {} : { rewrites }),
      };
    }
    // The plan holds a live preparation from here: a throw before it is returned releases it.
    try {
      if (prepared.entries.length !== batch.entries.length)
        throw new TypeError("A prepared batch reports every submitted entry");
      // Settling the save builds the result's entries, so a retry or recovery reports them too.
      // A changed refactor's result names its node ids.
      const refactored =
        refactor === undefined || prepared.entries[0]?.changed !== true
          ? undefined
          : applicationRefactorOutcomeV1(refactor);
      // The planner's rewrite rows are the write's, not an entry's.
      const rewrites = prepared.entries.flatMap((row) => row.rewrites ?? []);
      return {
        kind: "prepared",
        plan: prepared.plan,
        outcomes: {
          application: prepared.entries.map((row, index) =>
            batchOutcome(
              index === 0 && refactored !== undefined ? { ...row, refactor: refactored } : row,
            ),
          ),
          ...(origins === undefined ? {} : { origins }),
          ...(prepared.skippedChecks === undefined
            ? {}
            : { skippedChecks: prepared.skippedChecks }),
          ...(rewrites.length === 0 ? {} : { rewrites }),
        },
        ...(prepared.modules === undefined ? {} : { modules: prepared.modules }),
      };
    } catch (error) {
      await input.adapter.releasePrepared?.(prepared.plan);
      throw error;
    }
  }
  /**
   * `prepareLoweredApplicationWrite` after the entries are lowered (`lowerApplicationWrite`).
   * A refusal that names the one reading of a value the write sent (`applicationWriteRewrittenV1`)
   * plans the write again in that reading, up to `APPLICATION_WRITE_REWRITES_LIMIT_V1` times; every
   * result then carries KST_APPLICATION_WRITE_REWRITTEN for each rewrite, `seeded` (readings the
   * caller took before planning) first, and a refusal no longer names a rewrite it could not take.
   */
  async function prepareApplicationWrite(
    sent: readonly ApplicationOperationV1[],
    snapshot: SourceTargetSnapshotV1,
    chain: ApplicationBatchChainV1 | undefined,
    basis: JsonValue | undefined,
    step = false,
    caller: readonly ApplicationWriteRewriteRowV1[] = [],
  ): Promise<ApplicationPreparationV1> {
    // A collection write with one reading is planned in it before anything else checks it
    // (`rewriteApplicationCollectionWritesV1`); its rows follow the caller's.
    const collections = rewriteApplicationCollectionWritesV1(
      sent,
      target.kind === "project"
        ? () => new Set(applicationProjectionCollectionsV1(snapshot.norm).map((row) => row.name))
        : undefined,
    );
    const operations = collections.operations;
    const seeded = [...caller, ...collections.rows];
    // One plan of `operations`: lowered, then prepared.
    const plan = async (operations: readonly ApplicationOperationV1[]) => {
      const lowered = await lowerApplicationWrite(operations, snapshot);
      const prepared = await prepareLoweredApplicationWrite(
        lowered,
        operations,
        snapshot,
        chain,
        basis,
        step,
      );
      return { lowered, prepared };
    };
    let current = operations;
    let { lowered, prepared } = await plan(current);
    let rewrites: readonly ApplicationWriteRewriteV1[] = [];
    // A refusal that kept a candidate as its basis holds a live preparation: it is not planned again.
    for (
      let taken = 0;
      prepared.kind === "refused" &&
      prepared.basis === undefined &&
      taken < APPLICATION_WRITE_REWRITES_LIMIT_V1;
      taken += 1
    ) {
      const rewritten = applicationWriteRewrittenV1(current, prepared.diagnostics);
      if (rewritten === undefined) break;
      const next = await plan(rewritten.operations);
      // A rewrite that leaves its refusal standing in its own entry, or makes an entry before its
      // own refuse, fixed nothing: the write refuses as before it. A refusal naming no entry is
      // taken to be in this one.
      const again = next.prepared;
      if (again.kind === "refused") {
        const refused = again.indexes.map((row) => (typeof row === "number" ? row : row.index));
        if (
          (again.diagnostics.some((row) => applicationWriteRefusalSiteV1(row) === rewritten.site) &&
            (refused.length === 0 || refused.includes(rewritten.entry))) ||
          refused.some((index) => index < rewritten.entry)
        ) {
          if (again.basis !== undefined) await input.adapter.releasePrepared?.(again.basis);
          break;
        }
      }
      const last = rewrites.at(-1);
      const chained = last === undefined ? undefined : chainedRewriteV1(last, rewritten.rewrite);
      rewrites =
        chained === undefined
          ? [...rewrites, rewritten.rewrite]
          : [...rewrites.slice(0, -1), chained];
      current = rewritten.operations;
      ({ lowered, prepared } = next);
    }
    // The planner's own rows (an enum value left out unnamed, a field already declared) come last.
    const planned =
      prepared.kind === "prepared" ? (prepared.outcomes.rewrites ?? []) : (prepared.rewrites ?? []);
    const rows = [
      ...seeded,
      ...rewrites.map(applicationWriteRewriteRowV1),
      ...(lowered.kind === "lowered" ? (lowered.rewrites ?? []) : []),
      ...planned,
    ];
    // A prepared write's entry order is read from its stored origins when its result is built.
    const origins = prepared.kind === "prepared" ? undefined : lowered.origins;
    if (rows.length === 0 && applicationEntryOrderRowsV1(origins).length === 0) return prepared;
    const all = rewriteNotes(origins, rows, prepared.kind === "refused" ? "refused" : "settled");
    if (prepared.kind === "refused")
      return { ...prepared, diagnostics: [...prepared.diagnostics.map(withoutRewriteV1), ...all] };
    if (prepared.kind === "unchanged") return { ...prepared, notes: all };
    return {
      ...prepared,
      outcomes: {
        ...prepared.outcomes,
        ...(rows.length === 0 ? {} : { rewrites: rows }),
      },
    };
  }
  /** An `application_write` in a draft-only turn, which saves nothing. */
  const applicationDraftOnlyRefusal = (): GateDiagnostic =>
    diagnostic(
      "KST_DRAFT_TURN_WRITE_REFUSED",
      "application_write names accepted source and requires a save; settle the draft-only turn first",
      "edit-draft-with-source-tools",
      { tool: "application_write" },
    );
  /** A preview candidate's basis is stale. */
  const staleCandidate = (): GateDiagnostic =>
    diagnostic(
      "KST_SOURCE_TARGET_STALE",
      "The candidate basis is stale; reread before previewing",
      "reread-source-basis",
      { reason: "expected-hash" },
    );
  /**
   * A refusal when the candidate reads a draft whose stored generation moved since its call
   * session pinned another (KST_SOURCE_TARGET_STALE `draft-moved`), else undefined; the first candidate pins.
   */
  function sessionDraftMoved(
    session: SourceTargetCallSessionV1 | undefined,
    basis: SourceTargetBasisV1,
    draft: TargetDraft,
  ): SourceTargetResultV1 | undefined {
    if (session === undefined || session.pin(basis, draft.generation)) return undefined;
    return result("refused", basis, draft, [
      diagnostic("KST_SOURCE_TARGET_STALE", DRAFT_MOVED_MESSAGE, "reread-source-basis", {
        reason: "draft-moved",
      }),
    ]);
  }
  /** A session whose save ran (its invocation is recorded) prepares nothing more. */
  const sessionSaved = (
    session: SourceTargetCallSessionV1 | undefined,
    row: SourceTargetAuthoringStateV1,
  ): boolean => session !== undefined && Object.hasOwn(row.invocations, session.invocationId);
  async function prepareCandidate(
    request: SourceTargetPreviewCandidateRequestV1,
    step?: StepContext,
  ) {
    const session = step?.session;
    const row = await state();
    if (sessionSaved(session, row)) return { kind: "cancelled" as const };
    const snapshot = await adapterSnapshot();
    const draft = row.drafts[attachment(request.attachmentKey)] ?? clean(snapshot);
    if (draftMoved(draft, ownExpectedDraft(request.expectedDraft)))
      return {
        kind: "result" as const,
        result: result("refused", snapshot.basis, draft, [
          diagnostic("KST_SOURCE_TARGET_STALE", DRAFT_MOVED_MESSAGE, "reread-source-basis", {
            reason: "draft-moved",
          }),
        ]),
      };
    const basis =
      request.basis !== undefined
        ? ownSourceTargetBasisV1(request.basis, target)
        : (await sourceUnchanged(draft, snapshot))
          ? snapshot.basis
          : draft.basis;
    if (
      !sameBasis(basis, snapshot.basis) ||
      draft.invalidated ||
      (draft.dirty && !sameBasis(draft.basis, basis))
    ) {
      return {
        kind: "result" as const,
        result: result("refused", snapshot.basis, draft, [staleCandidate()]),
      };
    }
    const moved = sessionDraftMoved(session, basis, draft);
    if (moved !== undefined) return { kind: "result" as const, result: moved };
    const renames = request.renames ?? [];
    // A target without collections takes no renames: refused, as its save refuses them, before a
    // live candidate is handed on or released. What the call painted stays until the save refuses.
    if (renames.length > 0 && input.adapter.declareRenames === undefined)
      return {
        kind: "result" as const,
        result: result("refused", basis, draft, [
          caughtDiagnostic(
            shapeRenameRefusal("malformed", "renames apply only to project collections"),
          ),
        ]),
      };
    // The step's input is its session's live candidate: handed on, nothing prepares. Renames are
    // no input: a step declaring others declares them on the live plan and its preview.
    if (step?.key !== undefined) {
      const reused = liveFor(
        session,
        () => step.key,
        basis,
        draft.generation,
        snapshot.preparationContext,
      );
      const preview = reused?.preview;
      if (reused !== undefined && preview !== undefined && "candidate" in preview) {
        const declared = shapeRenamesKey(renames);
        if (declared === reused.declared) return { kind: "live" as const, preview };
        const plan = input.adapter.declareRenames!(reused.plan, renames);
        const redeclared = sourcePreview(
          request.attachmentKey,
          preview.candidate,
          preview.draft,
          plan,
        );
        // In place: the kept plan's preempt callback compares this entry.
        Object.assign(reused, { plan, declared, preview: redeclared, painted: false });
        return { kind: "live" as const, preview: redeclared };
      }
    }
    // The session's live candidate is this step's derivation basis, kept until it prepares
    // (`prepareOnTip`); a program target ignores the basis, so a program step releases it first.
    const tip =
      target.kind === "project"
        ? tipOf(session, basis, draft.generation, snapshot.preparationContext)
        : undefined;
    if (tip === undefined) await releaseLive();
    closeChains(session);
    const files = draft.dirty ? draft.files : snapshot.files;
    const projected =
      request.project === undefined
        ? request.request
        : await request.project({
            basis,
            files,
            draft: facts(draft),
            execution: snapshot.previewExecution ?? snapshot.execution,
          });
    if (projected === undefined)
      return { kind: "result" as const, result: result("unchanged", basis, draft) };
    const candidate = await prepareSourceTargetCandidateV1({
      snapshot,
      files,
      dirty: draft.dirty,
      adapter: request.adapter,
      request: projected,
      targetAdapter: input.adapter,
    });
    if (candidate.kind === "candidate")
      return {
        kind: "candidate" as const,
        candidate: candidate.candidate,
        draft: facts(draft),
        accepted: snapshot.files,
        context: snapshot.preparationContext,
        tip,
      };
    return {
      kind: "result" as const,
      result:
        candidate.kind === "refused"
          ? result(
              "refused",
              basis,
              draft,
              draftDeletionDiagnosticsV1(candidate.diagnostics, files, snapshot.files),
            )
          : result("unchanged", basis, draft),
    };
  }
  /** A live preparation's shape read; a target without collections changes no shape. */
  const previewShape =
    (plan: JsonValue): SourceTargetPreviewShapeReadV1 =>
    (given = {}, memo) =>
      input.adapter.previewShape?.(plan, given, memo) ?? Promise.resolve(UNCHANGED_PREVIEW_SHAPE);
  /** A prepared source candidate's preview of `plan`, current while its basis and draft are. */
  function sourcePreview(
    attachmentKey: string,
    candidate: SourceTargetCandidateV1,
    draft: SourceTargetDraftV1,
    plan: JsonValue,
  ): Extract<SourceTargetPreparedPreviewV1, { kind: "prepared" }> {
    return {
      kind: "prepared",
      candidate,
      draft,
      plan,
      confirmation: previewConfirmation(input.adapter, plan),
      shape: previewShape(plan),
      async isCurrent() {
        const row = await state();
        const snapshot = await adapterSnapshot();
        const current = row.drafts[attachment(attachmentKey)] ?? clean(snapshot);
        return (
          sameBasis(snapshot.basis, candidate.basis) &&
          sameBasis(current.basis, candidate.basis) &&
          current.generation === draft.generation &&
          current.dirty === draft.dirty &&
          !current.invalidated
        );
      },
    };
  }
  /**
   * A source candidate prepared on its session's live candidate and held through `consume`, then
   * released, or kept live for its session's step (`step`; a project's projection keyless). A step
   * of its session's live input hands that on instead.
   */
  async function withPreparedCandidate<T>(
    request: SourceTargetPreviewCandidateRequestV1,
    consume: (
      preview: SourceTargetPreparedPreviewV1 | SourceTargetCancelledPreviewV1,
    ) => Promise<T>,
    step?: StepContext,
  ): Promise<T> {
    const candidate = await prepareCandidate(request, step);
    if (candidate.kind === "live") return consume(candidate.preview);
    if (candidate.kind === "result" || candidate.kind === "cancelled") return consume(candidate);
    // A target without collections refused renames before it prepared (`prepareCandidate`).
    const renames = request.renames ?? [];
    const tip = candidate.tip;
    const prepared = await prepareOnTip(tip, step !== undefined, () =>
      adapterPrepare(candidate.candidate, tip?.plan, step !== undefined),
    );
    if (prepared.kind === "refused" && prepared.typeErrors !== undefined && step !== undefined) {
      // Only type errors refused it: its view gets it as a prepared candidate, which replaces the
      // tip keyless (no save adopts it), with no preview a later step hands on.
      const basis = prepared.basis!;
      let kept = false;
      try {
        const plan = renames.length === 0 ? basis : input.adapter.declareRenames!(basis, renames);
        const consumed = await consume({
          ...sourcePreview(request.attachmentKey, candidate.candidate, candidate.draft, plan),
          typeErrors: prepared.typeErrors,
        });
        kept = keepLive({
          session: step.session,
          basis: candidate.candidate.basis,
          generation: candidate.draft.generation,
          context: candidate.context,
          plan,
          declared: "",
          painted: false,
        });
        return consumed;
      } finally {
        if (!kept) await input.adapter.releasePrepared?.(basis);
      }
    }
    if (prepared.kind === "refused") {
      // A refused candidate the adapter kept replaces the tip, keyless: no save adopts it.
      if (
        prepared.basis !== undefined &&
        (step === undefined ||
          !keepLive({
            session: step.session,
            basis: candidate.candidate.basis,
            generation: candidate.draft.generation,
            context: candidate.context,
            plan: prepared.basis,
            declared: "",
            painted: false,
          }))
      )
        await input.adapter.releasePrepared?.(prepared.basis);
      return consume({
        kind: "result",
        result: {
          revision: 1,
          target,
          basis: candidate.candidate.basis,
          status: "refused",
          draft: candidate.draft,
          diagnostics: withPositionExcerptsV1(
            draftDeletionDiagnosticsV1(
              prepared.diagnostics,
              candidate.candidate.files,
              candidate.accepted,
            ),
            candidate.candidate.files,
          ),
        },
      });
    }
    let kept = false;
    try {
      // The declared plan, as the save's `declare` makes it; the live candidate moves to it. A
      // list it refuses releases the preparation.
      const plan =
        renames.length === 0
          ? prepared.plan
          : input.adapter.declareRenames!(prepared.plan, renames);
      const preview = sourcePreview(
        request.attachmentKey,
        candidate.candidate,
        candidate.draft,
        plan,
      );
      const consumed = await consume(preview);
      // Kept whether or not delivery painted it: the plan is the save's, or a later step's basis
      // (a projection only on a project target, whose steps derive from it).
      if (step !== undefined && (step.key !== undefined || target.kind === "project"))
        kept = keepLive({
          session: step.session,
          ...(step.key === undefined ? {} : { key: step.key }),
          basis: candidate.candidate.basis,
          generation: candidate.draft.generation,
          context: candidate.context,
          plan,
          declared: shapeRenamesKey(renames),
          preview,
          painted: false,
        });
      return consumed;
    } finally {
      // A declared plan is the same preparation (its `preparationId`).
      if (!kept) await input.adapter.releasePrepared?.(prepared.plan);
    }
  }
  /**
   * A prefix of an `application_write` call, checked as the write checks its basis and draft, then
   * lowered and prepared as the write prepares it (`prepareApplicationWrite`). It saves no source,
   * records no invocation and notes no module change; the preparation may add catalog records the
   * history lacks. Only
   * a request the write runs as a batch on a project prepares: a program target, a draft-only turn
   * and a request the write would route are refused, and nothing joins a draft. The preparation is
   * released after `consume` settles, or kept live for its session's step, as a source candidate.
   */
  async function withPreparedApplicationWrite<T>(
    request: SourceTargetApplicationPreviewRequestV1,
    consume: (
      preview: SourceTargetPreparedApplicationPreviewV1 | SourceTargetCancelledPreviewV1,
    ) => Promise<T>,
    step: StepContext,
  ): Promise<T> {
    const session = step.session;
    const row = await state();
    if (sessionSaved(session, row)) return consume({ kind: "cancelled" });
    const snapshot = await adapterSnapshot();
    const key = attachment(request.attachmentKey);
    const draft = row.drafts[key] ?? clean(snapshot);
    const refused = (basis: SourceTargetBasisV1, diagnostics: readonly GateDiagnostic[]) =>
      consume({ kind: "result", result: result("refused", basis, draft, diagnostics) });
    const basis =
      request.basis !== undefined
        ? ownSourceTargetBasisV1(request.basis, target)
        : (await sourceUnchanged(draft, snapshot))
          ? snapshot.basis
          : draft.basis;
    if (
      !sameBasis(basis, snapshot.basis) ||
      draft.invalidated ||
      (draft.dirty && !sameBasis(draft.basis, basis))
    )
      return refused(snapshot.basis, [staleCandidate()]);
    const moved = sessionDraftMoved(session, basis, draft);
    if (moved !== undefined) return consume({ kind: "result", result: moved });
    if (target.kind !== "project")
      return refused(basis, [
        diagnostic(
          "KST_SOURCE_REQUEST_INVALID",
          "An application_write prefix prepares only on a project: a program's writes run one routed entry each",
          "fix-source-request",
          { component: "application_write", reason: "unsupported-operation", field: "target" },
        ),
      ]);
    if (request.draftOnly === true) return refused(basis, [applicationDraftOnlyRefusal()]);
    if (draft.dirty)
      return refused(basis, [
        diagnostic(
          "KST_WORKING_DRAFT_PENDING",
          "Settle the working draft before writing the application",
          "settle-working-draft",
          { tool: "application_write", pendingCount: draft.files.length },
        ),
      ]);
    let owned: ApplicationWriteRequestV1;
    try {
      owned = ownApplicationWriteRequestV1(request.applicationWrite, {
        host: true,
        routable: true,
      });
    } catch (error) {
      return refused(basis, [caughtDiagnostic(error)]);
    }
    const route = applicationWriteRouteV1(owned, {
      target: target.kind,
      dirty: false,
      draftOnly: false,
    });
    if (owned.operations.length === 1 && owned.operations[0]?.kind === "app.update")
      return refused(basis, [
        diagnostic(
          "KST_SOURCE_REQUEST_INVALID",
          "app.update runs as one source edit, not as a batch; it has no prefix to prepare",
          "fix-source-request",
          { component: "application_write", reason: "unsupported-operation", index: 0 },
        ),
      ]);
    if (route !== undefined)
      return refused(basis, [
        diagnostic(
          "KST_SOURCE_REQUEST_INVALID",
          `${route.routed} runs as its catalog operation, not as a batch; it has no prefix to prepare`,
          "fix-source-request",
          { component: "application_write", reason: "unsupported-operation", index: 0 },
        ),
      ]);
    const { operations } = owned;
    // The step's input is its session's live prefix: handed on, nothing prepares.
    if (step.key !== undefined) {
      const reused = liveFor(
        session,
        () => step.key,
        basis,
        draft.generation,
        snapshot.preparationContext,
      )?.preview;
      if (reused !== undefined && !("candidate" in reused)) return consume(reused);
    }
    // The session's live prefix is this step's derivation basis.
    const tip = tipOf(session, basis, draft.generation, snapshot.preparationContext);
    if (tip === undefined) await releaseLive();
    closeChains(session);
    const prepared = await prepareOnTip(tip, true, () =>
      // A prefix is the application_write tool's own, streamed.
      prepareApplicationWrite(operations, snapshot, session.chain, tip?.plan, true),
    );
    const isCurrent = async () => {
      const current = await state();
      const now = await adapterSnapshot();
      const held = current.drafts[key] ?? clean(now);
      return (
        sameBasis(now.basis, basis) &&
        sameBasis(held.basis, basis) &&
        held.generation === draft.generation &&
        !held.dirty &&
        !held.invalidated
      );
    };
    if (prepared.kind === "refused" && prepared.typeErrors !== undefined) {
      // Only type errors refused it: delivered as a prepared prefix, kept keyless as the tip.
      const plan = prepared.basis!;
      let kept = false;
      try {
        const consumed = await consume({
          kind: "prepared",
          basis,
          draft: facts(draft),
          plan,
          confirmation: previewConfirmation(input.adapter, plan),
          shape: previewShape(plan),
          isCurrent,
          typeErrors: prepared.typeErrors,
          ...(prepared.modules === undefined ? {} : { modules: prepared.modules }),
        });
        kept = keepLive({
          session: step.session,
          basis,
          generation: draft.generation,
          context: snapshot.preparationContext,
          plan,
          declared: "",
          painted: false,
        });
        return consumed;
      } finally {
        if (!kept) await input.adapter.releasePrepared?.(plan);
      }
    }
    if (prepared.kind === "refused") {
      // A refused candidate the adapter kept replaces the tip, keyless: no save adopts it.
      if (
        prepared.basis !== undefined &&
        !keepLive({
          session: step.session,
          basis,
          generation: draft.generation,
          context: snapshot.preparationContext,
          plan: prepared.basis,
          declared: "",
          painted: false,
        })
      )
        await input.adapter.releasePrepared?.(prepared.basis);
      return consume({
        kind: "result",
        result: applicationRefusalResult(basis, draft, operations, prepared),
      });
    }
    if (prepared.kind === "unchanged")
      return consume({
        kind: "result",
        result: freezeJson({
          ...result("unchanged", basis, draft, [], basis),
          application: prepared.application,
        }),
      });
    let kept = false;
    try {
      const preview: Extract<SourceTargetPreparedApplicationPreviewV1, { kind: "prepared" }> = {
        kind: "prepared",
        basis,
        draft: facts(draft),
        plan: prepared.plan,
        confirmation: previewConfirmation(input.adapter, prepared.plan),
        shape: previewShape(prepared.plan),
        isCurrent,
        ...(prepared.modules === undefined ? {} : { modules: prepared.modules }),
      };
      const consumed = await consume(preview);
      // Kept whether or not delivery painted it: the plan is the save's either way.
      if (step.key !== undefined)
        kept = keepLive({
          session: step.session,
          key: step.key,
          basis,
          generation: draft.generation,
          context: snapshot.preparationContext,
          plan: prepared.plan,
          declared: "",
          preview,
          application: prepared,
          painted: false,
        });
      return consumed;
    } finally {
      if (!kept) await input.adapter.releasePrepared?.(prepared.plan);
    }
  }
  /**
   * With `dryRun`, an `application-write` runs every refusal and plans as the write does, but reads no
   * invocation, writes no state, and stops where the batch would save.
   * A routed request stops earlier: nothing assesses a write that may join a draft. A save reads
   * its call session's answers, adopts its live candidate by `inputKey` and lets its view paint.
   */
  function mutate(
    request: SourceTargetAuthoringRequestV1,
    dryRun: false,
    session: SourceTargetCallSessionV1 | undefined,
    inputKey: () => SourceTargetCallInputKeyV1 | undefined,
  ): Promise<SourceTargetResultV1>;
  function mutate(
    request: SourceTargetAuthoringRequestV1,
    dryRun: true,
  ): Promise<SourceTargetResultV1 | SourceTargetApplicationDryRunV1>;
  async function mutate(
    request: SourceTargetAuthoringRequestV1,
    dryRun: boolean,
    session?: SourceTargetCallSessionV1,
    inputKey: () => SourceTargetCallInputKeyV1 | undefined = () => undefined,
  ): Promise<SourceTargetResultV1 | SourceTargetApplicationDryRunV1> {
    if (!isToolInvocationIdV1(request.invocationId))
      throw new TypeError("target mutation requires a host invocation identity");
    // Only the call's own save can adopt its session's live candidate; any other turn releases it
    // before it prepares anything. The save checks the rest where it would prepare (`adoptLive`).
    if (dryRun || live?.session !== session) await releaseLive();
    closeChains(dryRun ? undefined : session);
    const key = attachment(request.attachmentKey);
    let owned = request.adapter?.ownRequest(request.request);
    const draftOnly =
      request.draftOnly === true &&
      request.operation !== "accept-draft" &&
      request.operation !== "discard-draft";
    let row = await state();
    let invocation: TargetInvocation | undefined;
    const retainedBasis = row.drafts[key]?.basis;
    const initialSnapshot =
      request.basis === undefined && retainedBasis === undefined
        ? await adapterSnapshot()
        : undefined;
    let basis =
      request.basis === undefined
        ? (retainedBasis ?? initialSnapshot!.basis)
        : ownSourceTargetBasisV1(request.basis, target);
    const asset =
      request.operation === "asset-save" ? ownAssetSave(request.asset, target) : undefined;
    // Owned before it is fingerprinted: the fingerprint is of the closed edit, and a malformed one is a refusal, not a throw.
    const nfEdit =
      request.operation === "nf-edit" ? ownSourceTargetNfEditV1(request.nfEdit) : undefined;
    // Host callers own the request first; a malformed one here is a defect, refused as the tool refuses it. A host
    // caller's update may carry part fills; the tool surface owned the product agent's request without them.
    const drafting = request.operation === "application-draft";
    let applicationWrite =
      request.operation === "application-write" || drafting
        ? ownApplicationWriteRequestV1(request.applicationWrite, {
            host: true,
            ...(request.routable === true ? { routable: true as const } : {}),
          })
        : undefined;
    const seeded =
      applicationWrite === undefined || request.rewrites === undefined
        ? []
        : ownApplicationWriteRewriteRowsV1(request.rewrites);
    const expectedDraft = ownExpectedDraft(request.expectedDraft);
    if (request.binding !== undefined && !/^b3:[0-9a-f]{32}$/u.test(request.binding))
      throw new TypeError("target mutation binding is invalid");
    const bound = request.binding === undefined ? {} : { binding: request.binding };
    const fingerprint = hashCanonicalId(
      "b3:",
      UTF8.encode(
        canonicalJson({
          target,
          attachment: key,
          ...bound,
          basis: request.basis === undefined ? "fixed" : basis,
          adapter: request.adapter?.id ?? request.operation ?? "missing",
          profile: request.operation === "set-program-profile" ? request.programProfile : null,
          ...(request.operation === "set-program-attachment"
            ? { attachment: request.programAttachment ?? null }
            : {}),
          ...(request.operation === "fill-template"
            ? { template: request.templateFill ?? null }
            : {}),
          ...(request.operation === "catalog-instance-create-set"
            ? { templates: request.templateFills ?? null, draftOnly }
            : draftOnly
              ? { draftOnly }
              : {}),
          ...(request.operation === "catalog-instance-detach" ||
          request.operation === "catalog-instance-update"
            ? {
                instanceId: request.instanceId ?? null,
                catalogChanges: request.catalogChanges ?? null,
              }
            : {}),
          ...(request.operation === "catalog-assembly-detach" ||
          request.operation === "catalog-assembly-update"
            ? {
                assemblyId: request.assemblyId ?? null,
                assemblyPart: request.assemblyPart ?? null,
                catalogChanges: request.catalogChanges ?? null,
              }
            : {}),
          ...(request.operation === "catalog-instance-remove" ||
          request.operation === "catalog-assembly-remove"
            ? {
                instanceId: request.instanceId ?? null,
                assemblyId: request.assemblyId ?? null,
                collections: request.collections ?? null,
              }
            : {}),
          ...(nfEdit === undefined ? {} : { nfEdit: nfEdit.ok ? nfEdit.edit : null }),
          ...(asset === undefined
            ? {}
            : { asset: { path: asset.path, bytes: hashCanonicalId("b3:", asset.bytes) } }),
          ...(applicationWrite === undefined ? {} : { applicationWrite }),
          ...(request.routable === true ? { routable: true } : {}),
          ...(seeded.length === 0 ? {} : { rewrites: seeded }),
          ...(request.metadata === undefined ? {} : { metadata: request.metadata }),
          ...(request.renames === undefined ? {} : { renames: request.renames }),
          ...(request.renameAnswers === undefined ? {} : { renameAnswers: request.renameAnswers }),
          ...(expectedDraft === undefined ? {} : { expectedDraft }),
          confirmation: request.confirmation ?? null,
          request:
            owned === undefined
              ? null
              : Buffer.from(request.adapter!.encodeRequest(owned)).toString("base64"),
        }),
      ),
    );
    if (!dryRun) {
      const answered = await known(
        row,
        request.invocationId,
        (record) => {
          if (record.fingerprint !== fingerprint)
            throw new TypeError("invocation retry changed its exact target request");
        },
        key,
      );
      if (answered !== undefined) return answered;
    }
    const snapshot = initialSnapshot ?? (await adapterSnapshot());
    let draft = row.drafts[key] ?? clean(snapshot);
    /** The stored draft's generation, as a preview candidate of this call read it. */
    const storedGeneration = draft.generation;
    let replacements: SourceTargetResultV1["replacements"];
    /** What lowering rewrote in the written files: each result notes it. */
    let rewrites: readonly RouterLinkRewriteV1[] | undefined;
    /** Set once this request is rewritten to its catalog operation; every record and result from there on carries it. */
    let routed: Pick<TargetInvocation, "routed" | "related" | "app"> = {};
    /** `admitted`: an admission refusal of the stored draft (`adapterPrepare` refused or threw). */
    async function terminal(
      value: SourceTargetResultV1,
      admitted = false,
    ): Promise<SourceTargetResultV1> {
      const rewritten = routerLinkRewriteNoticesV1(rewrites, value.status);
      const computed = await withHeads(
        freezeJson({
          ...value,
          ...(rewritten.length === 0 ? {} : { diagnostics: [...value.diagnostics, ...rewritten] }),
          ...replacementOutcomes(replacements),
          ...routed,
        }),
      );
      if (dryRun) return computed;
      const held = row.drafts[key];
      const noted =
        held === undefined
          ? { draft: held, result: computed }
          : noteRefusal(held, computed, admitted);
      const final = noted.result;
      await backing.replace(
        ownState({
          ...row,
          drafts: noted.draft === held ? row.drafts : { ...row.drafts, [key]: noted.draft },
          invocations: {
            ...row.invocations,
            [request.invocationId]: {
              fingerprint,
              ...bound,
              attachment: key,
              basis,
              result: final,
              ...routed,
            },
          },
        }),
      );
      return final;
    }
    // Against the stored draft, before it takes a head that changed no source (which advances its generation).
    if (draftMoved(draft, expectedDraft)) {
      if (draft.dirty && !sameBasis(draft.basis, snapshot.basis)) draft = invalidatedDraft(draft);
      row = ownState({ ...row, drafts: { ...row.drafts, [key]: draft } });
      return terminal(
        result("refused", snapshot.basis, draft, [
          diagnostic("KST_SOURCE_TARGET_STALE", DRAFT_MOVED_MESSAGE, "reread-source-basis", {
            reason: "draft-moved",
          }),
        ]),
      );
    }
    if (asset !== undefined) {
      const refusal = assetSaveRefusal(draft, draftOnly);
      if (refusal !== undefined) {
        // A conversation's first call may be this refusal: its record binds the draft it read.
        row = ownState({ ...row, drafts: { ...row.drafts, [key]: draft } });
        return terminal(result("refused", basis, draft, [refusal]));
      }
    }
    // An asset save changes no source: its clean draft takes the head whatever source moved it.
    if (
      request.basis === undefined &&
      (asset !== undefined
        ? !draft.dirty && !sameBasis(draft.basis, snapshot.basis)
        : await sourceUnchanged(draft, snapshot))
    ) {
      draft = clean(snapshot, draft.generation + (dryRun ? 0 : 1));
      basis = snapshot.basis;
    }
    if (draft.dirty && !sameBasis(draft.basis, snapshot.basis)) draft = invalidatedDraft(draft);
    row = ownState({ ...row, drafts: { ...row.drafts, [key]: draft } });
    if (request.operation === "discard-draft") {
      draft = clean(snapshot, draft.generation + 1);
      row = ownState({ ...row, drafts: { ...row.drafts, [key]: draft } });
      return terminal(result("discarded", snapshot.basis, draft));
    }
    if (
      !sameBasis(basis, snapshot.basis) ||
      (draft.dirty && (draft.invalidated || !sameBasis(draft.basis, basis)))
    ) {
      return terminal(
        result("refused", snapshot.basis, draft, [
          target.kind === "project"
            ? diagnostic(
                "KST_SOURCE_TARGET_STALE",
                "The project basis moved; reread before editing",
                "reread-source-basis",
                { reason: "expected-hash" },
              )
            : diagnostic(
                "KST_PROGRAM_HEAD_CONFLICT",
                "The target head moved; reread and repair without overwriting the successor",
                "refresh-program-head",
                {
                  reason:
                    basis.kind === "program" && basis.intent === "create" ? "exists" : "stale-head",
                  programId: target.programId,
                  currentHead: snapshot.basis.kind === "program" ? snapshot.basis.head : null,
                },
              ),
        ]),
      );
    }
    // A clean draft is read only at its basis: one stored at an older head (another conversation
    // saved since) moves to this snapshot before any path reads its files.
    if (!draft.dirty && !sameBasis(draft.basis, snapshot.basis)) {
      draft = clean(snapshot, draft.generation);
      row = ownState({ ...row, drafts: { ...row.drafts, [key]: draft } });
    }
    // Declared renames belong to the save this request prepares: a target without
    // collections and a draft-only turn, which saves nothing, refuse them rather than drop them.
    let declaredRenames: readonly ShapeRename[] | undefined;
    if (request.renames !== undefined) {
      try {
        if (input.adapter.declareRenames === undefined)
          throw shapeRenameRefusal("malformed", "renames apply only to project collections");
        if (draftOnly)
          throw shapeRenameRefusal(
            "malformed",
            "a draft-only turn saves nothing; declare renames on accept_draft",
          );
        declaredRenames = ownShapeRenames(request.renames);
      } catch (error) {
        return terminal(result("refused", basis, draft, [caughtDiagnostic(error)]));
      }
    }
    // Answers to rename questions are the agent's to give (they are about meaning, not rows).
    const renameAnswers = request.renameAnswers;
    if (renameAnswers !== undefined && input.adapter.declareRenames === undefined) {
      return terminal(
        result("refused", basis, draft, [
          caughtDiagnostic(
            shapeRenameRefusal("malformed", "rename answers apply only to project collections"),
          ),
        ]),
      );
    }
    const declare = (plan: JsonValue): JsonValue =>
      (declaredRenames === undefined || declaredRenames.length === 0) && renameAnswers === undefined
        ? plan
        : input.adapter.declareRenames!(plan, declaredRenames ?? [], renameAnswers);
    // A profile or attachment change is no source: it cannot wait in the draft for accept_draft,
    // so a draft-only turn refuses it.
    const lifecycle =
      request.operation === "set-program-profile" || request.operation === "set-program-attachment";
    const lifecycleTool =
      request.operation === "set-program-attachment"
        ? "set_program_attachment"
        : "set_program_profile";
    if (draftOnly && lifecycle) {
      const tool = lifecycleTool;
      return terminal(
        result("refused", basis, draft, [
          diagnostic(
            "KST_DRAFT_TURN_WRITE_REFUSED",
            `This turn is draft-only (a classifier handoff): edits go to the working draft and only accept_draft saves, so ${tool} cannot run; edit with Patch, Source Edit or one application_write create`,
            "edit-draft-with-source-tools",
            { tool },
          ),
        ]),
      );
    }
    if (lifecycle) {
      if (
        request.operation === "set-program-profile" &&
        (target.kind !== "program" ||
          input.adapter.prepareProfile === undefined ||
          (request.programProfile !== null &&
            request.programProfile !== "strict" &&
            request.programProfile !== "relaxed"))
      )
        throw new TypeError(
          "Program profile lifecycle needs a program target and supported profile",
        );
      if (
        request.operation === "set-program-attachment" &&
        (target.kind !== "program" ||
          input.adapter.prepareAttachment === undefined ||
          request.programAttachment === undefined)
      )
        throw new TypeError(
          "Program attachment lifecycle needs a program target and a declaration",
        );
      if (draft.dirty)
        return terminal(
          result("refused", basis, draft, [
            diagnostic(
              "KST_WORKING_DRAFT_PENDING",
              `Settle the working draft before ${request.operation === "set-program-profile" ? "changing its program profile" : "declaring its attachment"}`,
              "settle-working-draft",
              { tool: lifecycleTool, pendingCount: draft.files.length },
            ),
          ]),
        );
      if (basis.kind === "program" && basis.intent === "create") {
        return terminal(
          result("refused", basis, draft, [
            diagnostic(
              "KST_PROGRAM_HEAD_CONFLICT",
              "This lifecycle change needs a saved program; save its source first",
              "refresh-program-head",
              {
                reason: "missing",
                programId: target.kind === "program" ? target.programId : null,
                currentHead: null,
              },
            ),
          ]),
        );
      }
      const prepared =
        request.operation === "set-program-profile"
          ? await input.adapter.prepareProfile!(request.programProfile ?? null, basis)
          : await input.adapter.prepareAttachment!(request.programAttachment ?? null, basis);
      if (prepared.kind === "refused")
        return terminal(result("refused", basis, draft, prepared.diagnostics));
      if (prepared.kind === "unchanged")
        return terminal(result("unchanged", basis, draft, [], prepared.basis));
      invocation = { fingerprint, ...bound, attachment: key, basis, plan: prepared.plan };
      return save(row, request.invocationId, invocation);
    }
    async function saveCatalogPlan(
      preparedPlan: JsonValue,
      outcomes: CatalogOutcomes &
        Pick<TargetInvocation, "application" | "origins" | "rewrites"> = {},
    ): Promise<SourceTargetResultV1 | SourceTargetApplicationDryRunV1> {
      let savePlan = declare(preparedPlan);
      const notes = writeNotes(outcomes);
      // Approval is not bypassed: the plan carries the assessment the same source written by hand would.
      const current = input.adapter.confirmationForPlan?.(savePlan) ?? null;
      // What this save would report. A dry run never reaches `confirmationPlan`, so the confirmation it carried still relays.
      const previewed = (
        diagnostics: readonly GateDiagnostic[],
        confirmation: SourceTargetApplicationDryRunV1["confirmation"],
      ): SourceTargetApplicationDryRunV1 =>
        freezeJson({
          revision: 1,
          target,
          basis,
          draft: facts(draft),
          diagnostics: [...diagnostics, ...notes],
          outcome: "previewed",
          application: applicationWriteResultV1(outcomes.application!, undefined, outcomes.origins),
          confirmation,
          ...(outcomes.modules === undefined ? {} : { modules: outcomes.modules }),
          ...(outcomes.skippedChecks === undefined
            ? {}
            : { skippedChecks: outcomes.skippedChecks }),
        });
      if (current === null && request.confirmation !== undefined) {
        await input.adapter.releasePrepared?.(savePlan);
        return terminal(
          result("refused", basis, draft, [
            diagnostic(
              "KST_CONFIRMATION_STALE",
              "The catalog change no longer has the approved assessment",
              "reconfirm-pending-change",
              { reason: "draft-changed" },
            ),
            ...writeNotes(outcomes, "refused"),
          ]),
        );
      }
      // The person's answers during this call's preview: a consent covering every subject carries
      // the reasons, and a decline of one the save still has wins over a relay.
      const answers = dryRun ? undefined : sessionAnswers(session, basis);
      const consented =
        answers === undefined || current === null
          ? { declined: [] }
          : previewConsent(answers, current, savePlan, request.confirmation !== undefined);
      if (current !== null && consented.covered === undefined) {
        if (
          request.confirmation === undefined ||
          canonicalJson(current) !== canonicalJson(request.confirmation) ||
          consented.declined.length > 0
        ) {
          await input.adapter.releasePrepared?.(savePlan);
          const diagnostics = [
            ...(request.confirmation === undefined ||
            canonicalJson(current) === canonicalJson(request.confirmation)
              ? []
              : [
                  diagnostic(
                    "KST_CONFIRMATION_STALE",
                    "The catalog change requires its current exact confirmation",
                    "reconfirm-pending-change",
                    {
                      reason:
                        current.assessmentId === request.confirmation.assessmentId
                          ? "reasons-changed"
                          : "draft-changed",
                    },
                  ),
                ]),
            ...(consented.declined.length === 0
              ? []
              : [declinedPreviewAnswersNote(consented.declined, answers)]),
          ];
          if (dryRun) return previewed(diagnostics, { required: true, reasons: current.reasons });
          return terminal(
            freezeJson({
              ...result("confirmation-required", basis, draft, [...diagnostics, ...notes]),
              confirmation: { ...current, operationId: request.invocationId },
            }),
          );
        }
      }
      if (dryRun) {
        await input.adapter.releasePrepared?.(savePlan);
        return previewed([], { required: false });
      }
      // Carried misfit and rename answers apply where the save still asks for them.
      const shape = carriedShapeAnswers(answers);
      if (current !== null || shape !== undefined) {
        if (input.adapter.confirmationPlan === undefined)
          throw new TypeError("Source target has no confirmation owner");
        const relayed = `source-target-agent-confirmation-v1:${request.invocationId}`;
        savePlan =
          consented.covered === undefined && shape === undefined
            ? input.adapter.confirmationPlan(savePlan, relayed)
            : input.adapter.confirmationPlan(
                savePlan,
                consented.covered === undefined && current !== null
                  ? relayed
                  : `source-target-preview-confirmation-v1:${request.invocationId}`,
                shape?.choices,
                shape?.renames,
                carriedConsent(answers!),
              );
      }
      invocation = {
        fingerprint,
        ...bound,
        attachment: key,
        basis,
        plan: savePlan,
        ...(await capturedMetadata(savePlan, request.metadata)),
        ...outcomes,
        ...routed,
      };
      return save(
        row,
        request.invocationId,
        invocation,
        answers === undefined ? undefined : { ...consented, answers },
      );
    }
    // A write a batch cannot run continues as its catalog operation, and no longer as an application write.
    const route =
      request.routable === true && applicationWrite !== undefined
        ? applicationWriteRouteV1(applicationWrite, {
            target: target.kind,
            dirty: draft.dirty,
            draftOnly,
          })
        : undefined;
    if (dryRun && route !== undefined) {
      // Only a create or remove runs as a batch once the draft settles; a detach or repair routes on any draft.
      const next =
        target.kind === "program"
          ? APPLICATION_PROGRAM_DRY_RUN_HINT_V1
          : draft.dirty && !draftOnly && /\.(create|remove)$/.test(route.routed)
            ? "Settle the draft with accept_draft or discard_draft to dry-run it as a batch."
            : "Send it without dryRun to apply it.";
      return terminal(
        result("refused", basis, draft, [
          diagnostic(
            "KST_SOURCE_REQUEST_INVALID",
            `${route.routed} cannot be dry-run: it may join the draft or write a program. Nothing changed. ${next}`,
            "fix-source-request",
            {
              component: "application_write",
              reason: "unsupported-operation",
              field: "dryRun",
              index: 0,
            },
          ),
        ]),
      );
    }
    if (route !== undefined) {
      const { routed: kind, ...rewritten } = route;
      // A CRUD create that joins the draft appends no related lists (`expandApplicationRecipesV1` runs only on a batch).
      const related =
        target.kind === "project"
          ? crudDraftRelatedListsV1(applicationWrite!.operations[0]!)
          : undefined;
      const { applicationWrite: _batch, ...rest } = request;
      request = { ...rest, ...rewritten };
      applicationWrite = undefined;
      routed = { routed: kind, ...(related === undefined ? {} : { related }) };
      // A routed entry is no batch: no prefix candidate equals its save.
      inputKey = () => undefined;
    }
    // A template instance's rebind is a marker-only source edit; every other update is planned and retained.
    const rebind =
      request.operation === "catalog-instance-update" &&
      request.catalogChanges?.repair?.kind === "rebind";
    if (request.metadata !== undefined) {
      if (
        route === undefined &&
        request.operation !== "fill-template" &&
        request.operation !== "catalog-instance-create-set" &&
        request.operation !== "catalog-assembly-update" &&
        request.operation !== "accept-draft" &&
        request.operation !== "application-write" &&
        (request.operation !== "catalog-instance-update" || rebind)
      )
        throw new TypeError(
          "Only catalog creates and updates, application writes and accept-draft take revision metadata here",
        );
      if (target.kind === "program")
        return terminal(
          result("refused", basis, draft, [
            diagnostic(
              "KST_SOURCE_REQUEST_INVALID",
              PROGRAM_METADATA_REFUSAL,
              "fix-source-request",
              {
                component:
                  request.operation === "accept-draft" ? "accept_draft" : "application_write",
                reason: "request-shape",
                field: "metadata",
              },
            ),
          ]),
        );
    }
    // A lone app.update continues as one source edit of the app config and the app stylesheet, written
    // at this basis; it saves, or stays in the draft when admission refuses, as any source edit does.
    // Beside other entries it plans in their batch.
    const appUpdate =
      applicationWrite?.operations.length === 1 ? applicationWrite.operations[0] : undefined;
    if (appUpdate?.kind === "app.update") {
      if (target.kind !== "project") throw new TypeError("app.update writes a project");
      // Every result reports the settings: at the basis until the edit is known, then after it.
      const basisSettings = readAppSettingsV1(snapshot.files, snapshot.norm);
      routed = {
        routed: "app.update",
        app: { settings: basisSettings, lowContrast: [] },
      };
      inputKey = () => undefined;
      if (dryRun)
        return terminal(
          result("refused", basis, draft, [
            diagnostic(
              "KST_SOURCE_REQUEST_INVALID",
              "app.update cannot be dry-run. Nothing changed. Send it without dryRun to apply it",
              "fix-source-request",
              {
                component: "application_write",
                reason: "unsupported-operation",
                field: "dryRun",
                index: 0,
              },
            ),
          ]),
        );
      if (draftOnly)
        return terminal(result("refused", basis, draft, [applicationDraftOnlyRefusal()]));
      if (draft.dirty)
        return terminal(
          result("refused", basis, draft, [
            diagnostic(
              "KST_WORKING_DRAFT_PENDING",
              "Settle the working draft before writing the application",
              "settle-working-draft",
              { tool: "application_write", pendingCount: draft.files.length },
            ),
          ]),
        );
      const edit = appSettingsEditV1(appUpdate, snapshot.files, snapshot.norm, basisSettings);
      if (edit.kind === "refused")
        return terminal(result("refused", basis, draft, edit.diagnostics));
      routed = {
        routed: "app.update",
        app: { settings: edit.app, lowContrast: edit.lowContrast },
      };
      if (edit.files.length === 0) return terminal(result("unchanged", basis, draft, [], basis));
      const { applicationWrite: _batch, operation: _operation, metadata, ...rest } = request;
      const sourceRequest = {
        files: edit.files.map(({ path, source }) => ({ kind: "write", path, source })),
        ...(metadata === undefined ? {} : { metadata }),
      };
      request = { ...rest, adapter: SOURCE_EDIT_ADAPTER_V2, request: sourceRequest };
      owned = SOURCE_EDIT_ADAPTER_V2.ownRequest(sourceRequest);
      applicationWrite = undefined;
    }
    // These join the working draft as source: their metadata joins its pending metadata, as an
    // edit's does, and only accept_draft relays an approval.
    if (
      route !== undefined &&
      request.confirmation !== undefined &&
      (rebind ||
        route.operation === "catalog-instance-remove" ||
        route.operation === "catalog-assembly-remove" ||
        route.operation === "catalog-instance-detach" ||
        route.operation === "catalog-assembly-detach")
    )
      return terminal(
        result("refused", basis, draft, [
          diagnostic(
            "KST_SOURCE_REQUEST_INVALID",
            `${route.routed}${rebind ? " with a rebind" : ""} joins the working draft and takes no confirmation; give it on accept_draft`,
            "fix-source-request",
            {
              component: "application_write",
              reason: "request-shape",
              field: "confirmation",
              expected: "accept_draft",
            },
          ),
        ]),
      );
    if (
      (request.operation === "catalog-instance-update" && !rebind) ||
      request.operation === "catalog-assembly-update"
    ) {
      const assembly = request.operation === "catalog-assembly-update";
      const id = assembly ? request.assemblyId : request.instanceId;
      const tool = "application_write";
      if (
        input.adapter.prepareInstanceUpdate === undefined ||
        typeof id !== "string" ||
        !(assembly ? /^a:[a-z0-9]+$/u : /^i:[a-z0-9]+$/u).test(id)
      )
        throw new TypeError(
          "Catalog updates need a supported target and a template-instance or assembly id",
        );
      // Plain draft source cannot retain the exact predecessor relation or a same-code upgrade reset.
      if (draftOnly)
        return terminal(
          result("refused", basis, draft, [
            diagnostic(
              "KST_DRAFT_TURN_WRITE_REFUSED",
              "Catalog updates carry state identity and require a save; settle the draft-only turn first",
              "edit-draft-with-source-tools",
              { tool },
            ),
          ]),
        );
      if (draft.dirty)
        return terminal(
          result("refused", basis, draft, [
            diagnostic(
              "KST_WORKING_DRAFT_PENDING",
              `Settle the working draft before updating ${assembly ? "an assembly" : "a template instance"}`,
              "settle-working-draft",
              { tool, pendingCount: draft.files.length },
            ),
          ]),
        );
      const prepared = await input.adapter.prepareInstanceUpdate(
        { kind: assembly ? "assembly-update" : "update", id, ...request.catalogChanges },
        snapshot,
      );
      if (prepared.kind === "refused")
        return terminal(result("refused", basis, draft, prepared.diagnostics));
      return saveCatalogPlan(prepared.plan, {
        ...(assembly ? { assembly: { id } } : { instance: id }),
        ...(prepared.dropped === undefined ? {} : { dropped: prepared.dropped }),
        ...moduleOutcomes(prepared.modules),
      });
    }
    if (applicationWrite !== undefined) {
      if (input.adapter.prepareBatch === undefined)
        throw new TypeError("application_write needs a target that plans batches");
      // Its entries name accepted nodes and areas, and it is saved as one change; a draft holds neither.
      if (draftOnly && !drafting)
        return terminal(result("refused", basis, draft, [applicationDraftOnlyRefusal()]));
      if (draft.dirty)
        return terminal(
          result("refused", basis, draft, [
            diagnostic(
              "KST_WORKING_DRAFT_PENDING",
              "Settle the working draft before writing the application",
              "settle-working-draft",
              { tool: "application_write", pendingCount: draft.files.length },
            ),
          ]),
        );
      const { operations } = applicationWrite;
      const refused = (
        diagnostics: readonly GateDiagnostic[],
        indexes: readonly (number | ApplicationWriteEntryResultV1)[] = [],
      ) =>
        terminal(
          applicationRefusalResult(basis, draft, operations, {
            kind: "refused",
            diagnostics,
            indexes,
          }),
        );
      if (drafting) {
        if (input.adapter.draftBatch === undefined)
          throw new TypeError("application-draft needs a target that drafts batches");
        const lowered = await lowerApplicationWrite(operations, snapshot);
        if (lowered.kind === "refused")
          return refused(
            [...lowered.diagnostics, ...rewriteNotes(lowered.origins, [], "refused")],
            lowered.indexes,
          );
        const { batch, projection, origins } = lowered;
        const drafted = await input.adapter.draftBatch(batch, snapshot);
        if (drafted.kind === "refused") {
          const named =
            origins === undefined
              ? { diagnostics: drafted.diagnostics, entries: drafted.entries }
              : applicationOriginRefusalV1(
                  origins,
                  applicationRefusedEntryNamedV1(drafted.diagnostics, drafted.entries),
                  drafted.entries,
                  operations,
                );
          return refused(
            [...named.diagnostics, ...rewriteNotes(origins, [], "refused")],
            named.entries,
          );
        }
        const outcomes =
          drafted.entries?.map(batchOutcome) ?? batch.entries.map(() => ({ changed: false }));
        if (drafted.kind === "unchanged")
          return terminal(
            freezeJson({
              ...result("unchanged", basis, draft, rewriteNotes(origins, [], "settled"), basis),
              application: applicationWriteResultV1(outcomes, projection, origins),
            }),
          );
        // The batch's files are the draft: nothing is saved, and `accept-draft` admits it.
        draft = holding(
          snapshot,
          draft.generation + 1,
          ownFiles(drafted.files),
          draft.metadata,
          draft.refusal,
        );
        row = ownState({ ...row, drafts: { ...row.drafts, [key]: draft } });
        return terminal(
          freezeJson({
            ...result("drafted", basis, draft, rewriteNotes(origins, [], "refused")),
            application: applicationWriteResultV1(outcomes, projection, origins),
            ...moduleOutcomes(drafted.modules),
          }),
        );
      }
      // The save adopts its own prefix, or derives from the session's live prefix.
      const tip =
        liveFor(
          session,
          inputKey,
          snapshot.basis,
          storedGeneration,
          snapshot.preparationContext,
        ) === undefined
          ? tipOf(session, snapshot.basis, storedGeneration, snapshot.preparationContext)
          : undefined;
      const adopted =
        tip === undefined
          ? await adoptLive(session, snapshot, storedGeneration, inputKey)
          : undefined;
      // An `application_write` call's prefixes paint; its save paints nothing more.
      await session?.saved("application", adopted !== undefined, undefined);
      const prepared =
        adopted?.application ??
        (await prepareOnTip(tip, false, () =>
          prepareApplicationWrite(operations, snapshot, session?.chain, tip?.plan, false, seeded),
        ));
      if (prepared.kind === "refused") return refused(prepared.diagnostics, prepared.indexes);
      if (prepared.kind === "unchanged")
        return terminal(
          freezeJson({
            ...result("unchanged", basis, draft, prepared.notes ?? [], basis),
            application: prepared.application,
          }),
        );
      return saveCatalogPlan(prepared.plan, {
        ...prepared.outcomes,
        ...moduleOutcomes(prepared.modules, !dryRun),
      });
    }
    if (asset !== undefined) {
      if (input.adapter.prepareAsset === undefined)
        throw new TypeError("An asset save needs a project target");
      const prepared = await input.adapter.prepareAsset(asset.path, asset.bytes, snapshot);
      if (prepared.kind === "refused")
        return terminal(result("refused", basis, draft, prepared.diagnostics));
      if (prepared.kind === "unchanged")
        return terminal(result("unchanged", basis, draft, [], basis));
      return saveCatalogPlan(prepared.plan);
    }
    if (nfEdit !== undefined) {
      if (input.adapter.prepareBatch === undefined)
        throw new TypeError("Element edits need a supported target");
      if (!nfEdit.ok) return terminal(result("refused", basis, draft, [nfEdit.diagnostic]));
      // An element or collection edit names nodes of the accepted NF and is saved as one change; a draft holds neither.
      if (draftOnly)
        return terminal(
          result("refused", basis, draft, [
            diagnostic(
              "KST_DRAFT_TURN_WRITE_REFUSED",
              "An element or collection edit names accepted source and requires a save; settle the draft-only turn first",
              "edit-draft-with-source-tools",
              { tool: "nf-edit" },
            ),
          ]),
        );
      if (draft.dirty)
        return terminal(
          result("refused", basis, draft, [
            diagnostic(
              "KST_WORKING_DRAFT_PENDING",
              "Settle the working draft before editing an element or a collection",
              "settle-working-draft",
              { tool: "nf-edit", pendingCount: draft.files.length },
            ),
          ]),
        );
      // The edit is a one-entry batch; its result keeps the single edit's shape, without entries.
      const prepared = await input.adapter.prepareBatch(
        { entries: [{ kind: "nf-edit", nfEdit: nfEdit.edit }] },
        snapshot,
      );
      if (prepared.kind === "refused")
        return terminal(result("refused", basis, draft, prepared.diagnostics));
      if (prepared.kind === "unchanged")
        return terminal(result("unchanged", basis, draft, [], basis));
      return saveCatalogPlan(prepared.plan, moduleOutcomes(prepared.modules));
    }
    if (
      request.operation === "fill-template" ||
      request.operation === "catalog-instance-create-set"
    ) {
      const single = request.operation === "fill-template";
      const fills = single
        ? request.templateFill === undefined
          ? undefined
          : [request.templateFill]
        : request.templateFills;
      if (
        input.adapter.prepareTemplateFills === undefined ||
        fills === undefined ||
        fills.length === 0
      ) {
        throw new TypeError("Template fills need a supported target and at least one fill");
      }
      // A single create makes no program: a clean draft without a saved head has no source to fill.
      if (single && !draft.dirty && basis.kind === "program" && basis.intent !== "update") {
        return terminal(
          result("refused", basis, draft, [
            diagnostic(
              "KST_PROGRAM_HEAD_CONFLICT",
              "Template fills need a saved program; create its first module with the source grammar, then fill",
              "refresh-program-head",
              {
                reason: "missing",
                programId: target.kind === "program" ? target.programId : null,
                currentHead: null,
              },
            ),
          ]),
        );
      }
      const toDraft = draft.dirty || draftOnly;
      const prepared = await input.adapter.prepareTemplateFills(fills, snapshot, {
        ...(toDraft ? { draft: draftFiles(draft, snapshot) } : {}),
        tool: single ? "application_write" : "catalog-instance-create-set",
      });
      if (prepared.kind === "refused")
        return terminal(result("refused", basis, draft, prepared.diagnostics));
      const outcomes = {
        ...(single ? { created: prepared.templates[0]! } : { templates: prepared.templates }),
        ...moduleOutcomes(prepared.modules),
      };
      if (prepared.kind === "drafted") {
        // The draft (dirty, or clean under draft-only) is the basis: the fills join it and nothing is saved.
        // `accept-draft` later admits the whole draft normally (no covered fast path).
        draft = holding(
          snapshot,
          draft.generation + 1,
          ownFiles(prepared.files),
          request.metadata === undefined
            ? draft.metadata
            : { ...draft.metadata, ...request.metadata },
          draft.refusal,
        );
        row = ownState({ ...row, drafts: { ...row.drafts, [key]: draft } });
        return terminal(
          freezeJson({ ...result("drafted", basis, draft), ...reportedOutcomes(outcomes) }),
        );
      }
      return saveCatalogPlan(prepared.plan, outcomes);
    }
    if (!draft.dirty) {
      // At its own basis already: the reset keeps the refusal record for this call's result.
      draft = {
        ...clean(snapshot, draft.generation),
        ...(draft.refusal === undefined ? {} : { refusal: draft.refusal }),
      };
      row = ownState({ ...row, drafts: { ...row.drafts, [key]: draft } });
    }
    let sourceChange: SourceChangeV1 | undefined;
    /** The object a marker-only change (a detach or a rebind) or a removal names on its drafted or saved result, with the removal's report. */
    let changed: Pick<TargetInvocation, "instance" | "assembly" | "removal"> = {};
    const removing =
      request.operation === "catalog-instance-remove" ||
      request.operation === "catalog-assembly-remove";
    if (
      request.operation === "catalog-instance-detach" ||
      request.operation === "catalog-instance-update" ||
      request.operation === "catalog-assembly-detach" ||
      removing
    ) {
      // Marker-only changes and removals: the planned source joins the draft and saves as ordinary source.
      if (input.adapter.instances === undefined)
        throw new TypeError("Catalog marker changes need a supported target");
      // A removal reads the application projection's edges at the basis: its
      // collection check and dead links. They are the accepted source's, also under a dirty draft, and planning drops
      // those from code the draft no longer holds. A program target has no projection and so none.
      let edges: readonly SourceTargetCatalogRemovalEdgeV1[] = [];
      if (removing && target.kind === "project") {
        const at = await applicationProjectionAtV1(input.adapter, snapshot);
        if (at.kind === "refused") return terminal(result("refused", basis, draft, at.diagnostics));
        edges = at.projection.edges.map(({ kind, from, to }) => ({ kind, from, to }));
      }
      const collections =
        request.collections === "remove" ? { collections: "remove" as const } : {};
      let query: SourceTargetCatalogInstanceQueryV1;
      if (
        request.operation === "catalog-assembly-detach" ||
        request.operation === "catalog-assembly-remove"
      ) {
        if (typeof request.assemblyId !== "string" || !/^a:[a-z0-9]+$/u.test(request.assemblyId)) {
          throw new TypeError(
            removing
              ? "An assembly removal needs an assembly id"
              : "An assembly detach needs an assembly id",
          );
        }
        query = removing
          ? { kind: "assembly-remove", id: request.assemblyId, ...collections, edges }
          : {
              kind: "assembly-detach",
              id: request.assemblyId,
              ...(request.assemblyPart === undefined ? {} : { part: request.assemblyPart }),
            };
      } else {
        if (typeof request.instanceId !== "string" || !/^i:[a-z0-9]+$/u.test(request.instanceId))
          throw new TypeError("Template-instance mutations need a template-instance id");
        query =
          request.operation === "catalog-instance-detach"
            ? { kind: "detach", id: request.instanceId }
            : removing
              ? { kind: "remove", id: request.instanceId, ...collections, edges }
              : { kind: "update", id: request.instanceId, ...request.catalogChanges };
      }
      const planned = await input.adapter.instances(
        query,
        snapshot,
        draft.dirty ? draft.files : undefined,
      );
      if (planned.kind === "refused")
        return terminal(result("refused", basis, draft, planned.diagnostics));
      if (planned.kind !== "planned")
        throw new TypeError("A catalog marker change returned an observation");
      if (removing && planned.removal === undefined)
        throw new TypeError("A removal plan reports no removal");
      const removal = planned.removal === undefined ? {} : { removal: planned.removal };
      // A part's own detach also lists it `detached` in its assembly record, which the plan names.
      changed =
        query.kind === "assembly-detach"
          ? {
              assembly: { id: query.id, ...(query.part === undefined ? {} : { part: query.part }) },
            }
          : query.kind === "assembly-remove"
            ? { assembly: { id: query.id }, ...removal }
            : {
                instance: query.id,
                ...(planned.assembly === undefined ? {} : { assembly: planned.assembly }),
                ...removal,
              };
      const next = new Map(draftFiles(draft, snapshot).map((file) => [file.path, file.source]));
      // A record-only assembly module leaves with its record.
      for (const path of planned.removed ?? []) {
        if (!input.adapter.allowsWrite(path))
          return terminal(
            result("refused", basis, draft, [
              diagnostic(
                "KST_PROGRAM_SOURCE_INVALID",
                "The catalog change names source outside its target",
                "fix-program-paths",
                { reason: "outside-program", path },
              ),
            ]),
          );
        next.delete(path);
      }
      for (const file of planned.files) {
        if (!input.adapter.allowsWrite(file.path))
          return terminal(
            result("refused", basis, draft, [
              diagnostic(
                "KST_PROGRAM_SOURCE_INVALID",
                "The catalog change names source outside its target",
                "fix-program-paths",
                { reason: "outside-program", path: file.path },
              ),
            ]),
          );
        next.set(file.path, file.source);
      }
      draft = holding(
        snapshot,
        draft.generation + 1,
        ownFiles([...next].map(([path, source]) => ({ path, source }))),
        draft.metadata,
        draft.refusal,
      );
      // A routed entry's metadata joins the pending metadata of the draft it changed; a change that
      // left the draft clean saves nothing for it to title.
      if (request.metadata !== undefined && draft.dirty)
        draft = { ...draft, metadata: { ...draft.metadata, ...request.metadata } };
      // Written with the invocation's record or its save's settle, never before it: a retry
      // after a crash here must find the draft it observed, not refuse `draft-moved` over its own edit.
      row = ownState({ ...row, drafts: { ...row.drafts, [key]: draft } });
    }
    const mutationAdapter = request.adapter;
    // A Patch, Source Edit or bash edit, or an accept: the writes slot pointer notices read.
    const sourceBasis =
      (mutationAdapter !== undefined && owned !== undefined) || request.operation === "accept-draft"
        ? snapshot
        : undefined;
    if (mutationAdapter !== undefined && owned !== undefined) {
      try {
        const held = draftFiles(draft, snapshot);
        // The call's live candidate of this input, snapshot and stored draft lowered it as this
        // save would. Metadata is no part of that input: a program save carrying it lowers (and
        // refuses) itself.
        const adoptable =
          owned.metadata === undefined || target.kind === "project"
            ? liveFor(
                session,
                inputKey,
                snapshot.basis,
                storedGeneration,
                snapshot.preparationContext,
              )?.preview
            : undefined;
        const lowered =
          adoptable !== undefined && "candidate" in adoptable
            ? { kind: "candidate" as const, candidate: adoptable.candidate }
            : await workTimedAsync("project-service.source-target.lower", () =>
                prepareSourceTargetCandidateV1({
                  snapshot,
                  files: held,
                  dirty: draft.dirty,
                  adapter: mutationAdapter,
                  request: owned,
                  targetAdapter: input.adapter,
                }),
              );
        if (lowered.kind === "refused")
          return terminal(
            result(
              "refused",
              basis,
              draft,
              draftDeletionDiagnosticsV1(lowered.diagnostics, held, snapshot.files),
            ),
          );
        if (lowered.kind === "unchanged") {
          replacements = lowered.replacements;
          return terminal(result("unchanged", basis, draft, [], !draft.dirty ? basis : undefined));
        }
        const candidate = lowered.candidate;
        sourceChange = candidate.sourceChange;
        draft = holding(
          snapshot,
          draft.generation + 1,
          candidate.files,
          (owned.metadata ?? draft.metadata) === undefined
            ? undefined
            : { ...draft.metadata, ...owned.metadata },
          draft.refusal,
        );
        // Written with the invocation's record, as above.
        row = ownState({ ...row, drafts: { ...row.drafts, [key]: draft } });
        replacements = candidate.replacements;
        rewrites = candidate.rewrites;
      } catch (error) {
        return terminal(result("refused", basis, draft, [caughtDiagnostic(error)]));
      }
    }
    // A held start's repair: accept_draft submits a clean draft's source, the head's, unchanged.
    const cleanRepair =
      !draft.dirty &&
      request.operation === "accept-draft" &&
      input.adapter.repairsCleanDraft?.() === true;
    if (!draft.dirty && !cleanRepair) {
      // A human's approval sent here with nothing pending saved nothing; a no-op would read as done.
      if (request.operation === "accept-draft" && request.confirmation !== undefined)
        return terminal(
          result("refused", basis, draft, [
            diagnostic(
              "KST_CONFIRMATION_STALE",
              "The working draft holds nothing to approve, and this call saved nothing. A confirmation-required result on a clean draft saves on its own request: relay confirmation there",
              "reconfirm-pending-change",
              { reason: "draft-changed" },
            ),
          ]),
        );
      return terminal(result("unchanged", basis, draft, [], basis));
    }
    // Draft-only: the edit stays in the draft unprepared; accept_draft admits the whole draft.
    if (draftOnly) return terminal(freezeJson({ ...result("drafted", basis, draft), ...changed }));
    const accepting = request.operation === "accept-draft" ? { accepting: true as const } : {};
    if (request.operation === "accept-draft" && request.metadata !== undefined) {
      // Joins the draft's pending metadata as an edit's does, and stays there if admission refuses.
      // A change is a new generation, so a confirmation held for the older metadata cannot save it.
      const metadata = { ...draft.metadata, ...request.metadata };
      if (canonicalJson(metadata) !== canonicalJson(draft.metadata ?? {})) {
        draft = { ...draft, generation: draft.generation + 1, metadata };
        row = ownState({ ...row, drafts: { ...row.drafts, [key]: draft } });
      }
    }
    // A refused edit stays in the draft (`drafted`); a refused accept added no source (`refused`).
    const refusal = request.operation === "accept-draft" ? "refused" : "drafted";
    const candidate: Omit<SourceTargetCandidateV1, "replacements"> = {
      target,
      basis,
      files: draftFiles(draft, snapshot),
      ...(sourceChange === undefined ? {} : { sourceChange }),
    };
    // The call's complete preview candidate, prepared as this save would. Taken as is when it
    // declares this save's renames and the save answers none (its paint too); else the save
    // declares its own on it (a target without `declareRenames` refused them above). Of another
    // input, a project save derives from it.
    const tip =
      target.kind === "project" &&
      liveFor(session, inputKey, snapshot.basis, storedGeneration, snapshot.preparationContext) ===
        undefined
        ? tipOf(session, snapshot.basis, storedGeneration, snapshot.preparationContext)
        : undefined;
    const adopted =
      tip === undefined
        ? await adoptLive(session, snapshot, storedGeneration, inputKey)
        : undefined;
    const asDeclared =
      adopted !== undefined &&
      renameAnswers === undefined &&
      shapeRenamesKey(declaredRenames) === adopted.declared;
    let savePlan =
      adopted === undefined || asDeclared
        ? adopted?.plan
        : input.adapter.declareRenames!(adopted.plan, declaredRenames ?? [], renameAnswers);
    if (savePlan === undefined) {
      let admitted: Awaited<ReturnType<SourceTargetAdapterV1["prepare"]>>;
      try {
        admitted = await prepareOnTip(tip, false, () =>
          adapterPrepare(
            {
              ...candidate,
              // The basis this call read, and the draft's changes against it: preparation reads
              // no basis.
              observed: { snapshot, changes: draft.dirty ? draft.changes : [] },
            },
            tip?.plan,
          ),
        );
      } catch (error) {
        return terminal(
          freezeJson({
            ...result(refusal, basis, draft, [caughtDiagnostic(error)]),
            ...changed,
          }),
          true,
        );
      }
      if (admitted.kind === "refused")
        return terminal(
          freezeJson({
            ...result(
              refusal,
              basis,
              draft,
              withPositionExcerptsV1(
                draftDeletionDiagnosticsV1(admitted.diagnostics, candidate.files, snapshot.files),
                candidate.files,
              ),
            ),
            ...changed,
          }),
          true,
        );
      savePlan = declare(admitted.plan);
    }
    // A streamed call's preview paints this plan before the commit, unless the candidate it
    // adopted painted it or a confirmation is relayed; its release replaces it.
    const plan = savePlan;
    await session?.saved(
      "source",
      adopted !== undefined,
      request.confirmation !== undefined || (asDeclared && adopted.painted)
        ? undefined
        : {
            candidate,
            plan,
            confirmation: () => previewConfirmation(input.adapter, plan),
            shape: previewShape(plan),
          },
    );
    if (request.confirmation !== undefined) {
      if (request.operation !== "accept-draft")
        throw new TypeError("Only accept_draft relays source confirmation");
      const current = input.adapter.confirmationForPlan?.(savePlan);
      if (
        current === null ||
        current === undefined ||
        canonicalJson(current) !== canonicalJson(request.confirmation)
      ) {
        await input.adapter.releasePrepared?.(savePlan);
        const outcome: SourceTargetSaveOutcomeV1 =
          current === null || current === undefined
            ? {
                kind: "refused",
                diagnostics: [
                  diagnostic(
                    "KST_CONFIRMATION_STALE",
                    "The pending change no longer has the approved assessment",
                    "reconfirm-pending-change",
                    { reason: "draft-changed" },
                  ),
                ],
              }
            : {
                kind: "confirmation-required",
                confirmation: { ...current, operationId: request.invocationId },
              };
        invocation = {
          fingerprint,
          ...bound,
          attachment: key,
          basis,
          plan: savePlan,
          ...(await capturedMetadata(savePlan, draft.metadata)),
          ...replacementOutcomes(replacements),
          ...rewriteOutcomes(rewrites),
          ...changed,
          ...accepting,
          ...routed,
        };
        return settle(
          row,
          request.invocationId,
          invocation,
          outcome.kind === "confirmation-required"
            ? {
                ...outcome,
                diagnostics: [
                  diagnostic(
                    "KST_CONFIRMATION_STALE",
                    "The pending change requires its current exact confirmation",
                    "reconfirm-pending-change",
                    {
                      reason:
                        current?.assessmentId === request.confirmation.assessmentId
                          ? "reasons-changed"
                          : "draft-changed",
                    },
                  ),
                ],
              }
            : outcome,
          undefined,
          sourceBasis,
        );
      }
      if (input.adapter.confirmationPlan === undefined)
        throw new TypeError("Source target has no confirmation owner");
      savePlan = input.adapter.confirmationPlan(
        savePlan,
        `source-target-agent-confirmation-v1:${request.invocationId}`,
      );
    }
    // A streamed edit's save carries the person's answers during its preview. Reasons the consent
    // does not cover are asked as before, and the carried misfit and rename answers are not used.
    let carried: Parameters<typeof settle>[4];
    const answers = request.confirmation === undefined ? sessionAnswers(session, basis) : undefined;
    if (answers !== undefined) {
      const current = input.adapter.confirmationForPlan?.(savePlan) ?? null;
      carried = {
        ...(current === null ? {} : previewConsent(answers, current, savePlan, false)),
        answers,
      };
      const shape = carriedShapeAnswers(answers);
      if (carried.covered !== undefined || (current === null && shape !== undefined)) {
        if (input.adapter.confirmationPlan === undefined)
          throw new TypeError("Source target has no confirmation owner");
        savePlan = input.adapter.confirmationPlan(
          savePlan,
          `source-target-preview-confirmation-v1:${request.invocationId}`,
          shape?.choices,
          shape?.renames,
          carriedConsent(answers),
        );
      }
    }
    invocation = {
      fingerprint,
      ...bound,
      attachment: key,
      basis,
      plan: savePlan,
      ...(await capturedMetadata(savePlan, draft.metadata)),
      ...replacementOutcomes(replacements),
      ...rewriteOutcomes(rewrites),
      ...changed,
      ...accepting,
      ...routed,
    };
    return save(row, request.invocationId, invocation, carried, sourceBasis);
  }
  async function confirm(
    id: ToolInvocationIdV1,
    choices: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>,
    renames: Readonly<Record<string, HistoryShapeRenameAnswerV1>> | undefined,
  ): Promise<SourceTargetResultV1 | null> {
    const row = await state();
    const answered = await known(row, id, () => {}, undefined, true);
    if (answered?.status === "saved") return answered;
    const invocation = row.invocations[id];
    if (
      answered?.status !== "confirmation-required" ||
      invocation?.result === undefined ||
      invocation.plan === undefined ||
      input.adapter.confirmationPlan === undefined
    )
      return null;
    const draft = row.drafts[invocation.attachment]!;
    const snapshot = await adapterSnapshot();
    // The held change is current while its draft is as it was held (a clean draft holds a catalog or
    // element save with misfits as a dirty one holds a patch) on the current basis. A dirty draft that
    // saved keeps its generation and turns clean, so cleanliness is part of the binding.
    if (!heldDraftCurrent(invocation.result, draft, snapshot)) {
      return result("refused", snapshot.basis, draft, [
        diagnostic(
          "KST_CONFIRMATION_STALE",
          "The pending change moved after confirmation was requested",
          "reconfirm-pending-change",
          { reason: "draft-changed" },
        ),
      ]);
    }
    const confirmed: TargetInvocation = {
      fingerprint: invocation.fingerprint,
      ...bindingOf(invocation),
      attachment: invocation.attachment,
      basis: invocation.basis,
      plan: input.adapter.confirmationPlan(
        invocation.plan,
        `source-target-confirmation-v1:${id}`,
        choices,
        renames,
      ),
      // The metadata captured in the save's turn: a confirmation later saves the same milestone.
      ...(invocation.metadata === undefined ? {} : { metadata: invocation.metadata }),
      ...replacementOutcomes(invocation.replacements),
      ...rewriteOutcomes(invocation.linkRewrites),
      ...catalogOutcomes(invocation),
      ...(invocation.application === undefined ? {} : { application: invocation.application }),
      ...(invocation.origins === undefined ? {} : { origins: invocation.origins }),
      ...(invocation.accepting === true ? { accepting: true } : {}),
      ...routedOf(invocation),
    };
    const settled = await save(row, id, confirmed, undefined, snapshot);
    if (settled.status === "saved" && reportedHolds.delete(id))
      observeHold({ kind: "confirmed", operationId: id });
    return settled;
  }
  async function recover(
    id: ToolInvocationIdV1,
    binding?: string,
  ): Promise<SourceTargetResultV1 | null> {
    const answered = await known(await state(), id, (record) => {
      if (binding !== undefined && record.binding !== binding)
        throw new TypeError("invocation retry changed its exact target request");
    });
    return answered ?? null;
  }
  return Object.freeze({
    session,
    withPreparedCandidate: <T>(
      request: SourceTargetPreviewCandidateRequestV1,
      consume: (preview: SourceTargetPreparedPreviewV1) => Promise<T>,
    ) =>
      serial(() =>
        withPreparedCandidate(
          request,
          consume as (
            preview: SourceTargetPreparedPreviewV1 | SourceTargetCancelledPreviewV1,
          ) => Promise<T>,
        ),
      ),
    observe: (key: string, view?: "draft" | "accepted") => serial(() => observe(key, view)),
    peek: (key: string) => serial(() => peek(key)),
    peekAccepted: () => serial(() => peekAccepted()),
    applicationProjectionInputs: (
      from: ApplicationProjectionReaderV1,
      reuse?: (basis: SourceTargetBasisV1) => boolean,
    ) => serial(() => applicationProjectionInputs(from, reuse)),
    mutate: async (
      request: SourceTargetAuthoringRequestV1,
      discardEmptyRefusal?: () => Promise<boolean>,
    ) => {
      // The save arrives on its call's session before it waits for its turn: no later step of the
      // call prepares, and one running finishes first.
      const called = isToolInvocationIdV1(request.invocationId)
        ? session(request.attachmentKey, request.invocationId)
        : undefined;
      const own = called?.attachmentKey === request.attachmentKey ? called : undefined;
      // The save's input key, built once, only when a live candidate reads it.
      let key: { readonly value: SourceTargetCallInputKeyV1 | undefined } | undefined;
      const inputKey = () => (key ??= { value: saveCallInputKey(request) }).value;
      try {
        own?.arrive();
        return await serial(async () => {
          let value: SourceTargetResultV1;
          try {
            value = await mutate(request, false, own, inputKey);
          } finally {
            // The save's end releases what its session kept, when it exited before adopting it (a
            // refusal, a stored result).
            await releaseLive();
          }
          if (value.status === "refused" && discardEmptyRefusal !== undefined) {
            const row = await state();
            if (
              Object.values(row.drafts).every((draft) => !draft.dirty) &&
              (await discardEmptyRefusal())
            ) {
              // Ending invalidates the whole owner, including the result's earlier live-head view.
              const {
                persistence: _persistence,
                settledHead: _settled,
                savedHead: _saved,
                ...ended
              } = value;
              return freezeJson(ended);
            }
          }
          return withHeads(value);
        });
      } finally {
        own?.end();
      }
    },
    templates: (key: string, query: SourceTargetTemplateQueryV1) =>
      serial(async () => {
        if (query.kind === "read-recipe")
          return { observation: await observe(key), result: await readRecipe(query) };
        if (input.adapter.templates === undefined)
          throw new TypeError("This source target has no templates");
        const observation = await observe(key);
        // A dirty draft is the catalog's basis, as for a fill; an invalidated one refuses at fill.
        const draft =
          observation.draft.dirty && !observation.draft.invalidated ? observation.files : undefined;
        const result = await input.adapter.templates(query, observation, draft);
        return {
          observation,
          result:
            result.kind === "listed" && target.kind === "project"
              ? { ...result, recipes: LIBRARY_RECIPE_RECORDS.map(recipeSummaryV1) }
              : result,
        };
      }),
    instances: (
      key: string,
      query: Extract<
        SourceTargetCatalogInstanceQueryV1,
        { kind: "list" | "read" | "assembly-list" | "assembly-read" }
      >,
    ) =>
      serial(async () => {
        if (input.adapter.instances === undefined)
          throw new TypeError("This source target has no catalog instances");
        const observation = await observe(key);
        const draft =
          observation.draft.dirty && !observation.draft.invalidated ? observation.files : undefined;
        return { observation, result: await input.adapter.instances(query, observation, draft) };
      }),
    inspectConfirmations: () =>
      serial(async () => {
        const row = await state();
        if (
          !Object.values(row.invocations).some(
            (invocation) => invocation.result?.status === "confirmation-required",
          )
        )
          return [];
        const snapshot = await adapterSnapshot();
        return Object.values(row.invocations).flatMap((invocation) => {
          const held = invocation.result;
          const draft = row.drafts[invocation.attachment];
          // Listed exactly when `confirm` can act on it: a held save carrying its plan whose draft is current.
          return held?.status === "confirmation-required" &&
            invocation.plan !== undefined &&
            draft !== undefined &&
            heldDraftCurrent(held, draft, snapshot)
            ? [held]
            : [];
        });
      }),
    hasDirtyDraft: () =>
      serial(async () => Object.values((await state()).drafts).some((draft) => draft.dirty)),
    confirm: (
      id: ToolInvocationIdV1,
      choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>,
      renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>,
    ) =>
      serial(async () => {
        await releaseLive();
        closeChains();
        const confirmed = await confirm(id, choices ?? {}, renames);
        return confirmed === null ? null : withHeads(confirmed);
      }),
    dryRunApplicationWrite: (
      request: Parameters<SourceTargetAuthoringCoordinatorV1["dryRunApplicationWrite"]>[0],
    ) =>
      serial(async (): Promise<SourceTargetApplicationDryRunV1> => {
        const value = await mutate(
          { ...request, operation: "application-write", routable: true },
          true,
        );
        if ("outcome" in value) return value;
        // Every exit before the save refuses or changes nothing; no other status can come from a dry run.
        const { status, revision, target: named, basis, draft, diagnostics, application } = value;
        if (status !== "refused" && status !== "unchanged")
          throw new TypeError(`A dry run ended ${status}`);
        return freezeJson({
          revision,
          target: named,
          basis,
          draft,
          diagnostics,
          outcome: status,
          ...(application === undefined ? {} : { application }),
        });
      }),
    recover: (id: ToolInvocationIdV1, binding?: string) =>
      serial(async () => {
        await releaseLive();
        closeChains();
        const recovered = await recover(id, binding);
        return recovered === null ? null : withHeads(recovered);
      }),
  });
}
