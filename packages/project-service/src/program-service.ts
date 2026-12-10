/**
 * Program submission service.
 *
 * One internal project-service port through which every generator submits a
 * complete program: an attached agent, application-driven Pi
 * generation, restore, or a future generator. It has no MCP, browser or Pi
 * dependency and never activates anything.
 *
 * `create` and `update`:
 *
 * 1. Read the exact accepted selector (`accepted()`), which is stored before it
 *    is current. None refuses (KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE `accepted-source-absent`).
 * 2. Assemble and qualify against that selector. Assembly loads it through
 *    `loadAcceptedRevision`; a load that answers with another
 *    occurrence is a coded system fault (KST_PROGRAM_SUBMISSION_BASIS_FAILED `selector-mismatch`). A
 *    refusal returns its diagnostics; nothing is saved.
 * 3. Save through the store with the same selector and a `qualified`
 *    compatibility verdict. The store's head check refuses a stale or missing
 *    head (KST_PROGRAM_HEAD_CONFLICT) and, with auth disabled, user scope (KST_USER_PROGRAM_REQUIRES_AUTH) with the current
 *    head. A save that leaves its revision as head clears any suspension.
 *
 * This service is the only caller that hands the store a selector, and it only
 * ever hands the one it assembled against. Every result names that selector.
 * "Current" gates activation, never saving: a record for a selector that
 * source later overtakes is harmless.
 *
 * `prepareRequalification` writes nothing. It re-admits the head's unchanged
 * program source at one occurrence: byte-identical
 * material settles a compatibility record; a refusal suspends the head with the
 * refusal's diagnostics; different material (a changed binding, library
 * partition, host identity or admission setting) prepares a fully qualified
 * successor revision, which settlement saves through `savePrepared` with the
 * head as expected head. `judgeRevision` computes a write-nothing verdict for an
 * explicit running or preview revision; different material there is KST_PROGRAM_SUCCESSOR_REQUIRED
 * `successor-required`, because that exact revision cannot run at the occurrence.
 *
 * Compatibility-only settlement never moves the head. A held occurrence load
 * refuses; it never becomes a suspension.
 *
 * Backing: the store holding a program decides its persistence. A live
 * ephemeral program (`ids.live`) is held by its own `MemoryProgramStore`, created with the
 * durable store's `projectId` because decoding re-derives each revision ID from its content, so
 * saved and unsaved revisions share one ID domain. Every other program is held by the durable
 * store. Every per-program read and write selects the program's store when it runs, under the
 * same compare-and-replace rule; the memory store keeps the whole revision chain. A create
 * carries its persistence: an ephemeral create settles only into a live program's memory store,
 * a durable one only into the durable store. `list` enumerates both backings: every durable
 * program, then every live ephemeral program that has settled a head.
 *
 * Settlement: a write whose outcome is unknown returns `unsettled`. `open` or
 * `history` resolves it from durable state and is the reliable path. The store
 * derives revision ids from content and base, so a retry resolves to the same
 * revision only when re-assembly produces byte-identical material (for
 * example, not after the durable application source changed). A store fault
 * (KST_PROGRAM_STORE_RECORD_INVALID) is thrown as `ProgramStoreError`.
 */
import type { SourceInvocationKeyV1 } from "@karst/authoring/project-history-metadata";
import type { CatalogSourceEvidenceClaimV1 } from "@karst/authoring/program-admission";
import type {
  ProgramCatalogEvidenceV1,
  ProgramCatalogInputV1,
} from "./program-catalog-evidence.js";
import { catalogRecordRowV1, type InterpreterProfile, type NormNode } from "@karst/nf-core";
import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import type { AcceptedProjectRevisionV3 } from "@karst/authoring";
import { verifyCatalogInstanceMarkersV1, type NormProject } from "@karst/nf-transform";
import { workCount, workMark } from "@karst/crypto/work";

import { programRevisionId } from "./program-records.js";
import { issuedRecordOfPreparedV1 } from "./interpreted-successor-issuer.js";
import {
  ownProgramAttachmentDeclarationV1,
  type ProgramAttachmentDeclarationV1,
  type ProgramAttachmentV1,
} from "./program-attachment.js";
import {
  attachmentRequestRefusalV1,
  carryAttachmentContractV1,
  contractRefusalDiagnosticsV1,
  deriveAttachmentContractAtV1,
  disconnectedRefusalV1,
  requalificationFaultDiagnosticV1,
  requalifyAttachmentContractV1,
  attachmentSupportOf,
  type AttachmentQualificationPortsV1,
} from "./attachment-qualification.js";
import type { ProgramNfSourceV1 } from "./program-nf-authoring.js";
import { programWritablePathV1 } from "@karst/authoring-surface/source-write-paths";
import { canonicalJson } from "./atomic-store.js";
import type { ProgramIds } from "./program-ids.js";
import type { ProgramMarker } from "./program-generation-store.js";
import {
  createProgramTemplateFillerV1,
  type ProgramTemplateFillerV1,
  type ProgramTemplateFillPreparationV1,
  type ProgramTemplateFillRequestV1,
  type ProgramTemplateFillResultV1,
  type ProgramTemplateDraftFillSetRequestV1,
  type ProgramTemplateFillSetAppliedV1,
  type ProgramTemplateFillSetPreparationV1,
  type ProgramTemplateFillSetRequestV1,
  type ProgramTemplateFillSetResultV1,
  type ProgramTemplateListResultV1,
  type ProgramTemplatePortsV1,
  type ProgramTemplateReadResultV1,
} from "./program-template-fill.js";
import { writeProgramCatalogRecordsV1 } from "./catalog-record-writes.js";
import type { LibraryTemplatesV1 } from "./library-templates.js";
import type { ProgramId, ProgramSourceFile } from "@karst/authoring-surface/program-id";
import {
  assembleProgram,
  type ProgramCoveredNfV1,
  type ProgramAssemblyPorts,
  type ProgramAssemblyResult,
  type ProgramDependencyPort,
  type ProgramMaterialV1,
  type ProgramModuleV1,
  programIdOfMaterialV1,
  programMaterialCodecV1,
  programCodedErrorDiagnosticV1,
  normalizeProgramAtV1,
  ownProgramMaterialV1,
} from "./program-assembly.js";
import {
  createProgramBasesV1,
  programNormV1,
  type ProgramBasisAtResultV1,
  type ProgramBasisPortV1,
  type ProgramBasisV1,
} from "./program-basis.js";
import {
  PROGRAM_SAVE_UNSETTLED,
  PROGRAM_STORE_FAULT,
  ProgramStoreError,
  MemoryProgramStore,
  programCatalogRecordResolverV1,
  type AcceptedProjectRevisionSelectorV2,
  type ProgramCatalogRecordReadsV1,
  type Program,
  type ProgramCompatibilityRecord,
  type ProgramDiagnostic,
  type ProgramInterpretedV1,
  type ProgramRevisionId,
  type ProgramRevisionRecord,
  type ProgramSaveResult,
  type ProgramScope,
  type ProgramSettleCompatibilityResult,
  type ProgramChainLinkV1,
  type ProgramStore,
  type ProgramStoreDiagnostic,
  type ProgramSuspension,
  type ProgramVerdict,
} from "./program-store.js";

const PROGRAM_SUBMISSION_BASIS = "KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE" as const;
const PROGRAM_SUBMISSION_BASIS_FAULT = "KST_PROGRAM_SUBMISSION_BASIS_FAILED" as const;

/**
 * A host-held preparation's retained results: its program basis, the fast path flag and the NF
 * records saved.
 */
interface HeldPreparation {
  readonly basis: ProgramBasisV1;
  readonly fastPath: boolean;
  readonly interpreted: ProgramInterpretedV1;
}

/** KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE and KST_PROGRAM_SUBMISSION_BASIS_FAILED reasons: the submission could not establish its source or dependency basis. */
type ProgramSubmissionBasisReason =
  /** No accepted occurrence exists yet; retry after one does. */
  | "accepted-source-absent"
  /** Durable history answered the selector's load with another occurrence. */
  | "selector-mismatch"
  /** The installed dependency port could not be read or answered with an error. */
  | "dependency-authority-unavailable";

/** Derived from the store holding the program: its memory store means ephemeral. */
type ProgramPersistence = ProgramMarker["persistence"];

export interface ProgramServicePorts {
  /** The durable store; live ephemeral programs are held by the service's own memory stores. */
  readonly store: ProgramStore<ProgramMaterialV1>;
  readonly history: Pick<
    NativeAcceptedProjectHistory,
    "accepted" | "loadAcceptedRevision" | "readCatalogRecords"
  >;
  /** Packages provided by this exact accepted publication, read per submission. */
  readonly dependencies: (occurrence: LoadedAcceptedOccurrence) => Promise<ProgramDependencyPort>;
  /** Installed host identities; production replaces the app roster with its admitted partition table. */
  readonly hostAuthority?: ProgramAssemblyPorts["hostAuthority"];
  readonly clientLibraries?: ProgramAssemblyPorts["clientLibraries"];
  /** Template fills (`fillTemplate`); absent, `fillTemplate` throws. */
  readonly templates?: ProgramTemplatePortsV1;
  /**
   * The project's `authoring.autoReprint`: a save stores
   * the canonical print of each module it changes. Off, a save stores the submitted text.
   */
  readonly autoReprint?: boolean;
  /**
   * Compiled support and site pairing, to derive a declared
   * attachment contract at the save base and requalify an inherited one. Absent, attachment
   * declarations and inheritance across bases refuse with KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE.
   */
  readonly attachments?: AttachmentQualificationPortsV1;
  /**
   * The ID registry: a create of an ID with no durable head checks it under the
   * ID's lock, so no durable create reuses a marked ephemeral ID. `live` selects a program's memory
   * store; `ended` reports KST_PROGRAM_ENDED for an ended program instead of KST_PROGRAM_HEAD_CONFLICT `missing`; `ownerOf`
   * decides a create's scope and owner.
   */
  readonly ids: Pick<
    ProgramIds,
    "exclusive" | "createRefusal" | "live" | "ended" | "ephemeral" | "saved" | "nameFor" | "ownerOf"
  >;
}

export interface ProgramCreateSubmission {
  readonly programId: ProgramId;
  readonly files: readonly ProgramSourceFile[];
  /**
   * Durable when omitted. `ephemeral` settles the first revision of a live, host-minted ephemeral
   * program into its memory store; it never writes the durable store.
   */
  readonly persistence?: ProgramPersistence;
  readonly programProfile?: InterpreterProfile | null;
  /**
   * An attached program's declared operations, authored against the save base's roster.
   * The revision records the contract derived from them there.
   */
  readonly attachment?: ProgramAttachmentDeclarationV1 | null;
}

export interface ProgramUpdateSubmission {
  readonly programId: ProgramId;
  /** The head the candidate was formed from; it becomes the new revision's base. */
  readonly expectedHead: ProgramRevisionId;
  readonly files: readonly ProgramSourceFile[];
  /** Internal lifecycle readmission; omitted on ordinary source edits. */
  readonly programProfile?: InterpreterProfile | null;
  /** A covered template fill's NF (`programCoveredNfV1`): assembly takes the fast path at its selector. */
  readonly covered?: ProgramCoveredNfV1;
  /** Host-issued refill relation; the service binds the actual saved predecessor. */
  readonly catalogEvidence?: CatalogSourceEvidenceClaimV1;
  /**
   * Declared operations against the save base's roster; null removes them. Omitted inherits the
   * head's operations, their anchors requalified forward to the save base (KST_ATTACHMENT_OPERATIONS_INVALID
   * `inherited-operations-stale` when an anchor no longer qualifies there), with dependencies derived again from the
   * submitted entries (KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED–KST_ATTACHED_PROGRAM_SPANS_HOSTS when they cannot be).
   */
  readonly attachment?: ProgramAttachmentDeclarationV1 | null;
}

export type ProgramSubmissionResult =
  | {
      /** Durably saved. Says nothing about activation. */
      readonly kind: "saved";
      /** The durable selector the submission was assembled and saved against. */
      readonly selector: AcceptedProjectRevisionSelectorV2;
      readonly revision: ProgramRevisionRecord<ProgramMaterialV1>;
      /** False only for a resumed retry whose revision was later superseded. */
      readonly isHead: boolean;
      /** The program's current durable head after this save. */
      readonly head: ProgramRevisionId;
      readonly compatibility: ProgramCompatibilityRecord;
      /** True when durable state already held this exact save. */
      readonly resumed: boolean;
      /** Assembly took the covered template-fill fast path. */
      readonly fastPath: boolean;
    }
  | {
      /** Nothing was saved. `currentHead` is present when the store refused on the head or scope. */
      readonly kind: "refused";
      /** The durable selector the submission was checked against; null when none was durable. */
      readonly selector: AcceptedProjectRevisionSelectorV2 | null;
      readonly diagnostics: readonly ProgramDiagnostic[];
      readonly currentHead?: ProgramRevisionId | null;
    }
  | {
      /**
       * The write's outcome is not confirmed (KST_PROGRAM_SAVE_UNSETTLED). `outcome: "unknown"`
       * may have committed: `open` the program to settle it from durable
       * state. `not-committed`: the prior head stands.
       */
      readonly kind: "unsettled";
      readonly selector: AcceptedProjectRevisionSelectorV2;
      readonly diagnostic: Extract<
        ProgramStoreDiagnostic,
        { readonly code: typeof PROGRAM_SAVE_UNSETTLED }
      >;
    };

/** One accepted source occurrence as history loaded it (`loadAcceptedRevision`). */
export type LoadedAcceptedOccurrence = Extract<
  Awaited<ReturnType<NativeAcceptedProjectHistory["loadAcceptedRevision"]>>,
  { readonly kind: "loaded" }
>;

/**
 * A requalification verdict computed for one head at one exact occurrence,
 * not yet settled. It grants nothing until `settleRequalification` records
 * it against a durable selector while the head is still `expectedHead`.
 */
export interface ProgramPreparedRequalification {
  readonly programId: ProgramId;
  readonly expectedHead: ProgramRevisionId;
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly verdict: ProgramVerdict;
  /** Empty exactly when qualified. */
  readonly diagnostics: readonly ProgramDiagnostic[];
  /**
   * The qualified successor's revision id when the head re-admitted to different material here;
   * settlement saves it instead of recording a verdict for the head. Null otherwise.
   */
  readonly successor: ProgramRevisionId | null;
}

type ProgramPreparationResult =
  | { readonly kind: "prepared"; readonly prepared: ProgramPreparedRequalification }
  /** No verdict: no such program (KST_PROGRAM_HEAD_CONFLICT `missing`) or no basis (KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE, KST_PROGRAM_SUBMISSION_BASIS_FAILED). */
  | {
      readonly kind: "refused";
      readonly selector: AcceptedProjectRevisionSelectorV2;
      readonly diagnostics: readonly ProgramDiagnostic[];
    };

/** The write-nothing verdict of one explicit revision's material at one occurrence. */
type ProgramRevisionJudgement =
  | {
      readonly kind: "judged";
      readonly revisionId: string;
      readonly selector: AcceptedProjectRevisionSelectorV2;
      readonly verdict: ProgramVerdict;
      /** Empty exactly when qualified. */
      readonly diagnostics: readonly ProgramDiagnostic[];
    }
  /** No verdict: no basis (KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE, KST_PROGRAM_SUBMISSION_BASIS_FAILED). */
  | {
      readonly kind: "refused";
      readonly selector: AcceptedProjectRevisionSelectorV2;
      readonly diagnostics: readonly ProgramDiagnostic[];
    };

export type ProgramSettlementResult =
  | ProgramSettleCompatibilityResult
  | {
      readonly kind: "unsettled";
      readonly selector: AcceptedProjectRevisionSelectorV2;
      readonly diagnostic: Extract<
        ProgramStoreDiagnostic,
        { readonly code: typeof PROGRAM_SAVE_UNSETTLED }
      >;
    };

/** Host-held proof of qualification, scoped to the service that issued it. */
export interface ProgramPreparedSubmissionV1 {
  readonly programId: ProgramId;
  readonly expectedHead: ProgramRevisionId | null;
  /** Present only on an ephemeral create; an update settles into the program's current store. */
  readonly persistence?: "ephemeral";
  readonly scope: ProgramScope;
  /** Exactly when `scope` is `user`: from the ID registry on a create, else the program's own. */
  readonly ownerUserId?: string;
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly material: ProgramMaterialV1;
}
export type ProgramPrepareSubmissionResultV1 =
  | { readonly kind: "prepared"; readonly prepared: ProgramPreparedSubmissionV1 }
  | Extract<ProgramSubmissionResult, { readonly kind: "refused" }>;

/**
 * Canonical NF of one saved revision against one accepted occurrence. Shared with the service's retention; never mutate it.
 */
interface ProgramRetainedNfV1 {
  readonly programId: ProgramId;
  readonly revisionId: ProgramRevisionId;
  /** The occurrence whose application source `normalized` includes. */
  readonly selector: AcceptedProjectRevisionSelectorV2;
  /** The revision's stored source per program path. */
  readonly modules: readonly ProgramModuleV1[];
  /** Application and program modules' NF and exports: normalizing `modules` with that application source. */
  readonly normalized: NormProject;
}
export type ProgramRetainedNfResultV1 =
  | { readonly kind: "retained"; readonly retained: ProgramRetainedNfV1 }
  /** No such program or revision (KST_PROGRAM_HEAD_CONFLICT), no basis (KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE, KST_PROGRAM_SUBMISSION_BASIS_FAILED), a held occurrence, or a normalization refusal. */
  | {
      readonly kind: "refused";
      readonly selector: AcceptedProjectRevisionSelectorV2 | null;
      readonly diagnostics: readonly ProgramDiagnostic[];
    };

export interface ProgramService {
  /** Qualify once: `savePrepared` saves the held preparation without re-assembling it. */
  prepareSubmission(
    request: ProgramCreateSubmission | ProgramUpdateSubmission,
  ): Promise<ProgramPrepareSubmissionResultV1>;
  /**
   * Only this service's unmodified, host-held preparation is accepted. `invocation`: the
   * source-target save this is, which the revision records.
   */
  savePrepared(
    prepared: ProgramPreparedSubmissionV1,
    invocation?: SourceInvocationKeyV1,
  ): Promise<ProgramSubmissionResult>;
  prepareProgramProfile(request: {
    readonly programId: ProgramId;
    readonly expectedHead: ProgramRevisionId;
    readonly programProfile: InterpreterProfile | null;
  }): Promise<ProgramPrepareSubmissionResultV1>;
  create(submission: ProgramCreateSubmission): Promise<ProgramSubmissionResult>;
  update(submission: ProgramUpdateSubmission): Promise<ProgramSubmissionResult>;
  /**
   * Compute the unchanged head's verdict against exactly `occurrence` without
   * writing. The caller chooses the occurrence (preparation, settlement, recovery).
   */
  prepareRequalification(request: {
    readonly programId: ProgramId;
    readonly occurrence: LoadedAcceptedOccurrence;
  }): Promise<ProgramPreparationResult>;
  /**
   * The verdict `prepareRequalification` would compute, for `revision` (any saved
   * revision or an unsaved streamed candidate; its id is only echoed) instead of the head, against
   * exactly `occurrence`. Writes nothing; there is no settlement for it.
   */
  judgeRevision(request: {
    readonly programId: ProgramId;
    readonly revision: { readonly revisionId: string; readonly material: ProgramMaterialV1 };
    readonly occurrence: LoadedAcceptedOccurrence;
  }): Promise<ProgramRevisionJudgement>;
  /** Settle a prepared verdict. Its selector must be durable; see the store's `settleCompatibility`. */
  settleRequalification(prepared: ProgramPreparedRequalification): Promise<ProgramSettlementResult>;
  /** The program in the store holding it: its memory store while it is a live ephemeral program. */
  open(programId: ProgramId): Promise<Program<ProgramMaterialV1> | null>;
  /**
   * The persistence of the store that holds the program now (or would hold its first revision):
   * ephemeral while it is live in memory, else durable. Says nothing about whether it exists.
   */
  persistence(programId: ProgramId): ProgramPersistence;
  /**
   * KST_PROGRAM_ENDED when the ID's ephemeral program ended (Discard, release or a restart) and no durable
   * head exists, else null. A durable head always overrides the marker.
   */
  ended(programId: ProgramId): Promise<ProgramDiagnostic | null>;
  /**
   * Every program with a settled head: durable programs, then live ephemeral programs.
   * `persistence` tells them apart. An ended program is not listed.
   */
  list(): Promise<readonly Program<ProgramMaterialV1>[]>;
  history(
    programId: ProgramId,
  ): Promise<readonly ProgramRevisionRecord<ProgramMaterialV1>[] | null>;
  /** `history` without material, from the store holding the program. */
  chain(programId: ProgramId): Promise<readonly ProgramChainLinkV1[] | null>;
  /** One revision of the program's committed chain, from the store holding the program; null when absent. */
  revision(request: {
    readonly programId: ProgramId;
    readonly revisionId: ProgramRevisionId;
  }): Promise<ProgramRevisionRecord<ProgramMaterialV1> | null>;
  /**
   * The recorded client and server NF records of one revision, from the store holding the program,
   * loaded as stored: no link or preparation. A missing unit refuses KST_PROGRAM_STORE_RECORD_INVALID
   * `missing-unit` (thrown as `ProgramStoreError`).
   */
  interpreted(request: {
    readonly programId: ProgramId;
    readonly revisionId: ProgramRevisionId;
  }): Promise<ProgramInterpretedV1>;
  compatibilityFor(request: {
    readonly programId: ProgramId;
    readonly revisionId: ProgramRevisionId;
    readonly selector: AcceptedProjectRevisionSelectorV2;
  }): Promise<ProgramCompatibilityRecord | null>;
  suspensionFor(programId: ProgramId): Promise<ProgramSuspension | null>;
  /**
   * Called after each save (create, update) and each compatibility settlement
   * this service attempted for a program, whatever its outcome. Readers
   * re-read the head and status; the event carries no state.
   * `persistence` marks an ephemeral program's save: its persistence changed and its
   * head did not, so nothing that depends only on the head is stale.
   */
  observeChanges(listener: (programId: ProgramId, kind?: "persistence") => void): () => void;
  /**
   * Save a live ephemeral program under the program's
   * write lock, which every other write of it takes too. `expectedHead` must be its settled head.
   * The head is requalified against the durable selector, then the whole in-memory chain is written
   * with its existing IDs (`ProgramStore.adopt`): revisions with their units and catalog records,
   * the head's compatibility, then the pointer as the commit point. Once committed, `move` moves the program's authoring state
   * to the durable backings, then the lifetime record is dropped without ending the program and
   * its memory store with it. Refusals: KST_PROGRAM_HEAD_CONFLICT (stale head with the actual head, or no settled
   * head), KST_PROGRAM_ENDED (ended), KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE or KST_PROGRAM_SUBMISSION_BASIS_FAILED (no durable basis), KST_PROGRAM_SAVE_REFUSED (`already-durable`,
   * `incompatible`), KST_PROGRAM_SAVE_UNSETTLED `not-committed` (the durable write failed); an uncertain pointer write is `unsettled` (KST_PROGRAM_SAVE_UNSETTLED) and is
   * resolved from the durable store by a retry or by `settleSave`. A retry of a completed save
   * returns its original result; after a restart, an ephemeral-marked program whose durable head is
   * `expectedHead` reports saved (`resumed`).
   */
  saveEphemeral(
    request: {
      readonly programId: ProgramId;
      readonly expectedHead: ProgramRevisionId;
    },
    move: () => Promise<void>,
  ): Promise<ProgramSubmissionResult>;
  /** A save of the program ended uncertain (KST_PROGRAM_SAVE_UNSETTLED `unknown`) and is not resolved yet. */
  saveUncertain(programId: ProgramId): boolean;
  /**
   * Resolve an uncertain save from the durable store: a committed pointer completes the
   * save (`move` included); an absent one leaves the program ephemeral. A store fault is thrown.
   */
  settleSave(programId: ProgramId, move: () => Promise<void>): Promise<void>;
  /**
   * Program end: drop the ended program's memory store and retained NF, then
   * report the change that stops its mounts. A write already routed to the dropped store settles
   * there and reports KST_PROGRAM_ENDED; observers ignore its later change report.
   */
  programEnded(programId: ProgramId): void;
  /**
   * The canonical NF of `revisionId` (any revision in the program's history) against `selector`,
   * by default the occurrence the revision was admitted against. A save that leaves its revision
   * as head retains its admission's NF; a miss normalizes the saved source once and retains it.
   */
  retainedNf(request: {
    readonly programId: ProgramId;
    readonly revisionId: ProgramRevisionId;
    readonly selector?: AcceptedProjectRevisionSelectorV2;
  }): Promise<ProgramRetainedNfResultV1>;
  /**
   * The canonical NF of `revisionId` against exactly `selector` when the service already holds it
   * (the retained entry, or a retained head or activation basis); undefined otherwise. Never
   * normalizes and retains nothing new: a source observation reads it on every edit.
   */
  heldNf(request: {
    readonly programId: ProgramId;
    readonly revisionId: ProgramRevisionId;
    readonly selector: AcceptedProjectRevisionSelectorV2;
  }): ProgramRetainedNfV1 | undefined;
  /**
   * Fill one template into exactly `expectedHead` and save the successor
   * (`program-template-fill.ts`). A covered fill takes the
   * covered fast path; any other fill is assembled like a text edit.
   */
  fillTemplate(request: ProgramTemplateFillRequestV1): Promise<ProgramTemplateFillResultV1>;
  /**
   * `fillTemplate` without the save: the placed fill's host-held preparation for `savePrepared`,
   * which also records a saved fill's project templates as qualified.
   */
  prepareTemplateFill(
    request: ProgramTemplateFillRequestV1,
  ): Promise<ProgramTemplateFillPreparationV1>;
  /**
   * Fill several templates into exactly `expectedHead` and save them as one revision. The fast path
   * needs every fill covered.
   */
  fillTemplateSet(
    request: ProgramTemplateFillSetRequestV1,
  ): Promise<ProgramTemplateFillSetResultV1>;
  /**
   * `fillTemplateSet` without the save: one host-held preparation for `savePrepared`. With a null
   * `expectedHead` and the create basis as `source`, it prepares the program's creation.
   */
  prepareTemplateFillSet(
    request: ProgramTemplateFillSetRequestV1,
  ): Promise<ProgramTemplateFillSetPreparationV1>;
  /**
   * Place a fill set into unsaved `source` (a working draft) and return the complete program
   * source; nothing is prepared or saved.
   */
  applyTemplateFillSet(
    request: ProgramTemplateDraftFillSetRequestV1,
  ): Promise<ProgramTemplateFillSetAppliedV1>;
  /** The library and application templates a fill into exactly `expectedHead` can use. */
  listTemplates(
    request: Parameters<ProgramTemplateFillerV1["list"]>[0],
  ): Promise<ProgramTemplateListResultV1>;
  /** One template's caller slots and their candidates under partial fills, at exactly `expectedHead`. */
  readTemplate(
    request: Parameters<ProgramTemplateFillerV1["read"]>[0],
  ): Promise<ProgramTemplateReadResultV1>;
  /** Refill a catalog instance with its host-issued state correspondence in the same admission. */
  prepareInstanceUpdate(
    request: Parameters<ProgramTemplateFillerV1["prepareInstanceUpdate"]>[0],
  ): ReturnType<ProgramTemplateFillerV1["prepareInstanceUpdate"]>;
  /** Host only (a batch): plan and execute its entries on exactly `expectedHead` and prepare their one submission. */
  prepareBatch(
    request: Parameters<ProgramTemplateFillerV1["prepareBatch"]>[0],
  ): ReturnType<ProgramTemplateFillerV1["prepareBatch"]>;
  /** Store the catalog records `modules` name in the store holding the program, before text naming them is returned. */
  writeCatalogRecords(programId: ProgramId, modules: Iterable<NormNode>): Promise<void>;
  /** Host only (the classifier controller): a read-only catalog session, the basis read and normalized once. */
  templateCatalog(
    request: Parameters<ProgramTemplateFillerV1["catalog"]>[0],
  ): ReturnType<ProgramTemplateFillerV1["catalog"]>;
  /**
   * The library tables this service admitted (once). A library template used as a child-template
   * fill must be one of these table objects: the host recognizes library tables by identity.
   */
  libraryTemplates(): LibraryTemplatesV1;
  /**
   * The program basis of `revision` (a saved revision or a streamed candidate) at
   * exactly `occurrence`, which an activation record is derived from. A retained basis answers
   * (the head's at its selector, or one an activation kept); otherwise the revision's saved
   * source is assembled at the occurrence warm from the program's retained basis, or cold
   * (`retained-basis-missing`) when none is retained, as after a restart. Its material may differ
   * from the revision's (the issuer refuses then). Concurrent requests share one assembly.
   * Writes nothing.
   */
  programBasisAt(
    request: Parameters<ProgramBasisPortV1["programBasisAt"]>[0],
  ): Promise<ProgramBasisAtResultV1>;
  /**
   * A revision's admitted client library closure linked against the extension the occurrence's
   * client image binds: its client import roster selects the wildcard-reached roots.
   */
  clientLibrariesAt: NonNullable<ProgramBasisPortV1["clientLibrariesAt"]>;
  /** The record store holding the program now, which a parse of its text reads. */
  catalogRecordReads(programId: ProgramId): ProgramCatalogRecordReadsV1;
  /** The retained program, activation and app bases (tests and measurement). */
  retention(): { readonly programs: number; readonly apps: number; readonly activations: number };
  /** Releases the template expression checker and every retained basis. Submissions do not need it. */
  close(): Promise<void>;
}

const QUALIFIED = Object.freeze({ verdict: "qualified" as const, diagnostics: Object.freeze([]) });

const BASIS_MESSAGES: Readonly<Record<ProgramSubmissionBasisReason, string>> = Object.freeze({
  "accepted-source-absent":
    "No accepted source occurrence exists yet; a program saves only against accepted source",
  "selector-mismatch":
    "Accepted history loaded another occurrence than the selector the submission read",
  "dependency-authority-unavailable":
    "The installed dependency authority could not answer for this submission",
});

function basisRefusal(
  reason: ProgramSubmissionBasisReason,
  selector: AcceptedProjectRevisionSelectorV2 | null,
): ProgramSubmissionResult {
  return Object.freeze({
    kind: "refused" as const,
    selector,
    diagnostics: Object.freeze([
      Object.freeze({
        code:
          reason === "accepted-source-absent"
            ? PROGRAM_SUBMISSION_BASIS
            : PROGRAM_SUBMISSION_BASIS_FAULT,
        fault: "system" as const,
        message: BASIS_MESSAGES[reason],
        repair: Object.freeze({
          id: reason === "accepted-source-absent" ? "retry-after" : "report-system-fault",
          params: Object.freeze({ reason }),
        }),
      }),
    ]),
  });
}

/** Raised by the service's own port wrappers; converted to KST_PROGRAM_SUBMISSION_BASIS_FAILED at this boundary. */
class SubmissionBasisFault extends Error {
  constructor(
    readonly reason: Exclude<ProgramSubmissionBasisReason, "accepted-source-absent">,
    cause?: unknown,
  ) {
    super(reason, cause === undefined ? undefined : { cause });
  }
}

/**
 * KST_PROGRAM_SUCCESSOR_REQUIRED `successor-required`: a revision's unchanged program source re-admits at an occurrence to
 * different material, so that exact revision cannot run there; a qualified successor of the same
 * source can. Requalification of the head writes that successor; this reports it where nothing is
 * written (a judged revision, an ephemeral save). The message names the first differing field.
 */
function successorRequired(
  saved: ProgramMaterialV1,
  current: ProgramMaterialV1,
): ProgramDiagnostic {
  const fields = [
    ...new Set([...Object.keys(saved), ...Object.keys(current)]),
  ].sort() as (keyof ProgramMaterialV1)[];
  const field =
    fields.find(
      (name) => canonicalJson(saved[name] ?? null) !== canonicalJson(current[name] ?? null),
    ) ?? "material";
  return Object.freeze({
    code: "KST_PROGRAM_SUCCESSOR_REQUIRED",
    fault: "user" as const,
    message:
      `Program source re-admits to a different ${field} against this accepted source; ` +
      "the revision runs here only through a qualified successor",
    repair: Object.freeze({
      id: "resubmit-program",
      params: Object.freeze({
        reason: "successor-required",
        projection: null,
        importingModulePath: null,
        localName: null,
        module: null,
        export: null,
      }),
    }),
  });
}

/** Whether `diagnostics` is exactly a KST_PROGRAM_SUCCESSOR_REQUIRED `successor-required` judgement (nothing else failed). */
export function isSuccessorRequired(diagnostics: readonly ProgramDiagnostic[]): boolean {
  return (
    diagnostics.length === 1 &&
    diagnostics[0]!.code === "KST_PROGRAM_SUCCESSOR_REQUIRED" &&
    diagnostics[0]!.repair.params?.reason === "successor-required"
  );
}

/**
 * Material fields that unchanged program source fixes at any occurrence: re-admission passes
 * `programProfile`, `catalogEvidence` and `attachment` through, `abi` is the
 * material format constant, and each module's path, stored text and directives are the source
 * itself. The other fields legitimately follow the occurrence: a module's NF id (it names where
 * each application import resolves, so moving `src/badge.tsx` to `src/badge.ts` changes it),
 * application bindings and their ABIs, the installed library closure, catalog component classes in
 * `styleCandidates`, server entries keyed by the application server code they reach,
 * ownership that follows cross-host links, and the admission configuration with its profiles.
 */
const SOURCE_FIXED_MATERIAL: readonly ((material: ProgramMaterialV1) => [string, unknown])[] = [
  (material) => ["abi", material.abi],
  (material) => ["attachment", material.attachment ?? null],
  (material) => ["catalogEvidence", material.catalogEvidence ?? null],
  (material) => [
    "modules",
    material.modules.map(({ path, source, directives }) => ({ path, source, directives })),
  ],
  (material) => ["programProfile", material.programProfile],
];

/**
 * KST_ADMISSION_ARTIFACT_MISMATCH `program-material-drift` when re-admission of unchanged source moved a source-fixed field:
 * a nondeterministic derivation, never a successor.
 */
export function programMaterialDrift(
  saved: ProgramMaterialV1,
  current: ProgramMaterialV1,
): ProgramDiagnostic | null {
  const field = SOURCE_FIXED_MATERIAL.map((read) => [read(saved), read(current)] as const).find(
    ([[, before], [, after]]) => canonicalJson(before) !== canonicalJson(after),
  )?.[0][0];
  if (field === undefined) return null;
  return Object.freeze({
    code: "KST_ADMISSION_ARTIFACT_MISMATCH",
    fault: "system" as const,
    message: `KST_ADMISSION_ARTIFACT_MISMATCH program-material-drift: unchanged program source re-derived a different ${field}`,
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ reason: "program-material-drift", check: field }),
    }),
  });
}

/** KST_PROGRAM_HEAD_CONFLICT `missing`, or the program's KST_PROGRAM_ENDED when it was ephemeral and ended. */
function missingProgram(
  programId: ProgramId,
  selector: AcceptedProjectRevisionSelectorV2,
  ended: ProgramDiagnostic | null,
): {
  readonly kind: "refused";
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly diagnostics: readonly ProgramDiagnostic[];
} {
  return Object.freeze({
    kind: "refused" as const,
    selector,
    diagnostics: Object.freeze([
      ended ??
        Object.freeze({
          code: "KST_PROGRAM_HEAD_CONFLICT",
          fault: "user" as const,
          message: `Program ${programId} does not exist; create it instead`,
          repair: Object.freeze({
            id: "refresh-program-head",
            params: Object.freeze({ reason: "missing", programId, currentHead: null }),
          }),
        }),
    ]),
  });
}

/** Top level frozen, so a retained NormProject cannot be mutated. */
function freezeNormProject(project: NormProject): NormProject {
  return Object.freeze({ ...project });
}

function headRefusal(
  reason: "missing" | "stale-head",
  programId: ProgramId,
  currentHead: ProgramRevisionId | null,
  selector: AcceptedProjectRevisionSelectorV2 | null,
): Extract<ProgramRetainedNfResultV1, { readonly kind: "refused" }> {
  return Object.freeze({
    kind: "refused" as const,
    selector,
    diagnostics: Object.freeze([
      Object.freeze({
        code: "KST_PROGRAM_HEAD_CONFLICT",
        fault: "user" as const,
        message:
          reason === "missing"
            ? `Program ${programId} does not exist`
            : `Program ${programId} has no such revision; refresh its head`,
        repair: Object.freeze({
          id: "refresh-program-head",
          params: Object.freeze({ reason, programId, currentHead }),
        }),
      }),
    ]),
  });
}

function settled(
  selector: AcceptedProjectRevisionSelectorV2,
  result: ProgramSaveResult<ProgramMaterialV1>,
  fastPath: boolean,
): ProgramSubmissionResult {
  if (result.kind === "refused") {
    return Object.freeze({
      kind: "refused" as const,
      selector,
      diagnostics: Object.freeze([result.diagnostic]),
      currentHead: result.currentHead,
    });
  }
  return Object.freeze({
    kind: "saved" as const,
    selector,
    revision: result.revision,
    isHead: result.isHead,
    head: result.program.head.revisionId,
    compatibility: result.compatibility,
    resumed: result.resumed,
    fastPath,
  });
}

function sameSelector(
  left: AcceptedProjectRevisionSelectorV2,
  right: AcceptedProjectRevisionSelectorV2,
): boolean {
  return (
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId
  );
}

function selectorOf(
  occurrence: AcceptedProjectRevisionSelectorV2,
): AcceptedProjectRevisionSelectorV2 {
  return Object.freeze({
    acceptedRevisionId: occurrence.acceptedRevisionId,
    acceptedRecordId: occurrence.acceptedRecordId,
  });
}

type LoadAttempt = Awaited<ReturnType<NativeAcceptedProjectHistory["loadAcceptedRevision"]>>;

/** A held history load as program diagnostics; nothing about the program is decided from it. */
export function acceptedLoadDiagnostics(
  held: Extract<LoadAttempt, { readonly kind: "held" }>,
): readonly ProgramDiagnostic[] {
  return Object.freeze(
    held.diagnostics.map((row) =>
      Object.freeze({
        code: row.code,
        fault: row.fault,
        message: `${row.code} accepted source occurrence unavailable`,
        repair: Object.freeze({
          id: row.repair.id,
          params: JSON.parse(
            JSON.stringify(row.repair.params ?? {}),
          ) as ProgramDiagnostic["repair"]["params"],
        }),
      }),
    ),
  );
}

export function createProgramService(ports: ProgramServicePorts): ProgramService {
  /**
   * One memory store per live ephemeral program, created on first use and dropped when the
   * program ends (`programEnded`); `storeFor` never selects it once the program is not live.
   */
  const memory = new Map<ProgramId, MemoryProgramStore<ProgramMaterialV1>>();
  const materialCodec = programMaterialCodecV1();
  /** Program bases (head per program) and the app bases they share. */
  const bases = createProgramBasesV1(ports.history);
  function memoryOf(programId: ProgramId): MemoryProgramStore<ProgramMaterialV1> {
    let store = memory.get(programId);
    if (store === undefined) {
      store = new MemoryProgramStore({
        projectId: ports.store.projectId,
        material: materialCodec,
        admitUserScope: ports.store.admitsUserScope,
      });
      memory.set(programId, store);
    }
    return store;
  }
  /** The store holding the program now: its memory store while it is a live ephemeral program. */
  function storeFor(programId: ProgramId): ProgramStore<ProgramMaterialV1> {
    return ports.ids.live(programId) ? memoryOf(programId) : ports.store;
  }
  /**
   * The record reads of a parse of the program's text. A live ephemeral program reads its memory
   * store, then the durable store. A fill on a Program ID no program holds (a template form's
   * basis) writes its records durably, and the ephemeral create that names them mints another ID.
   * Records are content-addressed, so the durable bytes are the record. A record found only durably
   * is copied into the memory store, so the save's closure check (KST_PROGRAM_STORE_RECORD_INVALID) and `retainedNf` see it.
   */
  function catalogRecordReadsOf(programId: ProgramId): ProgramCatalogRecordReadsV1 {
    if (!ports.ids.live(programId)) return ports.store;
    const held = memoryOf(programId);
    return Object.freeze({
      async readCatalogRecords(digests: readonly string[]) {
        const found = await held.readCatalogRecords(digests);
        const missing = digests.filter((digest) => !found.has(digest));
        if (missing.length === 0) return found;
        const durable = await ports.store.readCatalogRecords(missing);
        if (durable.size === 0) return found;
        await held.writeCatalogRecords([...durable.values()].map(catalogRecordRowV1));
        return new Map([...found, ...durable]);
      },
    });
  }
  function endedOf(programId: ProgramId): ProgramDiagnostic | null {
    return ports.ids.ended(programId) as ProgramDiagnostic | null;
  }
  /**
   * Memory stores of programs that ended. A save also drops its program's memory store, but
   * its chain lives on in the durable store with the same IDs, so only an end marks a store here.
   */
  const endedStores = new WeakSet<ProgramStore<ProgramMaterialV1>>();
  /** `store` was the program's memory store and the program ended since: the store is dropped. */
  function dropped(_programId: ProgramId, store: ProgramStore<ProgramMaterialV1>): boolean {
    return endedStores.has(store);
  }
  /** KST_PROGRAM_ENDED for a write or read that ran against a store its program's end dropped. */
  function droppedRefusal(
    programId: ProgramId,
    selector: AcceptedProjectRevisionSelectorV2 | null,
  ) {
    return Object.freeze({
      kind: "refused" as const,
      selector,
      diagnostics: Object.freeze([
        endedOf(programId) ?? headRefusal("missing", programId, null, selector).diagnostics[0]!,
      ]),
    });
  }

  const changeListeners = new Set<(programId: ProgramId, kind?: "persistence") => void>();
  /** A listener only schedules work; its failure never reaches the write path. */
  function changed(programId: ProgramId, kind?: "persistence"): void {
    for (const listener of [...changeListeners]) {
      try {
        if (kind === undefined) listener(programId);
        else listener(programId, kind);
      } catch {
        // Observation never changes the write's outcome.
      }
    }
  }

  /** A durable load that must answer with exactly the requested occurrence. */
  async function loadExact(selector: AcceptedProjectRevisionSelectorV2): Promise<LoadAttempt> {
    const loaded = await ports.history.loadAcceptedRevision(selector);
    if (loaded.kind === "loaded" && !sameSelector(loaded.value, selector)) {
      throw new SubmissionBasisFault("selector-mismatch");
    }
    return loaded;
  }

  /** The history port assembly sees for `create`/`update`: the exact load. */
  const exactHistory: Pick<NativeAcceptedProjectHistory, "loadAcceptedRevision"> = Object.freeze({
    loadAcceptedRevision: loadExact,
  });

  /** A history port that answers only `occurrence`, already loaded by the caller. */
  function occurrenceHistory(
    occurrence: LoadedAcceptedOccurrence,
  ): Pick<NativeAcceptedProjectHistory, "loadAcceptedRevision"> {
    return Object.freeze({
      async loadAcceptedRevision(selector: AcceptedProjectRevisionSelectorV2) {
        if (!sameSelector(occurrence.value, selector))
          throw new SubmissionBasisFault("selector-mismatch");
        return occurrence;
      },
    });
  }

  async function dependencies(
    occurrence: LoadedAcceptedOccurrence,
  ): Promise<ProgramDependencyPort> {
    let port: ProgramDependencyPort;
    try {
      port = await ports.dependencies(occurrence);
    } catch (error) {
      throw new SubmissionBasisFault("dependency-authority-unavailable", error);
    }
    return Object.freeze({
      dependsOn(
        specifier: string,
        projection: Parameters<ProgramDependencyPort["dependsOn"]>[1],
        profile: Parameters<ProgramDependencyPort["dependsOn"]>[2],
      ) {
        try {
          return port.dependsOn(specifier, projection, profile);
        } catch (error) {
          throw new SubmissionBasisFault("dependency-authority-unavailable", error);
        }
      },
    });
  }

  /**
   * The head qualifies at the current durable selector, so any suspension is
   * settled (an admitted repair clears suspension through ordinary qualification).
   * The suspension is cleared by its own identity.
   */
  async function clearSuspension(programId: ProgramId): Promise<void> {
    const store = storeFor(programId);
    const suspension = await store.suspensionFor(programId);
    if (suspension === null) return;
    await store.clearSuspension({
      programId,
      revisionId: suspension.revisionId,
      selector: suspension.selector,
    });
  }

  /** The accepted selector, read once. */
  function acceptedSelector(): AcceptedProjectRevisionSelectorV2 | null {
    const accepted = ports.history.accepted();
    return accepted === null
      ? null
      : Object.freeze({
          acceptedRevisionId: accepted.acceptedRevisionId,
          acceptedRecordId: accepted.acceptedRecordId,
        });
  }

  /** Assemble against exactly `selector`; a basis fault is a KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE or KST_PROGRAM_SUBMISSION_BASIS_FAILED refusal. */
  async function assembleAt(
    programId: ProgramId,
    files: readonly ProgramSourceFile[],
    selector: AcceptedProjectRevisionSelectorV2,
    history: Pick<NativeAcceptedProjectHistory, "loadAcceptedRevision"> = exactHistory,
    programProfile: InterpreterProfile | null = null,
    covered?: ProgramCoveredNfV1,
    attachment: ProgramAttachmentV1 | null = null,
    catalog?: {
      readonly evidence?: ProgramCatalogEvidenceV1;
      readonly input?: ProgramCatalogInputV1;
    },
    /** The program's retained basis (warm), `"missing"` for an existing program without one, absent for a create. */
    predecessor?: ProgramBasisV1 | "missing",
    /** A save under `authoring.autoReprint`: the paths it changes against the stored head. */
    reprint?: ReadonlySet<string>,
  ): Promise<
    | ProgramAssemblyResult
    | { readonly unavailable: ProgramSubmissionResult & { readonly kind: "refused" } }
  > {
    try {
      const occurrence = await history.loadAcceptedRevision(selector);
      if (occurrence.kind !== "loaded")
        return { ok: false, diagnostics: acceptedLoadDiagnostics(occurrence) };
      if (!sameSelector(occurrence.value, selector))
        throw new SubmissionBasisFault("selector-mismatch");
      const assembled = await assembleProgram(
        {
          programId,
          files,
          selector,
          programProfile,
          ...(covered === undefined ? {} : { covered }),
          ...(attachment === null ? {} : { attachment }),
          ...(catalog?.evidence === undefined ? {} : { catalogEvidence: catalog.evidence }),
          ...(catalog?.input === undefined ? {} : { catalogInput: catalog.input }),
          ...(predecessor === undefined ? {} : { basis: predecessor }),
          ...(reprint === undefined ? {} : { reprint }),
        },
        {
          history: occurrenceHistory(occurrence),
          records: { program: catalogRecordReadsOf(programId), project: ports.history },
          dependencies: await dependencies(occurrence),
          appBasis: (loaded) => bases.appAt(loaded),
          ...(ports.hostAuthority === undefined ? {} : { hostAuthority: ports.hostAuthority }),
          ...(ports.clientLibraries === undefined
            ? {}
            : { clientLibraries: ports.clientLibraries }),
        },
      );
      // Why a projection was prepared without its retained basis (a restart: `retained-basis-missing`).
      if (assembled.ok) {
        for (const report of assembled.reports) {
          if (report.mode.kind === "cold")
            workCount(`project-service.program-assembly.cold.${report.mode.reason}`);
        }
      }
      return assembled;
    } catch (error) {
      if (error instanceof SubmissionBasisFault) {
        return {
          unavailable: basisRefusal(error.reason, selector) as ProgramSubmissionResult & {
            readonly kind: "refused";
          },
        };
      }
      throw error;
    }
  }

  /** A warm assembly's predecessor: the program's retained basis, else `"missing"`. */
  function predecessorOf(programId: ProgramId): ProgramBasisV1 | "missing" {
    return bases.program(programId) ?? "missing";
  }

  /**
   * The one requalification of the head at exactly `occurrence`; writes
   * nothing. Its unchanged program source is re-admitted there: byte-identical material qualifies
   * the head; a refusal suspends it with the refusal's diagnostics; different material prepares a
   * qualified successor (its inherited attachment contract requalified forward to `occurrence`),
   * held here for `settleRequalification`. A refused successor contract suspends the head.
   */
  const successors = new WeakMap<ProgramPreparedRequalification, ProgramPreparedSubmissionV1>();
  async function prepareRequalification(request: {
    readonly programId: ProgramId;
    readonly occurrence: LoadedAcceptedOccurrence;
  }): Promise<ProgramPreparationResult> {
    const selector = selectorOf(request.occurrence.value);
    const program = await storeFor(request.programId).open(request.programId);
    if (program === null)
      return missingProgram(request.programId, selector, endedOf(request.programId));
    const head = program.head;
    let successor: ProgramPreparedSubmissionV1 | undefined;
    let diagnostics: readonly ProgramDiagnostic[] = Object.freeze([]);
    const readmitted = await readmit(
      program.programId,
      head.material,
      request.occurrence,
      head.revisionId,
    );
    if (readmitted.kind === "unavailable")
      return Object.freeze({ kind: "refused", selector, diagnostics: readmitted.diagnostics });
    if (readmitted.kind === "refused") diagnostics = readmitted.diagnostics;
    else if (readmitted.kind === "same") {
      // The head re-assembled byte-identically at this occurrence: its moved basis is the next
      // assembly's predecessor, and its NF answers `retainedNf` there (the old entry's basis is released).
      if (readmitted.basis !== undefined) {
        bases.commit(program.programId, head.revisionId, readmitted.basis);
        retainBasis(head, selector, readmitted.basis);
      }
    } else {
      const { assembled } = readmitted;
      const attached = await attachmentFor(
        program.programId,
        assembled.material.modules,
        request.occurrence.value,
        undefined,
        head,
        true,
      );
      if ("unavailable" in attached)
        return Object.freeze({ kind: "refused", selector, diagnostics: attached.unavailable });
      if ("refused" in attached) diagnostics = attached.refused;
      else {
        successor = qualifiedPreparation(
          program.programId,
          head.revisionId,
          program.ownerUserId ?? null,
          selector,
          withAttachment(assembled.material, attached.attachment),
          assembled,
          assembled.fastPath,
        );
      }
    }
    const prepared: ProgramPreparedRequalification = Object.freeze({
      programId: program.programId,
      expectedHead: head.revisionId,
      selector,
      verdict: diagnostics.length === 0 ? "qualified" : "suspended",
      diagnostics,
      // A requalification successor records no invocation key.
      successor:
        successor === undefined
          ? null
          : programRevisionId({
              programId: program.programId,
              scope: successor.scope,
              projectId: ports.store.projectId,
              baseRevisionId: head.revisionId,
              material: successor.material,
              invocation: null,
            }),
    });
    if (successor !== undefined) successors.set(prepared, successor);
    return Object.freeze({ kind: "prepared", prepared });
  }

  type Readmission =
    | { readonly kind: "same"; readonly basis?: ProgramBasisV1 }
    | {
        readonly kind: "different";
        readonly assembled: Extract<ProgramAssemblyResult, { readonly ok: true }>;
      }
    | { readonly kind: "refused"; readonly diagnostics: readonly ProgramDiagnostic[] }
    | { readonly kind: "unavailable"; readonly diagnostics: readonly ProgramDiagnostic[] };
  /**
   * Recent re-admissions by (program, revision, occurrence). A reveal judges a revision at an
   * occurrence that its requalification at that occurrence then settles: one assembly serves both.
   */
  const readmissions = new Map<string, Promise<Readmission>>();
  const READMISSIONS_KEPT = 8;

  /**
   * Re-admit `material`'s stored program source at exactly `occurrence`, with its recorded profile,
   * catalog evidence and attachment: `same` when it re-assembles byte-identically,
   * `different` with the qualified assembly, `refused` with the admission's diagnostics. A basis
   * fault, or a source-fixed field that moved (KST_ADMISSION_ARTIFACT_MISMATCH `program-material-drift`), is `unavailable`.
   */
  function readmit(
    programId: ProgramId,
    material: ProgramMaterialV1,
    occurrence: LoadedAcceptedOccurrence,
    revisionId?: string,
  ): Promise<Readmission> {
    if (revisionId === undefined) return readmitOnce(programId, material, occurrence);
    const selector = selectorOf(occurrence.value);
    const key = `${programId}\0${revisionId}\0${selector.acceptedRevisionId}\0${selector.acceptedRecordId}`;
    let readmission = readmissions.get(key);
    if (readmission === undefined) {
      readmission = readmitOnce(programId, material, occurrence, revisionId);
      readmissions.set(key, readmission);
      while (readmissions.size > READMISSIONS_KEPT)
        readmissions.delete(readmissions.keys().next().value!);
      const kept = readmission;
      void kept.then(
        (result) => {
          if (result.kind === "unavailable" && readmissions.get(key) === kept)
            readmissions.delete(key);
        },
        () => {
          if (readmissions.get(key) === kept) readmissions.delete(key);
        },
      );
    }
    return readmission;
  }

  async function readmitOnce(
    programId: ProgramId,
    material: ProgramMaterialV1,
    occurrence: LoadedAcceptedOccurrence,
    revisionId?: string,
  ): Promise<Readmission> {
    // A basis an activation already assembled for this revision at this occurrence is the answer.
    const known =
      revisionId === undefined
        ? undefined
        : bases.at(programId, revisionId, selectorOf(occurrence.value));
    if (known !== undefined && canonicalJson(known.material) === canonicalJson(material)) {
      return { kind: "same", basis: known };
    }
    const files = material.modules.map((module) =>
      Object.freeze({ path: module.path, source: module.source }),
    );
    // Declared attachment operations pass through unchanged: attachment requalification owns them.
    // The program's retained basis is the predecessor: a selector move re-prepares only the
    // program modules the changed application modules reach.
    const assembled = await assembleAt(
      programId,
      files,
      selectorOf(occurrence.value),
      occurrenceHistory(occurrence),
      material.programProfile,
      undefined,
      material.attachment ?? null,
      material.catalogEvidence === undefined ? undefined : { evidence: material.catalogEvidence },
      predecessorOf(programId),
    );
    if ("unavailable" in assembled)
      return { kind: "unavailable", diagnostics: assembled.unavailable.diagnostics };
    if (!assembled.ok) return { kind: "refused", diagnostics: assembled.diagnostics };
    if (canonicalJson(assembled.material) === canonicalJson(material))
      return { kind: "same", basis: assembled.basis };
    const drift = programMaterialDrift(material, assembled.material);
    return drift === null
      ? { kind: "different", assembled }
      : { kind: "unavailable", diagnostics: Object.freeze([drift]) };
  }

  const clientLibrariesAt: ProgramService["clientLibrariesAt"] = async (libraries, occurrence) =>
    ports.clientLibraries === undefined
      ? libraries
      : ports.clientLibraries(
          libraries.refs.roots.map((root) => root.specifier),
          occurrence,
          {
            extensionImports: occurrence.value.ecosystem?.sortedRequestedSpecifiers ?? [],
            admitted: libraries,
          },
        );

  /** Activation basis assemblies in flight, by (program, revision, occurrence). */
  const basisAssemblies = new Map<string, Promise<ProgramBasisAtResultV1>>();
  function programBasisAt(
    request: Parameters<ProgramService["programBasisAt"]>[0],
  ): Promise<ProgramBasisAtResultV1> {
    const { revision, occurrence } = request;
    const programId = programIdOfMaterialV1(revision.material);
    const selector = selectorOf(occurrence.value);
    const retained = bases.at(programId, revision.revisionId, selector);
    if (retained !== undefined) {
      workCount("project-service.program-basis-at.retained");
      return Promise.resolve(
        Object.freeze({ ok: true as const, basis: retained, reports: Object.freeze([]) }),
      );
    }
    const key = `${programId}\0${revision.revisionId}\0${selector.acceptedRevisionId}\0${selector.acceptedRecordId}`;
    let pending = basisAssemblies.get(key);
    if (pending === undefined) {
      pending = assembleBasisAt(programId, revision, occurrence).finally(() =>
        basisAssemblies.delete(key),
      );
      basisAssemblies.set(key, pending);
    }
    return pending;
  }
  async function assembleBasisAt(
    programId: ProgramId,
    revision: Parameters<ProgramService["programBasisAt"]>[0]["revision"],
    occurrence: LoadedAcceptedOccurrence,
  ): Promise<ProgramBasisAtResultV1> {
    const { material } = revision;
    const predecessor = predecessorOf(programId);
    const assembled = await assembleAt(
      programId,
      material.modules.map(({ path, source }) => Object.freeze({ path, source })),
      selectorOf(occurrence.value),
      occurrenceHistory(occurrence),
      material.programProfile,
      undefined,
      material.attachment ?? null,
      material.catalogEvidence === undefined ? undefined : { evidence: material.catalogEvidence },
      predecessor,
    );
    if ("unavailable" in assembled)
      return Object.freeze({ ok: false as const, diagnostics: assembled.unavailable.diagnostics });
    if (!assembled.ok) {
      const app = await bases.appAt(occurrence);
      return Object.freeze({
        ok: false as const,
        diagnostics: assembled.diagnostics,
        ...(app.ok ? { app: app.app } : {}),
      });
    }
    workCount("project-service.program-basis-at.assembled");
    // Only a basis that reproduces the revision describes it; another is the issuer's refusal.
    if (canonicalJson(assembled.material) === canonicalJson(material))
      bases.retainActivation(programId, revision.revisionId, assembled.basis);
    return Object.freeze({ ok: true as const, basis: assembled.basis, reports: assembled.reports });
  }

  async function judgeRevision(request: {
    readonly programId: ProgramId;
    readonly revision: { readonly revisionId: string; readonly material: ProgramMaterialV1 };
    readonly occurrence: LoadedAcceptedOccurrence;
  }): Promise<ProgramRevisionJudgement> {
    const selector = selectorOf(request.occurrence.value);
    const { material } = request.revision;
    const readmitted = await readmit(
      request.programId,
      material,
      request.occurrence,
      request.revision.revisionId,
    );
    if (readmitted.kind === "unavailable")
      return Object.freeze({
        kind: "refused" as const,
        selector,
        diagnostics: readmitted.diagnostics,
      });
    const diagnostics =
      readmitted.kind === "same"
        ? Object.freeze([])
        : readmitted.kind === "refused"
          ? readmitted.diagnostics
          : Object.freeze([successorRequired(material, readmitted.assembled.material)]);
    return Object.freeze({
      kind: "judged" as const,
      revisionId: request.revision.revisionId,
      selector,
      verdict: diagnostics.length === 0 ? ("qualified" as const) : ("suspended" as const),
      diagnostics,
    });
  }

  async function settleRequalification(
    prepared: ProgramPreparedRequalification,
  ): Promise<ProgramSettlementResult> {
    try {
      const successor = successors.get(prepared);
      if (successor !== undefined) {
        // Saved only against a durable selector, under the store's expected-head check.
        const occurrence = await loadExact(prepared.selector);
        if (occurrence.kind !== "loaded")
          throw new TypeError("Program successor requires its durable accepted occurrence");
        const result = await savePrepared(successor, "requalification");
        if (result.kind === "unsettled") return result;
        if (result.kind === "refused") {
          return Object.freeze({
            kind: "overtaken",
            currentHead:
              (await storeFor(prepared.programId).open(prepared.programId))?.head.revisionId ??
              null,
          });
        }
        // The reconciler rereads the saved successor and its qualified compatibility record.
        return Object.freeze({ kind: "overtaken", currentHead: result.head });
      }
      // Under the program's write lock, so a save never copies the chain around it.
      return await ports.ids.exclusive(prepared.programId, () =>
        storeFor(prepared.programId).settleCompatibility({
          programId: prepared.programId,
          expectedHead: prepared.expectedHead,
          selector: prepared.selector,
          verdict: prepared.verdict,
          diagnostics: prepared.diagnostics,
        }),
      );
    } catch (error) {
      if (error instanceof ProgramStoreError && error.diagnostic.code === PROGRAM_SAVE_UNSETTLED) {
        return Object.freeze({
          kind: "unsettled" as const,
          selector: prepared.selector,
          diagnostic: error.diagnostic,
        });
      }
      throw error;
    } finally {
      changed(prepared.programId);
    }
  }

  /**
   * Each host-held preparation with its admission's canonical NF and whether assembly took the
   * covered fast path (reported on the saved result; not part of the serializable preparation).
   */
  const preparations = new WeakMap<ProgramPreparedSubmissionV1, HeldPreparation>();
  async function prepareSubmission(
    request: ProgramCreateSubmission | ProgramUpdateSubmission,
  ): Promise<ProgramPrepareSubmissionResultV1> {
    const selector = acceptedSelector();
    if (selector === null)
      return basisRefusal("accepted-source-absent", null) as Extract<
        ProgramSubmissionResult,
        { kind: "refused" }
      >;
    const previous =
      "expectedHead" in request ? await storeFor(request.programId).open(request.programId) : null;
    if ("expectedHead" in request && previous === null)
      return missingProgram(request.programId, selector, endedOf(request.programId));
    const catalogClaim = "catalogEvidence" in request ? request.catalogEvidence : undefined;
    if (
      catalogClaim !== undefined &&
      (!("expectedHead" in request) || previous?.head.revisionId !== request.expectedHead)
    ) {
      return {
        ...headRefusal(
          "stale-head",
          request.programId,
          previous?.head.revisionId ?? null,
          selector,
        ),
        currentHead: previous?.head.revisionId ?? null,
      };
    }
    const catalogInput: ProgramCatalogInputV1 | undefined =
      catalogClaim === undefined
        ? undefined
        : {
            claim: catalogClaim,
            previousRevisionId: previous!.head.revisionId,
            previousFiles: previous!.head.material.modules.map(({ path, source }) => ({
              path,
              source,
            })),
          };
    const inherited = previous?.head.material.programProfile ?? null;
    const programProfile = Object.hasOwn(request, "programProfile")
      ? (request.programProfile ?? null)
      : inherited;
    // Auto-reprint prints what this save changes; a module it leaves alone keeps its stored text.
    const stored = new Map(
      previous?.head.material.modules.map((module) => [module.path, module.source] as const),
    );
    const reprint =
      ports.autoReprint !== true
        ? undefined
        : new Set(
            request.files
              .filter((file) => stored.get(file.path) !== file.source)
              .map((file) => file.path),
          );
    const assembled = await assembleAt(
      request.programId,
      request.files,
      selector,
      exactHistory,
      programProfile,
      "covered" in request ? request.covered : undefined,
      null,
      catalogInput === undefined ? undefined : { input: catalogInput },
      "expectedHead" in request ? predecessorOf(request.programId) : undefined,
      reprint,
    );
    if ("unavailable" in assembled) return assembled.unavailable;
    if (!assembled.ok)
      return Object.freeze({ kind: "refused", selector, diagnostics: assembled.diagnostics });
    const markerDiagnostics = verifyCatalogInstanceMarkersV1(
      assembled.basis.paths.map((path) => assembled.basis.modules.get(path)!.file),
    );
    if (markerDiagnostics.length > 0)
      return Object.freeze({ kind: "refused", selector, diagnostics: markerDiagnostics });
    let attachment: ProgramAttachmentV1 | null = null;
    const declared = Object.hasOwn(request, "attachment")
      ? (request.attachment ?? null)
      : undefined;
    if (
      declared !== null &&
      (declared !== undefined || previous?.head.material.attachment !== undefined)
    ) {
      const occurrence = await loadExact(selector);
      if (occurrence.kind !== "loaded")
        return Object.freeze({
          kind: "refused",
          selector,
          diagnostics: acceptedLoadDiagnostics(occurrence),
        });
      const attached = await attachmentFor(
        request.programId,
        assembled.material.modules,
        occurrence.value,
        declared,
        previous?.head ?? null,
      );
      if ("unavailable" in attached)
        return Object.freeze({ kind: "refused", selector, diagnostics: attached.unavailable });
      if ("refused" in attached)
        return Object.freeze({ kind: "refused", selector, diagnostics: attached.refused });
      attachment = attached.attachment;
    }
    const expectedHead = "expectedHead" in request ? request.expectedHead : null;
    // A save request names no owner: a create's was decided at its mint, an update's is the pointer's.
    const owner =
      previous === null ? ports.ids.ownerOf(request.programId) : (previous.ownerUserId ?? null);
    const ephemeral = "persistence" in request && request.persistence === "ephemeral";
    return Object.freeze({
      kind: "prepared",
      prepared: qualifiedPreparation(
        request.programId,
        expectedHead,
        owner,
        selector,
        withAttachment(assembled.material, attachment),
        assembled,
        assembled.fastPath,
        ephemeral,
      ),
    });
  }
  /**
   * The attachment a new revision at `to` records:
   * - a declaration derives its contract at `to`, whose roster it must name;
   * - `undefined` inherits the head's operations, only their anchors requalified forward from the
   *   head's `admittedAgainst` to `to`, and derives their dependencies again from `modules` at `to`
   *   (unchanged base and modules keep the head's contract);
   * - `null` records none.
   * With hooks off at `to`, an author's save that keeps or declares operations refuses KST_ATTACHMENT_REFUSED_HOOKS_OFF
   * `hooks-off`; a configuration `successor` carries the head's contract through correspondence.
   * A user refusal is `refused`; missing support or correspondence is `unavailable` (KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE).
   */
  async function attachmentFor(
    programId: ProgramId,
    modules: readonly { readonly path: string; readonly source: string }[],
    to: AcceptedProjectRevisionV3,
    declaration: ProgramAttachmentDeclarationV1 | null | undefined,
    head: ProgramRevisionRecord<ProgramMaterialV1> | null,
    successor = false,
  ): Promise<
    | { readonly attachment: ProgramAttachmentV1 | null }
    | { readonly refused: readonly ProgramDiagnostic[] }
    | { readonly unavailable: readonly ProgramDiagnostic[] }
  > {
    if (declaration === null) return { attachment: null };
    const unavailable = (reason: string) => ({
      unavailable: Object.freeze([requalificationFaultDiagnosticV1(reason, programId)]),
    });
    const inherited = declaration === undefined ? head?.material.attachment : undefined;
    if (declaration === undefined && inherited === undefined) return { attachment: null };
    if (to.admissionConfiguration.attachmentHooks !== true) {
      // Hooks off at `to`: no support exists to derive against. A configuration successor (the
      // setting turned off) carries the head's contract through correspondence alone; the
      // coordinator holds the entry suspended (`setting-off`) and requalifies before it runs.
      // An author's save is a user condition: enable the setting, or save with `attachment: null`.
      if (!successor || inherited === undefined) {
        return {
          refused: Object.freeze([
            attachmentRequestRefusalV1(
              "hooks-off",
              programId,
              { setting: "execution.attachmentHooks", alternative: "attachment-null" },
              "attachment hooks are off at the save base; ask the user to enable execution.attachmentHooks, or save with attachment: null",
            ),
          ]),
        };
      }
      if (ports.attachments === undefined) return unavailable("support-unavailable");
      const from = await loadExact(head!.admittedAgainst);
      if (from.kind !== "loaded") return unavailable("basis-unavailable");
      const carried = await carryAttachmentContractV1(ports.attachments, {
        contract: inherited.contract,
        from: from.value,
        to,
      });
      if (carried.kind === "unavailable") return unavailable(carried.reason);
      if (carried.kind === "disconnected")
        return { refused: Object.freeze([disconnectedRefusalV1(programId, to, carried.reason)]) };
      if (carried.kind === "suspended") {
        return {
          refused: Object.freeze([
            attachmentRequestRefusalV1(
              "inherited-operations-stale",
              programId,
              JSON.parse(JSON.stringify({ reasons: carried.reasons.slice(0, 32) })),
            ),
          ]),
        };
      }
      return { attachment: Object.freeze({ contract: carried.contract }) };
    }
    if (declaration === undefined) {
      if (inherited === undefined) return { attachment: null };
      const sameBase = sameSelector(head!.admittedAgainst, to);
      // Same base and same entry sources derive the same contract.
      const sources = (rows: readonly { readonly path: string; readonly source: string }[]) =>
        canonicalJson(rows.map(({ path, source }) => ({ path, source })));
      if (sameBase && sources(modules) === sources(head!.material.modules)) {
        return { attachment: inherited };
      }
      if (ports.attachments === undefined) return unavailable("support-unavailable");
      // Only the head's anchors move forward to `to`: the dependencies are derived again from the
      // new entry bodies there (KST_ATTACHMENT_SCOPE_BINDING_INVALID for a member `to` lacks), so neither a changed entry's new
      // uses nor its predecessor's dropped or renamed bindings decide the save.
      let operations = inherited.contract.operations;
      if (!sameBase) {
        const from = await loadExact(head!.admittedAgainst);
        if (from.kind !== "loaded") return unavailable("basis-unavailable");
        const anchors = Object.freeze({
          ...inherited.contract,
          bindings: Object.freeze([]),
          operations: Object.freeze(
            inherited.contract.operations.map((operation) =>
              Object.freeze({ ...operation, dependencies: Object.freeze([]) }),
            ),
          ),
        });
        const forward = await requalifyAttachmentContractV1(ports.attachments, {
          programId,
          contract: anchors,
          from: from.value,
          to,
        });
        if (forward.kind === "unavailable") return unavailable(forward.reason);
        if (forward.kind === "disconnected")
          return { refused: Object.freeze([disconnectedRefusalV1(programId, to, forward.reason)]) };
        if (forward.kind === "suspended") {
          return {
            refused: Object.freeze([
              attachmentRequestRefusalV1(
                "inherited-operations-stale",
                programId,
                JSON.parse(JSON.stringify({ reasons: forward.reasons.slice(0, 32) })),
              ),
            ]),
          };
        }
        operations = forward.contract.operations;
      }
      const support = attachmentSupportOf(ports.attachments, to);
      if (support === undefined) return unavailable("support-unavailable");
      const derived = deriveAttachmentContractAtV1({
        modules,
        support,
        operations: operations.map((operation) => {
          const common = {
            operationId: operation.operationId,
            priority: operation.priority,
            anchor: operation.anchor,
            entry: operation.entry,
          };
          return operation.kind === "replace-handler"
            ? { ...common, kind: operation.kind, event: operation.event }
            : { ...common, kind: operation.kind };
        }),
      });
      if (derived.kind === "refused")
        return { refused: contractRefusalDiagnosticsV1(derived.refusals) };
      return { attachment: Object.freeze({ contract: derived.contract }) };
    }
    let owned: ProgramAttachmentDeclarationV1;
    try {
      owned = ownProgramAttachmentDeclarationV1(
        declaration,
        new Set(modules.map((module) => module.path)),
      );
    } catch (error) {
      return {
        refused: Object.freeze([
          attachmentRequestRefusalV1(
            "malformed-operations",
            programId,
            {},
            error instanceof Error ? error.message : String(error),
          ),
        ]),
      };
    }
    if (owned.rosterId !== to.authoredSites.rosterId) {
      return {
        refused: Object.freeze([
          attachmentRequestRefusalV1("stale-roster", programId, {
            expected: to.authoredSites.rosterId,
            actual: owned.rosterId,
          }),
        ]),
      };
    }
    const support =
      ports.attachments === undefined ? undefined : attachmentSupportOf(ports.attachments, to);
    if (support === undefined) return unavailable("support-unavailable");
    const derived = deriveAttachmentContractAtV1({
      modules,
      operations: owned.operations,
      support,
    });
    if (derived.kind === "refused")
      return { refused: contractRefusalDiagnosticsV1(derived.refusals) };
    return { attachment: Object.freeze({ contract: derived.contract }) };
  }

  function withAttachment(
    material: ProgramMaterialV1,
    attachment: ProgramAttachmentV1 | null,
  ): ProgramMaterialV1 {
    return attachment === null ? material : Object.freeze({ ...material, attachment });
  }

  function qualifiedPreparation(
    programId: ProgramId,
    expectedHead: ProgramRevisionId | null,
    owner: string | null,
    selector: AcceptedProjectRevisionSelectorV2,
    value: ProgramMaterialV1,
    assembled: Extract<ProgramAssemblyResult, { readonly ok: true }>,
    fastPath: boolean,
    ephemeral = false,
  ): ProgramPreparedSubmissionV1 {
    const material = ownProgramMaterialV1(value);
    const scope: ProgramScope = owner === null ? "project" : "user";
    // Memory stores share the durable store's projectId, so the ID is the same in either store.
    const prepared: ProgramPreparedSubmissionV1 = Object.freeze({
      programId,
      expectedHead,
      ...(ephemeral && expectedHead === null ? { persistence: "ephemeral" as const } : {}),
      scope,
      ...(owner === null ? {} : { ownerUserId: owner }),
      selector,
      material,
    });
    // The assembly's one cold preparation per projection is what the store records.
    // The attachment contract is derived after assembly, so the basis takes the saved material:
    // a retained basis describes its revision exactly (activation drift checks compare them).
    const basis =
      value === assembled.material
        ? assembled.basis
        : Object.freeze({ ...assembled.basis, material });
    preparations.set(prepared, {
      basis,
      fastPath,
      interpreted: Object.freeze({
        client: Object.freeze({
          ...issuedRecordOfPreparedV1(assembled.prepared.client),
          record: assembled.prepared.client.record,
        }),
        server: Object.freeze({
          ...issuedRecordOfPreparedV1(assembled.prepared.server),
          record: assembled.prepared.server.record,
        }),
      }),
    });
    workMark("project-service.program-prepared", { programId, fastPath });
    return prepared;
  }
  /**
   * Every write holds the program's registry lock (`ids.exclusive`) from choosing its store through
   * the store write, as a save does. An update settles into the store holding the program
   * when it runs, so an edit prepared while the program was ephemeral lands durably once it is
   * saved, and a save never copies the chain while a write to the memory store is in flight. A
   * create (`expectedHead` null) holds the lock from its check through the store's create:
   * - ephemeral: only into the memory store of a live program (the owning program's own first
   *   settlement); an ended one reports KST_PROGRAM_ENDED, a saved one KST_PROGRAM_HEAD_CONFLICT `exists`;
   * - durable: the registry check applies only without a durable head (with one, the store refuses
   *   `exists`); a live ephemeral program refuses KST_PROGRAM_HEAD_CONFLICT `exists` with its settled head.
   */
  /** `by` is `requalification` only for requalification writing the head's successor. */
  async function savePrepared(
    prepared: ProgramPreparedSubmissionV1,
    by?: "requalification" | SourceInvocationKeyV1,
  ): Promise<ProgramSubmissionResult> {
    const held = preparations.get(prepared);
    if (held === undefined)
      throw new TypeError("Program save requires this service's host-held preparation");
    const ids = ports.ids;
    const programId = prepared.programId;
    if (prepared.expectedHead !== null) {
      return ids.exclusive(programId, () =>
        savePreparedNow(prepared, held, storeFor(programId), by),
      );
    }
    const refuse = (diagnostic: ProgramDiagnostic, currentHead?: ProgramRevisionId | null) => {
      changed(programId);
      return Object.freeze({
        kind: "refused" as const,
        selector: prepared.selector,
        diagnostics: Object.freeze([diagnostic]),
        ...(currentHead === undefined ? {} : { currentHead }),
      });
    };
    return ids.exclusive(programId, async () => {
      const live = ids.live(programId);
      const settledHead = live
        ? ((await memoryOf(programId).open(programId))?.head.revisionId ?? null)
        : null;
      if (prepared.persistence === "ephemeral") {
        if (live) return savePreparedNow(prepared, held, memoryOf(programId), by);
        const durable = await ports.store.open(programId);
        if (durable !== null) {
          return refuse(
            Object.freeze({
              code: "KST_PROGRAM_HEAD_CONFLICT",
              fault: "user" as const,
              message: `Program ${programId} is saved; update it instead of creating it`,
              repair: Object.freeze({
                id: "refresh-program-head",
                params: Object.freeze({
                  reason: "exists",
                  programId,
                  currentHead: durable.head.revisionId,
                }),
              }),
            }),
            durable.head.revisionId,
          );
        }
        const ended = endedOf(programId);
        if (ended === null)
          throw new TypeError(`Program ${programId} has no live ephemeral program to settle into`);
        return refuse(ended);
      }
      const refusal = ids.createRefusal(programId, settledHead) as ProgramDiagnostic | null;
      if (refusal !== null && (await ports.store.open(programId)) === null) {
        return live ? refuse(refusal, settledHead) : refuse(refusal);
      }
      return savePreparedNow(prepared, held, ports.store, by);
    });
  }
  async function savePreparedNow(
    prepared: ProgramPreparedSubmissionV1,
    { basis, fastPath, interpreted }: HeldPreparation,
    store: ProgramStore<ProgramMaterialV1>,
    by?: "requalification" | SourceInvocationKeyV1,
  ): Promise<ProgramSubmissionResult> {
    const invocation = typeof by === "object" ? { invocation: by } : {};
    try {
      const result =
        prepared.expectedHead === null
          ? await store.create({
              programId: prepared.programId,
              scope: prepared.scope,
              ...(prepared.ownerUserId === undefined ? {} : { ownerUserId: prepared.ownerUserId }),
              material: prepared.material,
              selector: prepared.selector,
              compatibility: QUALIFIED,
              interpreted,
              ...invocation,
              ...(ports.ids.nameFor(prepared.programId) === null
                ? {}
                : { name: ports.ids.nameFor(prepared.programId)! }),
            })
          : await store.update({
              programId: prepared.programId,
              expectedHead: prepared.expectedHead,
              material: prepared.material,
              selector: prepared.selector,
              compatibility: QUALIFIED,
              interpreted,
              ...(by === "requalification" ? { origin: by } : invocation),
            });
      // The program ended while the write ran: it settled into the dropped store, so it
      // reports KST_PROGRAM_ENDED, retains nothing and clears nothing.
      if (dropped(prepared.programId, store))
        return droppedRefusal(prepared.programId, prepared.selector);
      if (result.kind === "refused" && result.reason === "missing") {
        // The program ended (or was never there) between preparation and save.
        const ended = endedOf(prepared.programId);
        if (ended !== null)
          return Object.freeze({
            kind: "refused" as const,
            selector: prepared.selector,
            diagnostics: Object.freeze([ended]),
          });
      }
      if (result.kind === "saved") {
        // The store's pointer has settled; ephemeral edits settle only their in-memory head.
        workMark("project-service.program-settled", {
          programId: prepared.programId,
          revisionId: result.revision.revisionId,
          persistence: store === ports.store ? "durable" : "ephemeral",
          resumed: result.resumed,
          isHead: result.isHead,
        });
      }
      if (result.kind === "saved" && result.isHead) {
        // The saved head's basis replaces the program's; its NF answers `retainedNf`.
        bases.commit(prepared.programId, result.revision.revisionId, basis);
        retainBasis(result.revision, prepared.selector, basis);
        await clearSuspension(prepared.programId);
      }
      return settled(prepared.selector, result, fastPath);
    } catch (error) {
      if (dropped(prepared.programId, store))
        return droppedRefusal(prepared.programId, prepared.selector);
      if (error instanceof ProgramStoreError && error.diagnostic.code === PROGRAM_SAVE_UNSETTLED) {
        return Object.freeze({
          kind: "unsettled",
          selector: prepared.selector,
          diagnostic: error.diagnostic,
        });
      }
      throw error;
    } finally {
      changed(prepared.programId);
    }
  }

  // ---- saving an ephemeral program ----

  /** Completed saves in this process: a retry naming the same expected head gets the original result. */
  const saves = new Map<
    ProgramId,
    {
      readonly expectedHead: ProgramRevisionId;
      readonly result: ProgramSubmissionResult;
    }
  >();
  /** Saves whose pointer write stayed uncertain, by the head they named; resolved before anything else. */
  const uncertain = new Map<ProgramId, ProgramRevisionId>();

  function saveRefused(
    reason: "already-durable" | "incompatible",
    programId: ProgramId,
    settledHead: ProgramRevisionId,
    selector: AcceptedProjectRevisionSelectorV2 | null,
    detail: readonly ProgramDiagnostic[] = [],
  ): ProgramSubmissionResult {
    const message =
      reason === "already-durable"
        ? `Program ${programId} is already saved; there is nothing to save`
        : reason === "incompatible" && isSuccessorRequired(detail)
          ? `Program ${programId} head ${settledHead} runs against the durable source only through a qualified ` +
            "successor, which its next activation writes; activate the program, then save naming that successor"
          : `Program ${programId} head ${settledHead} does not qualify against the durable source; repair it, then save`;
    return Object.freeze({
      kind: "refused" as const,
      selector,
      diagnostics: Object.freeze([
        Object.freeze({
          code: "KST_PROGRAM_SAVE_REFUSED",
          fault: "user" as const,
          message,
          repair: Object.freeze({
            id: "resolve-program-save",
            params: Object.freeze({ reason, programId, settledHead }),
          }),
        }),
        ...detail,
      ]),
    });
  }

  function headDiagnostic(
    reason: "missing" | "stale-head",
    programId: ProgramId,
    currentHead: ProgramRevisionId | null,
    selector: AcceptedProjectRevisionSelectorV2 | null,
  ): ProgramSubmissionResult {
    return Object.freeze({ ...headRefusal(reason, programId, currentHead, selector), currentHead });
  }

  /**
   * The pointer committed: move the authoring state, then drop the lifetime record without ending
   * the program, and its memory store. Retained NF stays: the chain keeps its IDs and selectors.
   */
  async function transition(programId: ProgramId, move: () => Promise<void>): Promise<void> {
    try {
      await move();
    } finally {
      ports.ids.saved(programId);
      memory.delete(programId);
      changed(programId, "persistence");
    }
  }

  /** Adopt the chain; an unknown outcome is resolved from the durable store before answering. */
  async function adopt(
    programId: ProgramId,
    request: Parameters<ProgramStore<ProgramMaterialV1>["adopt"]>[0],
  ): Promise<ProgramSaveResult<ProgramMaterialV1> | "not-committed" | ProgramStoreError> {
    const owner = ports.ids.ownerOf(programId);
    const owned = owner === null ? request : { ...request, ownerUserId: owner };
    // Copy every record the memory store holds, not only those the chain names: a draft fill or a
    // held plan names records the chain does not, and the memory store is dropped after the save.
    const held = memory.get(programId);
    const digests = held?.catalogRecordDigests() ?? [];
    if (digests.length > 0) {
      const records = await held!.readCatalogRecords(digests);
      await ports.store.writeCatalogRecords([...records.values()].map(catalogRecordRowV1));
    }
    try {
      return await ports.store.adopt({
        ...owned,
        ...(ports.ids.nameFor(programId) === null ? {} : { name: ports.ids.nameFor(programId)! }),
      });
    } catch (error) {
      if (!(error instanceof ProgramStoreError) || error.diagnostic.code !== PROGRAM_SAVE_UNSETTLED)
        throw error;
      if (error.diagnostic.repair.params.outcome === "not-committed") return "not-committed";
      let durable: Program<ProgramMaterialV1> | null;
      try {
        durable = await ports.store.open(programId);
      } catch {
        return error;
      }
      if (durable === null) return "not-committed";
      // Committed: repeating the adoption resumes it and confirms what the failed attempt left.
      try {
        return await ports.store.adopt({
          ...owned,
          ...(ports.ids.nameFor(programId) === null ? {} : { name: ports.ids.nameFor(programId)! }),
        });
      } catch (again) {
        if (again instanceof ProgramStoreError && again.diagnostic.code === PROGRAM_SAVE_UNSETTLED)
          return again;
        throw again;
      }
    }
  }

  /**
   * A live program whose pointer an earlier uncertain save committed: write what the memory store
   * settled since (an advance from the committed head) and finish that save. Null when no pointer
   * exists. Memoizes the result for the head that save named. A save reaches it only when nothing
   * settled since; an end's `settleSave` also after an advance, which it keeps rather than drops.
   */
  async function completeCommitted(
    programId: ProgramId,
    move: () => Promise<void>,
  ): Promise<ProgramSubmissionResult | null> {
    if ((await ports.store.open(programId)) === null) return null;
    const store = memoryOf(programId);
    const chain = (await store.history(programId)) ?? [];
    const head = chain[0];
    if (head === undefined)
      throw new TypeError(`Program ${programId} has a durable head but no settled chain`);
    const admission = await store.compatibilityFor({
      programId,
      revisionId: head.revisionId,
      selector: head.admittedAgainst,
    });
    if (admission === null)
      throw new TypeError(`Program ${programId} head has no admission compatibility`);
    const result = await adopt(programId, {
      programId,
      chain,
      compatibility: [
        {
          selector: admission.selector,
          verdict: admission.verdict,
          diagnostics: admission.diagnostics,
        },
      ],
      interpreted: (revision) => store.interpreted({ programId, revisionId: revision.revisionId }),
      catalogRecords: (digests) => store.readCatalogRecords(digests),
    });
    if (result instanceof ProgramStoreError) throw result;
    if (result === "not-committed" || result.kind === "refused") {
      throw new TypeError(`Program ${programId} durable head does not continue its unsaved chain`);
    }
    await transition(programId, move);
    const named = uncertain.get(programId);
    uncertain.delete(programId);
    if (named !== undefined) {
      const revision = chain.find((row) => row.revisionId === named) ?? head;
      saves.set(programId, {
        expectedHead: named,
        result: Object.freeze({
          ...settled(admission.selector, result, false),
          revision,
          isHead: revision.revisionId === head.revisionId,
          resumed: true,
        }),
      });
    }
    return settled(admission.selector, result, false);
  }

  /** Requalify the live head against the durable selector, then commit its chain. */
  async function saveLive(
    programId: ProgramId,
    expectedHead: ProgramRevisionId,
    move: () => Promise<void>,
  ): Promise<ProgramSubmissionResult> {
    const store = memoryOf(programId);
    const program = await store.open(programId);
    const selector = acceptedSelector();
    if (program === null) return headDiagnostic("missing", programId, null, selector);
    const head = program.head;
    if (head.revisionId !== expectedHead)
      return headDiagnostic("stale-head", programId, head.revisionId, selector);
    if (selector === null) return basisRefusal("accepted-source-absent", null);
    // A suspended head refuses; its unsaved source stays.
    const suspension = await store.suspensionFor(programId);
    if (suspension !== null && suspension.revisionId === head.revisionId) {
      return saveRefused("incompatible", programId, expectedHead, selector, suspension.diagnostics);
    }
    let diagnostics: readonly ProgramDiagnostic[];
    const recorded = await store.compatibilityFor({
      programId,
      revisionId: head.revisionId,
      selector,
    });
    if (recorded !== null) diagnostics = recorded.diagnostics;
    else {
      let occurrence: LoadAttempt;
      try {
        occurrence = await loadExact(selector);
      } catch (error) {
        if (error instanceof SubmissionBasisFault) return basisRefusal(error.reason, selector);
        throw error;
      }
      if (occurrence.kind !== "loaded")
        return Object.freeze({
          kind: "refused" as const,
          selector,
          diagnostics: acceptedLoadDiagnostics(occurrence),
        });
      const prepared = await prepareRequalification({ programId, occurrence });
      if (prepared.kind === "refused")
        return Object.freeze({
          kind: "refused" as const,
          selector,
          diagnostics: prepared.diagnostics,
        });
      const successor = successors.get(prepared.prepared);
      // The head itself does not run at the durable selector: its successor, written at the
      // program's next activation, is what a later save names.
      diagnostics =
        successor === undefined
          ? prepared.prepared.diagnostics
          : Object.freeze([successorRequired(head.material, successor.material)]);
    }
    if (diagnostics.length > 0)
      return saveRefused("incompatible", programId, expectedHead, selector, diagnostics);
    const chain = (await store.history(programId))!;
    // The head's admission record too, so a retry after a restart finds its verdict.
    const admission = await store.compatibilityFor({
      programId,
      revisionId: head.revisionId,
      selector: head.admittedAgainst,
    });
    const compatibility = [
      ...(admission === null || sameSelector(admission.selector, selector)
        ? []
        : [
            {
              selector: admission.selector,
              verdict: admission.verdict,
              diagnostics: admission.diagnostics,
            },
          ]),
      { selector, verdict: "qualified" as const, diagnostics: Object.freeze([]) },
    ];
    // The memory store's recorded units and catalog records are written before each revision.
    const result = await adopt(programId, {
      programId,
      chain,
      compatibility,
      interpreted: (revision) => store.interpreted({ programId, revisionId: revision.revisionId }),
      catalogRecords: (digests) => store.readCatalogRecords(digests),
    });
    // The durable write definitely did not commit: a store fault, retried as a save.
    if (result === "not-committed")
      return Object.freeze({
        kind: "refused" as const,
        selector,
        diagnostics: Object.freeze([
          Object.freeze({
            code: "KST_PROGRAM_SAVE_UNSETTLED",
            fault: "system" as const,
            message: `Program ${programId} was not saved: the durable write failed; its unsaved source remains`,
            repair: Object.freeze({
              id: "retry-program-save",
              params: Object.freeze({ outcome: "not-committed", programId }),
            }),
          }),
        ]),
      });
    if (result instanceof ProgramStoreError) {
      uncertain.set(programId, expectedHead);
      return Object.freeze({
        kind: "unsettled" as const,
        selector,
        diagnostic: result.diagnostic as Extract<
          ProgramStoreDiagnostic,
          { readonly code: typeof PROGRAM_SAVE_UNSETTLED }
        >,
      });
    }
    if (result.kind === "refused") return settled(selector, result, false);
    await transition(programId, move);
    uncertain.delete(programId);
    const answer = settled(selector, result, false);
    saves.set(programId, { expectedHead, result: answer });
    return answer;
  }

  /** A program that is not live: a retry of its own save, a durable program, or an ended one. */
  async function savedAnswer(
    programId: ProgramId,
    expectedHead: ProgramRevisionId,
  ): Promise<ProgramSubmissionResult> {
    const selector = acceptedSelector();
    // Saved in this process: only that save's retry is answered saved; a later head was an edit.
    const memo = saves.get(programId);
    if (memo !== undefined)
      return memo.expectedHead === expectedHead
        ? memo.result
        : saveRefused("already-durable", programId, expectedHead, selector);
    const durable = await ports.store.open(programId);
    if (durable === null) {
      const ended = endedOf(programId);
      return ended === null
        ? headDiagnostic("missing", programId, null, selector)
        : Object.freeze({
            kind: "refused" as const,
            selector,
            diagnostics: Object.freeze([ended]),
          });
    }
    const head = durable.head;
    // After a restart (or an earlier process's save): the ephemeral program is durable at that head.
    if (head.revisionId !== expectedHead || !ports.ids.ephemeral(programId)) {
      return saveRefused("already-durable", programId, expectedHead, selector);
    }
    const compatibility =
      (selector === null
        ? null
        : await ports.store.compatibilityFor({
            programId,
            revisionId: head.revisionId,
            selector,
          })) ??
      (await ports.store.compatibilityFor({
        programId,
        revisionId: head.revisionId,
        selector: head.admittedAgainst,
      }));
    if (compatibility === null) {
      throw new ProgramStoreError(
        Object.freeze({
          code: PROGRAM_STORE_FAULT,
          fault: "system" as const,
          message: `Program ${programId} saved head has no compatibility record`,
          repair: Object.freeze({
            id: "report-system-fault" as const,
            params: Object.freeze({
              reason: "missing-record" as const,
              record: "compatibility" as const,
            }),
          }),
        }),
      );
    }
    return Object.freeze({
      kind: "saved" as const,
      selector: compatibility.selector,
      revision: head,
      isHead: true,
      head: head.revisionId,
      compatibility,
      resumed: true,
      fastPath: false,
    });
  }

  async function saveEphemeral(
    request: {
      readonly programId: ProgramId;
      readonly expectedHead: ProgramRevisionId;
    },
    move: () => Promise<void>,
  ): Promise<ProgramSubmissionResult> {
    const { programId, expectedHead } = request;
    return ports.ids.exclusive(programId, async () => {
      if (!ports.ids.live(programId)) return savedAnswer(programId, expectedHead);
      if (uncertain.has(programId)) {
        // An earlier uncertain save may have committed. When its pointer names the live head, that
        // save's checks passed: finish it and answer from it. When the live program advanced past
        // it, the new head is unchecked: `saveLive` runs a fresh save's checks and `adopt` advances
        // the pointer.
        const durable = await ports.store.open(programId);
        if (durable === null) uncertain.delete(programId);
        else if (
          (await memoryOf(programId).open(programId))?.head.revisionId === durable.head.revisionId
        ) {
          await completeCommitted(programId, move);
          return savedAnswer(programId, expectedHead);
        }
      }
      return saveLive(programId, expectedHead, move);
    });
  }

  async function settleSave(programId: ProgramId, move: () => Promise<void>): Promise<void> {
    await ports.ids.exclusive(programId, async () => {
      if (!uncertain.has(programId)) return;
      if (!ports.ids.live(programId) || (await completeCommitted(programId, move)) === null)
        uncertain.delete(programId);
    });
  }

  /**
   * Retained NF, one entry per program: the revision last saved as its head or last requested.
   * NF operations and fills start from the head, so older entries would only hold memory.
   */
  const retained = new Map<
    ProgramId,
    {
      readonly value: () => ProgramRetainedNfV1;
      readonly revisionId: ProgramRevisionId;
      readonly selector: AcceptedProjectRevisionSelectorV2;
      readonly admittedAgainst: AcceptedProjectRevisionSelectorV2;
    }
  >();
  function retain(
    value: ProgramRetainedNfV1,
    record: ProgramRevisionRecord<ProgramMaterialV1>,
  ): ProgramRetainedNfV1 {
    const frozen = Object.freeze({ ...value, normalized: freezeNormProject(value.normalized) });
    retained.set(frozen.programId, {
      value: () => frozen,
      revisionId: frozen.revisionId,
      selector: frozen.selector,
      admittedAgainst: record.admittedAgainst,
    });
    return frozen;
  }
  /** A saved head's NF is its basis's (built on first read): no normalization. */
  function retainBasis(
    record: ProgramRevisionRecord<ProgramMaterialV1>,
    selector: AcceptedProjectRevisionSelectorV2,
    basis: ProgramBasisV1,
  ): void {
    let value: ProgramRetainedNfV1 | undefined;
    retained.set(record.programId, {
      revisionId: record.revisionId,
      selector,
      admittedAgainst: record.admittedAgainst,
      value: () =>
        (value ??= Object.freeze({
          programId: record.programId,
          revisionId: record.revisionId,
          selector,
          modules: record.material.modules,
          normalized: freezeNormProject(programNormV1(basis)),
        })),
    });
  }

  /**
   * Retained NF of exactly (revision, selector), without normalizing: the program's retained entry,
   * else a retained basis (the head's, or an activation's) of that revision at that selector. Every
   * such basis reproduced the revision's material, so its module ids are the saved ones.
   */
  function heldNf(
    request: Parameters<ProgramService["heldNf"]>[0],
  ): ProgramRetainedNfV1 | undefined {
    const { programId, revisionId, selector } = request;
    const entry = retained.get(programId);
    // Program end drops the entry and the bases, so only a live or durable program's NF is held.
    if (
      entry !== undefined &&
      entry.revisionId === revisionId &&
      sameSelector(entry.selector, selector)
    )
      return entry.value();
    const basis = bases.at(programId, revisionId, selector);
    if (basis === undefined) return undefined;
    return Object.freeze({
      programId,
      revisionId,
      selector: selectorOf(selector),
      modules: basis.material.modules,
      normalized: freezeNormProject(programNormV1(basis)),
    });
  }

  async function retainedNf(
    request: Parameters<ProgramService["retainedNf"]>[0],
  ): Promise<ProgramRetainedNfResultV1> {
    const { programId, revisionId } = request;
    const entry = retained.get(programId);
    // Program end drops the entry, so only a live or durable program's NF is retained.
    if (
      entry !== undefined &&
      entry.revisionId === revisionId &&
      sameSelector(entry.selector, request.selector ?? entry.admittedAgainst)
    ) {
      return Object.freeze({ kind: "retained" as const, retained: entry.value() });
    }
    const store = storeFor(programId);
    const program = await store.open(programId);
    if (program === null) {
      const ended = endedOf(programId);
      return ended === null
        ? headRefusal("missing", programId, null, request.selector ?? null)
        : Object.freeze({
            kind: "refused" as const,
            selector: request.selector ?? null,
            diagnostics: Object.freeze([ended]),
          });
    }
    const record =
      program.head.revisionId === revisionId
        ? program.head
        : (await store.history(programId))?.find((row) => row.revisionId === revisionId);
    if (record === undefined)
      return headRefusal(
        "stale-head",
        programId,
        program.head.revisionId,
        request.selector ?? null,
      );
    const selector = selectorOf(request.selector ?? record.admittedAgainst);
    let loaded: LoadAttempt;
    try {
      loaded = await loadExact(selector);
    } catch (error) {
      if (!(error instanceof SubmissionBasisFault)) throw error;
      return Object.freeze({
        kind: "refused" as const,
        selector,
        diagnostics: (
          basisRefusal(error.reason, selector) as Extract<
            ProgramSubmissionResult,
            { kind: "refused" }
          >
        ).diagnostics,
      });
    }
    if (loaded.kind !== "loaded")
      return Object.freeze({
        kind: "refused" as const,
        selector,
        diagnostics: acceptedLoadDiagnostics(loaded),
      });
    // A miss (another revision or selector, or after a restart): the shared app basis and the
    // program's modules only, bounded.
    const app = await bases.appAt(loaded);
    if (!app.ok)
      return Object.freeze({
        kind: "refused" as const,
        selector,
        diagnostics: Object.freeze([programCodedErrorDiagnosticV1(app.error)]),
      });
    const normalized = await normalizeProgramAtV1(
      app.app,
      record.material.modules,
      await programCatalogRecordResolverV1(
        store,
        record.material.modules.map((module) => module.source),
      ),
      new Map(record.material.modules.map((module) => [module.path, module.moduleId] as const)),
    );
    if (!normalized.ok)
      return Object.freeze({
        kind: "refused" as const,
        selector,
        diagnostics: normalized.diagnostics,
      });
    // The program ended while its NF was normalized: nothing of it is retained.
    if (dropped(programId, store)) return droppedRefusal(programId, selector);
    const value: ProgramRetainedNfV1 = Object.freeze({
      programId: record.programId,
      revisionId: record.revisionId,
      selector,
      modules: record.material.modules,
      normalized: normalized.normalized,
    });
    return Object.freeze({ kind: "retained" as const, retained: retain(value, record) });
  }

  /**
   * Unsaved program source (a working draft or a create basis) normalized with the current durable
   * application, as submission normalizes it. Nothing is retained.
   */
  async function sourceNf(request: {
    readonly programId: ProgramId;
    readonly modules: readonly ProgramSourceFile[];
  }): Promise<
    | { readonly kind: "retained"; readonly retained: ProgramNfSourceV1 }
    | Extract<ProgramRetainedNfResultV1, { readonly kind: "refused" }>
  > {
    const outside = request.modules.find(
      (module) => !programWritablePathV1(request.programId, module.path),
    );
    if (outside !== undefined)
      throw new TypeError(`unsaved program source names ${outside.path} outside its program`);
    const selector = acceptedSelector();
    if (selector === null) {
      return Object.freeze({
        kind: "refused" as const,
        selector,
        diagnostics: (
          basisRefusal("accepted-source-absent", null) as Extract<
            ProgramSubmissionResult,
            { kind: "refused" }
          >
        ).diagnostics,
      });
    }
    let loaded: LoadAttempt;
    try {
      loaded = await loadExact(selector);
    } catch (error) {
      if (!(error instanceof SubmissionBasisFault)) throw error;
      return Object.freeze({
        kind: "refused" as const,
        selector,
        diagnostics: (
          basisRefusal(error.reason, selector) as Extract<
            ProgramSubmissionResult,
            { kind: "refused" }
          >
        ).diagnostics,
      });
    }
    if (loaded.kind !== "loaded")
      return Object.freeze({
        kind: "refused" as const,
        selector,
        diagnostics: acceptedLoadDiagnostics(loaded),
      });
    const modules = Object.freeze(
      request.modules.map(({ path, source }) => Object.freeze({ path, source })),
    );
    const app = await bases.appAt(loaded);
    if (!app.ok)
      return Object.freeze({
        kind: "refused" as const,
        selector,
        diagnostics: Object.freeze([programCodedErrorDiagnosticV1(app.error)]),
      });
    const normalized = await normalizeProgramAtV1(
      app.app,
      modules,
      await programCatalogRecordResolverV1(
        catalogRecordReadsOf(request.programId),
        modules.map((module) => module.source),
      ),
    );
    if (!normalized.ok)
      return Object.freeze({
        kind: "refused" as const,
        selector,
        diagnostics: normalized.diagnostics,
      });
    return Object.freeze({
      kind: "retained" as const,
      retained: Object.freeze({
        selector,
        modules,
        normalized: freezeNormProject(normalized.normalized),
      }),
    });
  }

  /** Every save of a preparation, so a saved template fill records its qualified project templates. */
  async function savePreparedTracked(
    prepared: ProgramPreparedSubmissionV1,
    invocation?: SourceInvocationKeyV1,
  ): Promise<ProgramSubmissionResult> {
    const result = await savePrepared(prepared, invocation);
    templates.saved(prepared, result);
    return result;
  }
  const writeCatalogRecords = (programId: ProgramId, modules: Iterable<NormNode>) =>
    writeProgramCatalogRecordsV1(storeFor(programId), modules);
  const nfAuthoring = Object.freeze({
    acceptedSelector,
    history: exactHistory,
    open: (programId: ProgramId) => storeFor(programId).open(programId),
    catalogRecordReads: catalogRecordReadsOf,
    ended: endedOf,
    retainedNf,
    prepareSubmission,
    savePrepared: savePreparedTracked,
    ...(ports.autoReprint === true ? { autoReprint: true } : {}),
  });
  const templates = createProgramTemplateFillerV1({
    ...nfAuthoring,
    sourceNf,
    templates: ports.templates,
    writeCatalogRecords,
    programHistory: (programId: ProgramId) => storeFor(programId).history(programId),
  });

  return Object.freeze({
    prepareSubmission,
    retainedNf,
    heldNf,
    fillTemplate: (request: ProgramTemplateFillRequestV1) => templates.fill(request),
    prepareTemplateFill: (request: ProgramTemplateFillRequestV1) => templates.prepare(request),
    fillTemplateSet: (request: ProgramTemplateFillSetRequestV1) => templates.fillSet(request),
    prepareTemplateFillSet: (request: ProgramTemplateFillSetRequestV1) =>
      templates.prepareSet(request),
    applyTemplateFillSet: (request: ProgramTemplateDraftFillSetRequestV1) =>
      templates.applySet(request),
    listTemplates: (request: Parameters<ProgramTemplateFillerV1["list"]>[0]) =>
      templates.list(request),
    readTemplate: (request: Parameters<ProgramTemplateFillerV1["read"]>[0]) =>
      templates.read(request),
    prepareInstanceUpdate: (
      request: Parameters<ProgramTemplateFillerV1["prepareInstanceUpdate"]>[0],
    ) => templates.prepareInstanceUpdate(request),
    prepareBatch: (request: Parameters<ProgramTemplateFillerV1["prepareBatch"]>[0]) =>
      templates.prepareBatch(request),
    templateCatalog: (request: Parameters<ProgramTemplateFillerV1["catalog"]>[0]) =>
      templates.catalog(request),
    writeCatalogRecords,
    libraryTemplates: () => templates.libraryTemplates(),
    programBasisAt,
    clientLibrariesAt,
    catalogRecordReads: catalogRecordReadsOf,
    retention: () => bases.size,
    async close() {
      bases.close();
      retained.clear();
      await templates.close();
    },
    async prepareProgramProfile(request: {
      readonly programId: ProgramId;
      readonly expectedHead: ProgramRevisionId;
      readonly programProfile: InterpreterProfile | null;
    }) {
      const current = await storeFor(request.programId).open(request.programId);
      const selector = acceptedSelector();
      if (selector === null)
        return basisRefusal("accepted-source-absent", null) as Extract<
          ProgramSubmissionResult,
          { kind: "refused" }
        >;
      if (current === null)
        return missingProgram(request.programId, selector, endedOf(request.programId));
      if (current.head.revisionId !== request.expectedHead)
        return {
          kind: "refused" as const,
          selector,
          currentHead: current.head.revisionId,
          diagnostics: [
            {
              code: "KST_PROGRAM_HEAD_CONFLICT",
              fault: "user" as const,
              message: "Program profile expected head is stale",
              repair: {
                id: "refresh-program-head",
                params: {
                  reason: "stale-head",
                  programId: request.programId,
                  currentHead: current.head.revisionId,
                },
              },
            },
          ],
        };
      return prepareSubmission({
        ...request,
        files: current.head.material.modules.map(({ path, source }) => ({ path, source })),
      });
    },
    savePrepared: savePreparedTracked,
    prepareRequalification,
    judgeRevision,
    settleRequalification,
    compatibilityFor: (request: Parameters<ProgramService["compatibilityFor"]>[0]) =>
      storeFor(request.programId).compatibilityFor(request),
    suspensionFor: (programId: ProgramId) => storeFor(programId).suspensionFor(programId),
    async create(submission: ProgramCreateSubmission) {
      const prepared = await prepareSubmission(submission);
      return prepared.kind === "refused" ? prepared : savePrepared(prepared.prepared);
    },
    async update(submission: ProgramUpdateSubmission) {
      const prepared = await prepareSubmission(submission);
      return prepared.kind === "refused" ? prepared : savePrepared(prepared.prepared);
    },
    open: (programId: ProgramId) => storeFor(programId).open(programId),
    persistence: (programId: ProgramId) =>
      ports.ids.live(programId) ? ("ephemeral" as const) : ("durable" as const),
    async ended(programId: ProgramId) {
      const ended = endedOf(programId);
      return ended === null || (await ports.store.open(programId)) !== null ? null : ended;
    },
    async list() {
      // A live program lists its memory head, as `open` reads it, even when an uncertain save
      // already committed a durable head for it; then live programs in ID order.
      const programs = (await ports.store.list()).filter(
        (program) => !ports.ids.live(program.programId),
      );
      for (const programId of [...memory.keys()].sort()) {
        if (!ports.ids.live(programId)) continue;
        const program = await memory.get(programId)!.open(programId);
        if (program !== null) programs.push(program);
      }
      return Object.freeze(programs);
    },
    history: (programId: ProgramId) => storeFor(programId).history(programId),
    chain: (programId: ProgramId) => storeFor(programId).chain(programId),
    revision: (request: Parameters<ProgramService["revision"]>[0]) =>
      storeFor(request.programId).revision(request),
    interpreted: (request: Parameters<ProgramService["interpreted"]>[0]) =>
      storeFor(request.programId).interpreted(request),
    observeChanges(listener: (programId: ProgramId, kind?: "persistence") => void): () => void {
      changeListeners.add(listener);
      return () => {
        changeListeners.delete(listener);
      };
    },
    saveEphemeral,
    saveUncertain: (programId: ProgramId) => uncertain.has(programId),
    settleSave,
    programEnded(programId: ProgramId): void {
      const store = memory.get(programId);
      if (store !== undefined) endedStores.add(store);
      memory.delete(programId);
      retained.delete(programId);
      bases.release(programId);
      changed(programId);
    },
  });
}
