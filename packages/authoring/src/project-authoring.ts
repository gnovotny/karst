/** Project authoring coordinator and Session FIFO binding. */
import { workMark, workTimedAsync } from "@karst/crypto/work";
import {
  certifiedSourceTargetV1,
  encodeCandidateKey,
  sourceCompleteAcceptedTransitionV3,
  type CertifiedSourceTargetV1,
} from "@karst/atlas";
import { nfQueryReadSiteV1 } from "@karst/nf-core";
import { Call, ChainCall } from "@karst/nf-core/nodes";
import { transportTupleArityRefuses, type TransportTupleContract } from "@karst/server-operation";

import { projectStageTimings } from "./project-stage-timings.js";
import { normalizedSourceFileForDerivedV1 } from "./project-derive.js";
import { bindProjectChange, type ProjectChange } from "./project-authoring-contracts.js";
import type {
  AcceptedCommitOverlapV1,
  AcceptedProjectCommitAttemptV2,
  AcceptedProjectHistory,
  AcceptedProjectHistoryWorkReport,
} from "./accepted-project-history/history.js";
import {
  projectStylePublicationObjectLengthsV1,
  projectStylePublicationV1,
  type ProjectStylePublicationWorkV1,
} from "./project-style-publication.js";
import { saveHistoryObjectRefusalV1 } from "./save-history-objects.js";
import { TS_RUNTIME_FATAL_CODES_V1 } from "./project-authoring-wire.js";
import {
  createProjectAdmissionGate,
  type GateAssessmentBasisV1,
  type ProjectAdmissionGate,
} from "./project-admission-gate.js";
import {
  adaptPreparationFailureV1,
  applicationClientOfFactsV1,
  artifactAuthorityIdsOfFactsV1,
  type PreparationAttempt,
  type PreparedRevisionHandoffV1,
  type PrivatePreparationSettlementV1,
  type ProjectPreparationWorkReportV1,
  type ProjectRevisionPreparerCompositionV1,
  type RecoveryOutcome,
} from "./project-revision-preparer-join.js";
import {
  canonicalNativePreparationRequestV1,
  emptyStableCaptureWork,
  observeStableCapture,
  type StableCaptureWork,
} from "./project-revision-preparer.js";
import {
  acceptedAdmissionProofV3,
  decodeProjectOpeningRequestV1,
  decodeResolvedDerivationContextV1,
  encodeAdmissionPolicyBasisV1,
  encodeProjectOpeningRequestV1,
  encodeResolvedDerivationContextV1,
  projectDeliveryIntentV4,
  validateProjectSnapshotV3,
} from "./project-revision-codecs.js";
import {
  encodeFinalProjectHeadRefV2,
  encodeWorkspaceRevisionRefV2,
} from "./project-preparation-foundation.js";
import {
  COLD_REASONS,
  type AcceptedProjectRevisionV3,
  type AdmissionPolicyBasisV1,
  type ColdReason,
  type GateWorkReport,
  type PreparedRevisionV3,
  type ProjectDeliveryIntentV4,
  type ProjectOpeningRequestV1,
  type ProjectSnapshotV3,
  type ProspectiveAcceptedOccurrenceProjectionV2,
  type ResolvedDerivationContextV1,
} from "./project-revision-values.js";
import type { NativeReconciliationRequest, RecoveryBasis } from "./project-authoring-input.js";
import type { FinalAuthoringPolicyAuthorityV1 } from "./authoring-policy.js";
import {
  captureMilestoneAssignmentV1,
  parseRestoreProvenanceV1,
  type LibraryChangeV1,
  type PendingRevisionMetadataV1,
  type RestoreProvenanceV1,
  type RevisionOriginV1,
  type SourceInvocationKeyV1,
  type RevisionMetadataInputV1,
} from "./project-history-metadata.js";
import {
  deriveProjectOperationsV1,
  type ProjectBatchEntryOutcomeV1,
  type ProjectDirectVerdictV1,
  type ProjectOperationsDerivationV1,
  type ProjectOperationsAssessmentV1,
  type ProjectOperationsRequestV1,
  type ProjectOperationsServiceV1,
} from "./project-template-fill.js";
export type { ProjectOperationsServiceV1 } from "./project-template-fill.js";

export type FinalProjectAuthoringRequestV1 = (
  | ProjectOpeningRequestV1
  | import("./project-release-upgrade.js").ProjectReleaseUpgradeRequest
  | import("./project-authoring-input.js").ProjectRelinkRequestV1
  | {
      readonly kind: "project-source";
      readonly change: ProjectChange;
      readonly derivationContext: ResolvedDerivationContextV1;
    }
  | {
      readonly kind: "project-operations";
      readonly fill: ProjectOperationsRequestV1;
      readonly derivationContext: ResolvedDerivationContextV1;
    }
  | (Omit<NativeReconciliationRequest, "acceptedRevision" | "acceptedAuthority"> & {
      readonly kind: "native-reconciliation";
    })
) & {
  readonly metadata?: RevisionMetadataInputV1;
  readonly restoreProvenance?: RestoreProvenanceV1;
  /**
   * A library swap's project upgrade or relink; its revision is titled by
   * these libraries. Other request kinds ignore it.
   */
  readonly libraryChange?: readonly LibraryChangeV1[];
  /**
   * A `project-operations` or `project-source` request of a call session: the call's kept
   * attempt it derives from (`chained-call-preparation.md` §2.4). The assessment does not
   * preempt it and takes its checker candidate (§2.5); it keeps its lease until its owner
   * releases it, and cannot commit. Other request kinds ignore it.
   */
  readonly derivationBasis?: ProjectAuthoringBasisV1;
  /**
   * A call session's step: a candidate only the checker refuses, or the gate after a passing
   * check, is kept as a derivation basis, the refused assessment's `basis`, which its owner keeps
   * or releases.
   */
  readonly keepRefused?: true;
};

/**
 * A refused candidate kept as its call's derivation basis: pending, with its facts and owners but
 * no checker candidate, assessment or occurrence, so it never commits.
 */
export interface ProjectAuthoringRefusedBasisV1 {
  readonly prepared: PreparedRevisionV3;
  /**
   * A candidate only the checker refused: completed as a prepared one (policy facts, bound style,
   * owner outputs), not gate-assessed. Absent for a gate refusal.
   */
  readonly handoff?: PreparedRevisionHandoffV1;
  /**
   * With `handoff`: the checker's refusal rows, as refused (a fallback row for an empty refusal
   * included). A consumer filters each row to KST_TYPE_ERROR and its `repair.params.tsCode`.
   */
  readonly typeErrors?: PreparedRefusalDiagnosticsV1;
  /**
   * With `typeErrors` that are all KST_TYPE_ERROR of a code no run throws on (not in
   * `TS_RUNTIME_FATAL_CODES_V1`), and no query read whose call breaks its arity
   * (`breaksQueryArity`), when the gate allows the candidate or asks: its assessment, as a
   * candidate a preview reads. It is no pending attempt, so `commit` refuses it
   * (`preparation-changed`), as it refuses the basis.
   */
  readonly preview?: ProjectAuthoringCandidateV2;
}

type PreparedRefusalDiagnosticsV1 = Extract<
  import("./project-revision-preparer-join.js").PreparationOutcome,
  { readonly kind: "refused" }
>["diagnostics"];

/** What a call's later preparation can derive from: its last clean candidate or a refused one. */
export type ProjectAuthoringBasisV1 = ProjectAuthoringCandidateV2 | ProjectAuthoringRefusedBasisV1;

export interface ProjectAuthoringCandidateV2 {
  readonly request: import("./project-authoring-input.js").FinalPreparationRequest;
  readonly prepared: PreparedRevisionV3;
  readonly occurrence: ProspectiveAcceptedOccurrenceProjectionV2;
  readonly revisionMetadata: PendingRevisionMetadataV1;
  readonly restoreProvenance?: RestoreProvenanceV1;
  readonly libraryChange?: readonly LibraryChangeV1[];
  /** Private exact-capture proof from the authentic preparation handoff. */
  readonly nativeContent?: import("./project-revision-preparer-join.js").PreparedRevisionHandoffV1["nativeContent"];
  /** Non-blocking successful preparation diagnostics; absent when correspondence is unambiguous. */
  readonly informationalDiagnostics?: NonNullable<
    import("./project-revision-preparer-join.js").PreparedRevisionHandoffV1["authoredSites"]
  >["diagnostics"];
  /** Paths whose candidate bytes differ from the change's own bytes. */
  readonly rewrittenPaths?: PreparedRevisionHandoffV1["rewrittenPaths"];
  readonly gate: Extract<
    import("./project-authoring-proof.js").GateAssessmentAttempt,
    { readonly kind: "allow" | "confirmation-required" }
  >;
  /** Complete work for the initial non-mutating assessment attempt. */
  readonly work: ProjectAuthoringAttemptWorkV2;
}

/** @internal Projection seam for non-blocking successful source diagnostics. */
export function projectAuthoringInformationalDiagnosticsV1(
  handoff: Pick<PreparedRevisionHandoffV1, "authoredSites">,
): ProjectAuthoringCandidateV2["informationalDiagnostics"] {
  const diagnostics = handoff.authoredSites?.diagnostics;
  return diagnostics === undefined || diagnostics.length === 0 ? undefined : diagnostics;
}

export interface ProjectAuthoringHistoryWorkV2 {
  readonly phase: "native-basis" | "occurrence" | "commit" | "preparation-material";
  readonly work: AcceptedProjectHistoryWorkReport;
}

export type ProjectPreparationHistoryWorkScopeV2 = <T>(
  observe: (row: ProjectAuthoringHistoryWorkV2) => void,
  operation: () => Promise<T>,
) => Promise<T>;

interface ProjectAuthoringSettlementWorkV2 {
  readonly outcome: "settled" | "already-settled" | "absent" | "held" | "threw";
  /** An unexpected throw leaves the settlement's work unknown. */
  readonly work: Awaited<ReturnType<PrivatePreparationSettlementV1["settle"]>>["work"] | null;
}

interface ProjectAuthoringNativeInputWorkV2 {
  readonly phase: "initial" | "fifo" | "recovery";
  readonly capture: Readonly<StableCaptureWork>;
  readonly acknowledgedInput: Readonly<StableCaptureWork>;
}

export interface ProjectDeliveryPublicationWorkV2 {
  readonly phase: "client-materialization" | "artifact-collection";
  readonly attemptsStarted: number;
  readonly attemptsCompleted: number;
  readonly artifactCount: number;
  readonly artifactBytes: number;
  readonly partitionNodesVisited: number;
  readonly partitionOwnersVisited: number;
  readonly inputModuleBytes: number;
}

type AssessmentStage =
  | "operations"
  | "request-basis"
  | "history-projection"
  | "gate-assessment"
  | "control-yield";
type AssessmentTimings = ReturnType<typeof projectStageTimings<AssessmentStage>>;

export interface ProjectAuthoringAttemptWorkV2 {
  /** Disjoint assessment stages outside preparation; nested preparation timers are separate. */
  readonly stageDurationsMs?: Readonly<Partial<Record<AssessmentStage, number>>>;
  readonly nativeInput: readonly ProjectAuthoringNativeInputWorkV2[];
  readonly preparation: readonly ProjectPreparationWorkReportV1[];
  readonly history: readonly ProjectAuthoringHistoryWorkV2[];
  readonly gate: readonly GateWorkReport[];
  readonly settlement: readonly ProjectAuthoringSettlementWorkV2[];
  readonly stylePublication: readonly ProjectStylePublicationWorkV1[];
  readonly deliveryPublication: readonly ProjectDeliveryPublicationWorkV2[];
}

export type ProjectAuthoringAssessmentAttemptV2 = (
  | {
      readonly kind: "ready" | "confirmation-required";
      readonly candidate: ProjectAuthoringCandidateV2;
      readonly work: ProjectAuthoringAttemptWorkV2;
    }
  | {
      readonly kind: "unchanged";
      readonly snapshot: ProjectSnapshotV3;
      readonly rewrittenPaths?: PreparedRevisionHandoffV1["rewrittenPaths"];
      /** A batch (`project-operations`) that changes no module: each entry's outcome, when one has a result to report. */
      readonly entries?: readonly ProjectBatchEntryOutcomeV1[];
      readonly work: ProjectAuthoringAttemptWorkV2;
    }
  | {
      readonly kind: "refused";
      readonly assessment: Extract<
        import("./project-authoring-proof.js").GateAssessmentAttempt,
        { readonly kind: "refused" }
      >;
      /** Asked for (`keepRefused`): the candidate kept as a derivation basis. */
      readonly basis?: ProjectAuthoringRefusedBasisV1;
      readonly work: ProjectAuthoringAttemptWorkV2;
    }
  | {
      readonly kind: "refused";
      readonly stage: "preparation";
      readonly diagnostics: readonly unknown[];
      /** A refused batch (`project-operations`): the submitted indexes of the entries the refusal belongs to. */
      readonly entries?: readonly number[];
      /** Asked for (`keepRefused`): the candidate kept as a derivation basis. */
      readonly basis?: ProjectAuthoringRefusedBasisV1;
      readonly work: ProjectAuthoringAttemptWorkV2;
    }
  | {
      readonly kind: "cold-required";
      readonly reason: import("./project-revision-values.js").ColdReason;
      readonly work: ProjectAuthoringAttemptWorkV2;
    }
  | {
      readonly kind: "stale" | "cancelled";
      readonly stage: "basis" | "preparation" | "projection" | "gate";
      readonly repair?: unknown;
      readonly work: ProjectAuthoringAttemptWorkV2;
    }
  | {
      /** Preparation found a stale target (KST_SOURCE_TARGET_STALE). */
      readonly kind: "stale";
      readonly stage: "preparation";
      readonly diagnostics: readonly unknown[];
      readonly work: ProjectAuthoringAttemptWorkV2;
    }
  | {
      readonly kind: "held";
      readonly stage: "basis" | "preparation" | "projection" | "gate" | "settlement";
      readonly diagnostics: readonly unknown[];
      readonly repairs?: readonly unknown[];
      readonly work: ProjectAuthoringAttemptWorkV2;
    }
) & { readonly templateFill?: ProjectOperationsAssessmentV1 };

export interface ProjectAuthoringConfirmationV2 {
  readonly assessmentId: `aa2_b3:${string}`;
  readonly confirmationId: string;
  /**
   * Person-confirmed rules over rows that do not fit the target's shape, stored in
   * the accepted record. They need a confirmation even when the policy allows the change.
   */
  readonly rowRules?: readonly import("@karst/db/shape/misfits").ShapeRowRule[];
  /**
   * The transition's renames, stored in the accepted record. Like row rules they
   * need a confirmation even when the policy allows the change.
   */
  readonly renames?: readonly import("@karst/db/shape/renames").ShapeRename[];
}

type ProjectAuthoringAcceptedCommitAttemptV2 = Omit<
  Extract<AcceptedProjectCommitAttemptV2, { readonly kind: "accepted" }>,
  "work"
> & { readonly work: ProjectAuthoringAttemptWorkV2 };

export type ProjectAuthoringCommitAttemptV2 =
  | ProjectAuthoringAcceptedCommitAttemptV2
  | {
      readonly kind: "cold-required";
      readonly reason: import("./project-revision-values.js").ColdReason;
      readonly work: ProjectAuthoringAttemptWorkV2;
    }
  | {
      readonly kind: "stale" | "cancelled";
      readonly stage: "basis" | "preparation" | "projection" | "gate" | "commit";
      readonly repair?: unknown;
      readonly work: ProjectAuthoringAttemptWorkV2;
    }
  | {
      readonly kind: "held";
      readonly stage:
        | "basis"
        | "preparation"
        | "projection"
        | "gate"
        | "publication"
        | "commit"
        | "settlement";
      readonly diagnostics: readonly unknown[];
      readonly repairs?: readonly unknown[];
      readonly work: ProjectAuthoringAttemptWorkV2;
    }
  | {
      readonly kind: "refused";
      readonly reason:
        | "preparation-changed"
        | "assessment-changed"
        | "missing-confirmation"
        | "confirmation-mismatch";
      readonly work: ProjectAuthoringAttemptWorkV2;
    }
  | {
      readonly kind: "refused";
      readonly stage: "preparation" | "commit";
      readonly diagnostics: readonly unknown[];
      readonly work: ProjectAuthoringAttemptWorkV2;
    }
  | {
      readonly kind: "held-after-commit";
      /** History's committed record: history is its only writer and binds it to the projection. */
      readonly accepted: AcceptedProjectCommitAttemptV2 & { readonly kind: "accepted" };
      readonly diagnostics: readonly unknown[];
      readonly stage: "commit" | "settlement";
      readonly work: ProjectAuthoringAttemptWorkV2;
    };

type WithoutAttemptWork<T> = T extends unknown ? Omit<T, "work"> : never;

export interface ProjectAuthoring {
  /** Trusted host composition installs the one project fill service; never a wire capability. */
  configureOperations?(service: ProjectOperationsServiceV1): void;
  assess(
    request: FinalProjectAuthoringRequestV1,
    signal: AbortSignal,
  ): Promise<ProjectAuthoringAssessmentAttemptV2>;
  /**
   * `origin`: what made the revision, which history records beside it (`opening` exactly for an
   * opening; `RevisionOriginV1`). The committing caller names it.
   * `revisionMetadata`: what the revision records (title, description, its milestone captured),
   * which preparation never reads; absent, what the candidate's assessment captured.
   * `invocation`: a source-target save's key, which the revision's commit records.
   * `overlap`: history's durable write waits for the caller's delivery (`AcceptedCommitOverlapV1`);
   * the attempt settles after that write, and the Session FIFO stays held until then.
   */
  commit(
    candidate: ProjectAuthoringCandidateV2,
    confirmation: ProjectAuthoringConfirmationV2 | undefined,
    signal: AbortSignal,
    origin: RevisionOriginV1,
    revisionMetadata?: PendingRevisionMetadataV1,
    invocation?: SourceInvocationKeyV1,
    overlap?: AcceptedCommitOverlapV1,
  ): Promise<ProjectAuthoringCommitAttemptV2>;
}

/** Private host lifecycle; Session binding exposes only assess/commit and trusted fill-service installation. */
export interface ProjectAuthoringRecoveryWorkV2 {
  readonly history: readonly ProjectAuthoringHistoryWorkV2[];
  readonly nativeInput: readonly ProjectAuthoringNativeInputWorkV2[];
  readonly preparation: readonly ProjectPreparationWorkReportV1[];
}

export interface ProjectAuthoringRecoveryAttemptV2 {
  readonly outcome:
    | RecoveryOutcome
    | {
        readonly kind: "held";
        readonly diagnostics: readonly unknown[];
      };
  readonly work: ProjectAuthoringRecoveryWorkV2;
}

export interface ProjectAuthoringCoordinator {
  configureOperations(service: ProjectOperationsServiceV1): void;
  recoverAccepted(
    request: {
      readonly snapshot: ProjectSnapshotV3;
      readonly derivationContext: ResolvedDerivationContextV1;
      readonly reason: ColdReason;
    },
    signal: AbortSignal,
  ): Promise<ProjectAuthoringRecoveryAttemptV2>;
  recoverNative(
    request: {
      readonly request: Extract<
        FinalProjectAuthoringRequestV1,
        { readonly kind: "native-reconciliation" }
      >;
      readonly reason: ColdReason;
    },
    signal: AbortSignal,
  ): Promise<ProjectAuthoringRecoveryAttemptV2>;
  assess(
    request: FinalProjectAuthoringRequestV1,
    signal: AbortSignal,
  ): Promise<ProjectAuthoringAssessmentAttemptV2>;
}

type ProjectAuthoringCommitter = (
  candidate: ProjectAuthoringCandidateV2,
  confirmation: ProjectAuthoringConfirmationV2 | undefined,
  signal: AbortSignal,
  origin: RevisionOriginV1,
  revisionMetadata?: PendingRevisionMetadataV1,
  invocation?: SourceInvocationKeyV1,
  overlap?: AcceptedCommitOverlapV1,
) => Promise<ProjectAuthoringCommitAttemptV2>;

export interface ProjectAuthoringAttemptReleaseV1 {
  readonly kind: "released" | "absent" | "held";
  readonly diagnostics?: readonly unknown[];
  readonly work: ProjectAuthoringAttemptWorkV2;
}

interface ProjectAuthoringLifecycleV1 {
  abandon(candidate: ProjectAuthoringBasisV1): Promise<ProjectAuthoringAttemptReleaseV1>;
  dispose(): Promise<readonly ProjectAuthoringAttemptReleaseV1[]>;
  keep(candidate: ProjectAuthoringBasisV1, preempted: () => void): boolean;
  take(candidate: ProjectAuthoringCandidateV2): boolean;
}

const PROJECT_AUTHORING_COMMITTERS = new WeakMap<
  ProjectAuthoringCoordinator,
  ProjectAuthoringCommitter
>();
const PROJECT_AUTHORING_LIFECYCLES = new WeakMap<object, ProjectAuthoringLifecycleV1>();
const SESSION_BOUND_PROJECT_AUTHORING = new WeakSet<ProjectAuthoringCoordinator>();

/** @internal Release one exact owner-issued attempt; a copied candidate is never authoritative. */
export function abandonProjectAuthoringAttemptV1(
  owner: ProjectAuthoring | ProjectAuthoringCoordinator,
  candidate: ProjectAuthoringBasisV1,
): Promise<ProjectAuthoringAttemptReleaseV1> {
  const lifecycle = PROJECT_AUTHORING_LIFECYCLES.get(owner);
  return lifecycle === undefined
    ? Promise.resolve(
        Object.freeze({
          kind: "absent",
          work: frozenProjectAuthoringWork(mutableProjectAuthoringWork()),
        }),
      )
    : lifecycle.abandon(candidate);
}

/** @internal Release every pending attempt owned by this authoring lifecycle. */
export function disposeProjectAuthoringAttemptsV1(
  owner: ProjectAuthoring | ProjectAuthoringCoordinator,
): Promise<readonly ProjectAuthoringAttemptReleaseV1[]> {
  return PROJECT_AUTHORING_LIFECYCLES.get(owner)?.dispose() ?? Promise.resolve(Object.freeze([]));
}

/**
 * @internal Keep a pending attempt live between operations without blocking other work: the next
 * assessment or recovery of this lifecycle, from any caller, first calls `preempted` and releases
 * it. False when the attempt is not pending. Synchronous, so it orders against `take`.
 */
export function keepProjectAuthoringAttemptV1(
  owner: ProjectAuthoring | ProjectAuthoringCoordinator,
  candidate: ProjectAuthoringBasisV1,
  preempted: () => void,
): boolean {
  return PROJECT_AUTHORING_LIFECYCLES.get(owner)?.keep(candidate, preempted) ?? false;
}

/**
 * @internal Take a kept attempt back for its owner's own use (a commit or a release); false when
 * it was preempted first, or never kept. Synchronous.
 */
export function takeKeptProjectAuthoringAttemptV1(
  owner: ProjectAuthoring | ProjectAuthoringCoordinator,
  candidate: ProjectAuthoringCandidateV2,
): boolean {
  return PROJECT_AUTHORING_LIFECYCLES.get(owner)?.take(candidate) ?? false;
}

/** @internal Forward attempt cleanup through an owning host lifecycle queue. */
export function bindProjectAuthoringAttemptLifecycleV1(
  owner: ProjectAuthoring,
  delegate: ProjectAuthoring,
  run: <T>(operation: () => Promise<T>) => Promise<T>,
): void {
  if (PROJECT_AUTHORING_LIFECYCLES.has(owner)) {
    throw new TypeError("project authoring lifecycle is already bound");
  }
  const lifecycle = PROJECT_AUTHORING_LIFECYCLES.get(delegate);
  if (lifecycle === undefined)
    throw new TypeError("project authoring delegate lifecycle is absent");
  PROJECT_AUTHORING_LIFECYCLES.set(
    owner,
    Object.freeze<ProjectAuthoringLifecycleV1>({
      abandon: (candidate) => run(() => lifecycle.abandon(candidate)),
      dispose: () => run(() => lifecycle.dispose()),
      keep: lifecycle.keep,
      take: lifecycle.take,
    }),
  );
}

/** @internal Bind the exact coordinator to the owning Session submission FIFO once. */
export function bindProjectAuthoringSessionFifo(
  coordinator: ProjectAuthoringCoordinator,
  runInSessionFifo: <T>(work: () => Promise<T>) => Promise<T>,
): ProjectAuthoring {
  const commit = PROJECT_AUTHORING_COMMITTERS.get(coordinator);
  if (commit === undefined || SESSION_BOUND_PROJECT_AUTHORING.has(coordinator)) {
    throw new TypeError("project authoring coordinator is absent or already Session-bound");
  }
  SESSION_BOUND_PROJECT_AUTHORING.add(coordinator);
  const authoring = Object.freeze({
    configureOperations: (service: ProjectOperationsServiceV1) =>
      coordinator.configureOperations(service),
    assess: coordinator.assess,
    commit(
      candidate: ProjectAuthoringCandidateV2,
      confirmation: ProjectAuthoringConfirmationV2 | undefined,
      signal: AbortSignal,
      origin: RevisionOriginV1,
      revisionMetadata?: PendingRevisionMetadataV1,
      invocation?: SourceInvocationKeyV1,
      overlap?: AcceptedCommitOverlapV1,
    ) {
      return runInSessionFifo(() =>
        commit(candidate, confirmation, signal, origin, revisionMetadata, invocation, overlap),
      );
    },
  });
  const lifecycle = PROJECT_AUTHORING_LIFECYCLES.get(coordinator);
  if (lifecycle === undefined) throw new TypeError("project authoring lifecycle is absent");
  PROJECT_AUTHORING_LIFECYCLES.set(
    authoring,
    Object.freeze<ProjectAuthoringLifecycleV1>({
      abandon: (candidate) => runInSessionFifo(() => lifecycle.abandon(candidate)),
      dispose: () => runInSessionFifo(() => lifecycle.dispose()),
      keep: lifecycle.keep,
      take: lifecycle.take,
    }),
  );
  return authoring;
}

export interface FinalProjectDeliveryBuilderV1 {
  build(input: {
    readonly prepared: PreparedRevisionV3;
    readonly occurrence: ProspectiveAcceptedOccurrenceProjectionV2;
    readonly sourceTarget: CertifiedSourceTargetV1;
    /** Exact native capture, or undefined when the host must supply its observed precondition. */
    readonly expectedWorkspaceRevision:
      | import("./project-preparation-foundation.js").WorkspaceRevisionRefV2
      | undefined;
    readonly observeWork: (work: ProjectDeliveryPublicationWorkV2) => void;
  }):
    | Omit<ProjectDeliveryIntentV4, "intentId">
    | Promise<Omit<ProjectDeliveryIntentV4, "intentId">>;
  artifacts(input: {
    readonly prepared: PreparedRevisionV3;
    readonly occurrence: ProspectiveAcceptedOccurrenceProjectionV2;
    readonly intent: ProjectDeliveryIntentV4;
    readonly observeWork: (work: ProjectDeliveryPublicationWorkV2) => void;
  }):
    | readonly { readonly id: string; readonly bytes: Uint8Array }[]
    | Promise<readonly { readonly id: string; readonly bytes: Uint8Array }[]>;
}

function finalSnapshotOf(
  accepted: NonNullable<ReturnType<AcceptedProjectHistory["accepted"]>>,
): ProjectSnapshotV3 {
  return Object.freeze({
    revision: 3,
    accepted: Object.freeze({
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
    }),
    head: Object.freeze({ ...accepted.head }),
    derivationContextId: accepted.derivationAuthority.derivationContextId,
  });
}

function sameProjection(
  left: ProspectiveAcceptedOccurrenceProjectionV2,
  right: ProspectiveAcceptedOccurrenceProjectionV2,
): boolean {
  return (
    left.revision === right.revision &&
    left.kind === right.kind &&
    left.requestId === right.requestId &&
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.sourceManifestId === right.sourceManifestId &&
    left.projectAssetManifestId === right.projectAssetManifestId &&
    left.normalizedProjectRevisionId === right.normalizedProjectRevisionId &&
    left.headProjectId === right.headProjectId &&
    left.head.sessionId === right.head.sessionId &&
    left.head.walEpoch === right.head.walEpoch &&
    left.head.seq === right.head.seq &&
    left.head.projectId === right.head.projectId &&
    (left.kind === "opening" ||
      (right.kind === "successor" &&
        left.from.acceptedRevisionId === right.from.acceptedRevisionId &&
        left.from.head.sessionId === right.from.head.sessionId &&
        left.from.head.walEpoch === right.from.head.walEpoch &&
        left.from.head.seq === right.from.head.seq &&
        left.from.head.projectId === right.from.head.projectId))
  );
}

function sameFinalBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.byteLength === right.byteLength && left.every((value, index) => value === right[index])
  );
}

function finalCoordinatorFault(error: unknown) {
  return Object.freeze({
    code: "KST_AUTHORING_COORDINATION_FAILED",
    fault: "system" as const,
    message: error instanceof Error ? error.message : "project authoring coordination failed",
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ component: "project-authoring" }),
    }),
  });
}

interface MutableProjectAuthoringAttemptWorkV2 {
  timings?: AssessmentTimings;
  readonly nativeInput: ProjectAuthoringNativeInputWorkV2[];
  readonly preparation: ProjectPreparationWorkReportV1[];
  readonly history: ProjectAuthoringHistoryWorkV2[];
  readonly gate: GateWorkReport[];
  readonly settlement: ProjectAuthoringSettlementWorkV2[];
  readonly stylePublication: ProjectStylePublicationWorkV1[];
  readonly deliveryPublication: ProjectDeliveryPublicationWorkV2[];
}

function mutableProjectAuthoringWork(): MutableProjectAuthoringAttemptWorkV2 {
  return {
    nativeInput: [],
    preparation: [],
    history: [],
    gate: [],
    settlement: [],
    stylePublication: [],
    deliveryPublication: [],
  };
}

function frozenProjectAuthoringWork(
  work: MutableProjectAuthoringAttemptWorkV2,
): ProjectAuthoringAttemptWorkV2 {
  return Object.freeze({
    ...(work.timings === undefined ? {} : { stageDurationsMs: work.timings.snapshot() }),
    nativeInput: Object.freeze([...work.nativeInput]),
    preparation: Object.freeze([...work.preparation]),
    history: Object.freeze([...work.history]),
    gate: Object.freeze([...work.gate]),
    settlement: Object.freeze([...work.settlement]),
    stylePublication: Object.freeze([...work.stylePublication]),
    deliveryPublication: Object.freeze([...work.deliveryPublication]),
  });
}

async function canonicalNativeAuthoringInput(
  request: Extract<
    import("./project-authoring-input.js").FinalPreparationRequest,
    {
      readonly kind: "native-reconciliation";
    }
  >,
  phase: ProjectAuthoringNativeInputWorkV2["phase"],
  work: MutableProjectAuthoringAttemptWorkV2,
): Promise<typeof request> {
  const capture = emptyStableCaptureWork();
  const acknowledgedInput = emptyStableCaptureWork();
  try {
    return await canonicalNativePreparationRequestV1(
      request,
      (operation) => observeStableCapture(capture, operation),
      (operation) => observeStableCapture(acknowledgedInput, operation),
    );
  } finally {
    work.nativeInput.push(
      Object.freeze({
        phase,
        capture: Object.freeze({ ...capture }),
        acknowledgedInput: Object.freeze({ ...acknowledgedInput }),
      }),
    );
  }
}

function recordHistoryWork(
  target: MutableProjectAuthoringAttemptWorkV2,
  phase: ProjectAuthoringHistoryWorkV2["phase"],
  work: AcceptedProjectHistoryWorkReport,
): void {
  target.history.push(Object.freeze({ phase, work }));
}

/**
 * The coordinator's staleness check, run when it assesses an attempt and again before it commits
 * one: the accepted record the attempt was prepared against is still current, under the same head
 * and derivation context, and the attempt's gate basis names it.
 */
export function attemptMatchesAcceptedRecordV1(
  attempt: {
    readonly request: import("./project-authoring-input.js").FinalPreparationRequest;
    readonly gateBasis: GateAssessmentBasisV1;
  },
  current: AcceptedProjectRevisionV3 | null,
): boolean {
  if (attempt.request.kind === "project-opening") return current === null;
  if (current === null) return false;
  const expected =
    "snapshot" in attempt.request
      ? attempt.request.snapshot.accepted
      : attempt.request.kind === "project-source"
        ? attempt.request.change.basis.accepted
        : {
            acceptedRevisionId: attempt.request.acceptedRevision.acceptedRevisionId,
            acceptedRecordId: attempt.request.acceptedRevision.acceptedRecordId,
          };
  const expectedHead =
    "snapshot" in attempt.request
      ? attempt.request.snapshot.head
      : attempt.request.kind === "project-source"
        ? attempt.request.change.basis.head
        : attempt.request.acceptedRevision.head;
  return (
    current.acceptedRevisionId === expected.acceptedRevisionId &&
    current.acceptedRecordId === expected.acceptedRecordId &&
    sameFinalBytes(
      encodeFinalProjectHeadRefV2(current.head),
      encodeFinalProjectHeadRefV2(expectedHead),
    ) &&
    current.derivationAuthority.derivationContextId ===
      ("snapshot" in attempt.request
        ? attempt.request.snapshot.derivationContextId
        : attempt.request.derivationContext.id) &&
    attempt.gateBasis.kind === "accepted" &&
    attempt.gateBasis.acceptedRevisionId === current.acceptedRevisionId
  );
}

/**
 * Whether a checker refusal leaves code that runs as its checked twin would: every row KST_TYPE_ERROR
 * of a code no run throws on (`TS_RUNTIME_FATAL_CODES_V1`).
 */
function runsAsChecked(rows: PreparedRefusalDiagnosticsV1): boolean {
  return rows.every((row) => {
    if (row.code !== "KST_TYPE_ERROR") return false;
    // A KST_TYPE_ERROR row always names its repair.
    const tsCode = row.repair?.params.tsCode;
    return typeof tsCode === "number" && !TS_RUNTIME_FATAL_CODES_V1.has(tsCode);
  });
}

/**
 * Whether a component's query read in the candidate's interpreted client passes, at its call, a
 * number of arguments its query's transport contract refuses (a TS2554 or TS2555 the checker
 * refused): the read throws KST_SERVER_OPERATION_INPUT_REFUSED (`tuple-arity`) before it sends
 * anything, so the run throws as an unresolved name does. A streamed edit adding a parameter to a
 * query, then to its call, has such a step. A spread argument has no count; a value-role read
 * (`createMemo(q)`) none either.
 */
function breaksQueryArity(handoff: PreparedRevisionHandoffV1): boolean {
  const client = applicationClientOfFactsV1(handoff.facts);
  if (client === undefined) return false;
  for (const prepared of client.units.values()) {
    for (const row of prepared.unit.reads) {
      const site = nfQueryReadSiteV1(prepared.node, row.occurrencePath);
      if (site === undefined || site.argument !== undefined) continue;
      const call = site.node;
      // A call role's node is a `Call` or the last `ChainCall` segment of an optional call.
      const args = Call.is(call) ? Call.args(call) : ChainCall.is(call) ? ChainCall.args(call) : [];
      if (args.some((arg) => arg.kind === "Spread")) continue;
      if (
        transportTupleArityRefuses(
          row.contract.arguments as unknown as TransportTupleContract,
          args.length,
        )
      )
        return true;
    }
  }
  return false;
}

/**
 * Compose the one final load -> prepare -> project -> assess coordinator.
 * Session binds its private commit operation to the sole submission FIFO.
 */
export function createProjectAuthoring(input: {
  readonly history: import("./accepted-project-history/history.js").NativeAcceptedProjectHistory;
  readonly preparation: ProjectRevisionPreparerCompositionV1;
  readonly policy: FinalAuthoringPolicyAuthorityV1;
  readonly delivery?: FinalProjectDeliveryBuilderV1;
  readonly gate?: ProjectAdmissionGate;
  readonly withPreparationHistoryWork?: ProjectPreparationHistoryWorkScopeV2;
}): ProjectAuthoringCoordinator {
  const withPreparationHistoryWork = <T>(
    work: MutableProjectAuthoringAttemptWorkV2,
    operation: () => Promise<T>,
  ) =>
    input.withPreparationHistoryWork === undefined
      ? operation()
      : input.withPreparationHistoryWork(
          (row) => recordHistoryWork(work, row.phase, row.work),
          operation,
        );
  const gate =
    input.gate ??
    createProjectAdmissionGate({ preparation: input.preparation, policy: input.policy });
  const policyBasis: AdmissionPolicyBasisV1 = Object.freeze({
    revision: 1,
    gateRuleEpoch: input.policy.gateRuleEpoch,
    policyContextId: input.policy.policyContextId,
  });
  // Canonicalize now; a mutable policy object cannot change the bound basis later.
  encodeAdmissionPolicyBasisV1(policyBasis);
  interface AssessedAttemptV1 {
    readonly attempt: number;
    readonly candidate: ProjectAuthoringCandidateV2;
    readonly request: import("./project-authoring-input.js").FinalPreparationRequest;
    readonly gateBasis: GateAssessmentBasisV1;
    readonly handoff: PreparedRevisionHandoffV1;
    readonly authoredSites: PreparedRevisionHandoffV1["authoredSites"];
    readonly occurrence: ProspectiveAcceptedOccurrenceProjectionV2;
    readonly gate: ProjectAuthoringCandidateV2["gate"];
  }
  /** A pending attempt: assessed, or a refused candidate kept as a derivation basis. */
  type PendingAttemptV1 =
    | AssessedAttemptV1
    | { readonly attempt: number; readonly candidate: ProjectAuthoringRefusedBasisV1 };
  let nextAttempt = 0;
  /** Attempts a later assessment derived from, and refused bases: none commits. */
  const derivationBases = new WeakSet<PendingAttemptV1>();
  let disposed = false;
  let operationsService: ProjectOperationsServiceV1 | undefined;
  let nativeMetadataCapture: {
    readonly key: string;
    readonly value: Promise<PendingRevisionMetadataV1>;
  } | null = null;
  const pendingAttempts = new Map<number, PendingAttemptV1>();
  const attemptsByCandidate = new WeakMap<object, PendingAttemptV1>();
  /** Pending attempts kept between operations (`keep`), with what each owner is told on preemption. */
  const keptAttempts = new Map<PendingAttemptV1, () => void>();
  /** A project-operations attempt's direct verdict, for its call's next prefix. */
  const directVerdicts = new WeakMap<object, ProjectDirectVerdictV1>();
  const forgetAttempt = (attempt: PendingAttemptV1): boolean => {
    if (pendingAttempts.get(attempt.attempt) !== attempt) return false;
    pendingAttempts.delete(attempt.attempt);
    attemptsByCandidate.delete(attempt.candidate);
    keptAttempts.delete(attempt);
    return true;
  };
  /** A refused candidate the preparer kept: a pending derivation basis from here, which never commits. */
  const keepRefusedBasis = (
    prepared: PreparedRevisionV3,
    checked?: Pick<ProjectAuthoringRefusedBasisV1, "handoff" | "typeErrors" | "preview">,
  ): ProjectAuthoringRefusedBasisV1 => {
    const kept = Object.freeze({
      attempt: nextAttempt++,
      candidate: Object.freeze({
        prepared,
        ...(checked?.handoff === undefined
          ? {}
          : {
              handoff: checked.handoff,
              typeErrors: checked.typeErrors!,
              ...(checked.preview === undefined ? {} : { preview: checked.preview }),
            }),
      }),
    });
    pendingAttempts.set(kept.attempt, kept);
    attemptsByCandidate.set(kept.candidate, kept);
    derivationBases.add(kept);
    return kept.candidate;
  };
  const settlePrepared = async (
    revision: PreparedRevisionV3,
    result: Parameters<PrivatePreparationSettlementV1["settle"]>[1],
    work: MutableProjectAuthoringAttemptWorkV2,
  ): Promise<readonly unknown[] | undefined> => {
    try {
      const settled = await input.preparation.settlement.settle(revision, result);
      work.settlement.push(Object.freeze({ outcome: settled.kind, work: settled.work }));
      return settled.kind === "held" ? settled.diagnostics : undefined;
    } catch (error) {
      work.settlement.push(Object.freeze({ outcome: "threw", work: null }));
      return Object.freeze([finalCoordinatorFault(error)]);
    }
  };
  const releaseAttempt = async (
    candidate: ProjectAuthoringBasisV1,
  ): Promise<ProjectAuthoringAttemptReleaseV1> => {
    const work = mutableProjectAuthoringWork();
    const attempt = attemptsByCandidate.get(candidate);
    if (attempt === undefined || pendingAttempts.get(attempt.attempt) !== attempt) {
      return Object.freeze({ kind: "absent", work: frozenProjectAuthoringWork(work) });
    }
    forgetAttempt(attempt);
    const diagnostics = await settlePrepared(
      attempt.candidate.prepared,
      {
        kind: "not-committed",
        preparedRevisionId: attempt.candidate.prepared.preparedId,
      },
      work,
    );
    return diagnostics === undefined
      ? Object.freeze({ kind: "released", work: frozenProjectAuthoringWork(work) })
      : Object.freeze({ kind: "held", diagnostics, work: frozenProjectAuthoringWork(work) });
  };
  const loadRequest = async (
    requested: FinalProjectAuthoringRequestV1,
    work: MutableProjectAuthoringAttemptWorkV2,
    nativePhase: ProjectAuthoringNativeInputWorkV2["phase"] = "initial",
  ): Promise<
    | {
        readonly kind: "loaded";
        readonly request: import("./project-authoring-input.js").FinalPreparationRequest;
        readonly gateBasis: GateAssessmentBasisV1;
      }
    | { readonly kind: "stale" }
    | { readonly kind: "held"; readonly diagnostics: readonly unknown[] }
  > => {
    if (requested.kind === "project-operations") {
      throw new TypeError("template fill requests must execute inside assessment");
    }
    if (requested.kind === "project-opening") {
      return input.history.accepted() === null
        ? {
            kind: "loaded",
            request: decodeProjectOpeningRequestV1(encodeProjectOpeningRequestV1(requested)),
            gateBasis: Object.freeze({ kind: "opening" }),
          }
        : { kind: "stale" };
    }
    const accepted = input.history.accepted();
    if (accepted === null) return { kind: "stale" };
    const snapshot = finalSnapshotOf(accepted);
    try {
      const gateBasis: GateAssessmentBasisV1 = Object.freeze({
        kind: "accepted",
        acceptedRevisionId: accepted.acceptedRevisionId,
      });
      if (requested.kind === "project-relink") {
        validateProjectSnapshotV3(requested.snapshot, accepted);
        return {
          kind: "loaded",
          request: Object.freeze({
            kind: "project-relink",
            snapshot,
            derivationContext: decodeResolvedDerivationContextV1(
              encodeResolvedDerivationContextV1(requested.derivationContext),
            ),
          }),
          gateBasis,
        };
      }
      if ("snapshot" in requested) {
        validateProjectSnapshotV3(requested.snapshot, accepted);
        const owned = decodeProjectOpeningRequestV1(
          encodeProjectOpeningRequestV1({
            kind: "project-opening",
            source: requested.source,
            assets: requested.assets,
            derivationContext: requested.derivationContext,
          }),
        );
        return {
          kind: "loaded",
          request: Object.freeze({
            ...owned,
            kind: requested.kind,
            snapshot,
            ...(requested.kind === "project-upgrade" && requested.startupConfiguration === true
              ? { startupConfiguration: true as const }
              : {}),
          }),
          gateBasis,
        };
      }
      if (requested.kind === "project-source") {
        const change = bindProjectChange(requested.change, snapshot);
        const derivationContext = decodeResolvedDerivationContextV1(
          encodeResolvedDerivationContextV1(requested.derivationContext),
        );
        if (
          change.basis.accepted.acceptedRevisionId !== snapshot.accepted.acceptedRevisionId ||
          change.basis.accepted.acceptedRecordId !== snapshot.accepted.acceptedRecordId
        )
          return { kind: "stale" };
        validateProjectSnapshotV3(change.basis, accepted);
        return {
          kind: "loaded",
          request: Object.freeze({
            kind: "project-source",
            change,
            derivationContext,
          }),
          gateBasis,
        };
      }
      const submittedHead = encodeFinalProjectHeadRefV2(requested.candidateKey.head);
      const currentHead = encodeFinalProjectHeadRefV2(accepted.head);
      if (!sameFinalBytes(submittedHead, currentHead)) return { kind: "stale" };
      const native = await input.history.loadNativeAcceptedBasis({
        accepted: snapshot.accepted,
        acknowledgement: requested.contentAcknowledgement,
      });
      recordHistoryWork(work, "native-basis", native.work);
      if (native.kind === "held") return { kind: "held", diagnostics: native.diagnostics };
      const request = await canonicalNativeAuthoringInput(
        {
          ...requested,
          acceptedRevision: native.value.acceptedRevision,
          acceptedAuthority: native.value.acceptedAuthority,
        },
        nativePhase,
        work,
      );
      return {
        kind: "loaded",
        request,
        gateBasis,
      };
    } catch (error) {
      return { kind: "held", diagnostics: [finalCoordinatorFault(error)] };
    }
  };

  /**
   * The gate's assessment of `revision`, a kept candidate only type errors refused, as a candidate
   * a preview reads: undefined unless the projection succeeds and the gate allows it or asks. It
   * is registered nowhere, so it never commits.
   */
  const previewOfTypeErrors = async (
    revision: PreparedRevisionV3,
    request: import("./project-authoring-input.js").FinalPreparationRequest,
    gateBasis: GateAssessmentBasisV1,
    revisionMetadata: PendingRevisionMetadataV1,
    signal: AbortSignal,
    work: MutableProjectAuthoringAttemptWorkV2,
    timings: AssessmentTimings,
  ): Promise<ProjectAuthoringCandidateV2 | undefined> => {
    try {
      const projected = await timings.measure("history-projection", () =>
        input.history.projectOccurrence(revision.occurrenceRequest, signal),
      );
      recordHistoryWork(work, "occurrence", projected.work);
      if (projected.kind !== "projected") return undefined;
      // As the prepared path: queued control requests run before and after the gate.
      await timings.measure(
        "control-yield",
        () => new Promise<void>((resolve) => setImmediate(resolve)),
      );
      const assessed = await timings.measure("gate-assessment", () =>
        gate.assess(revision, projected.occurrence, gateBasis, policyBasis, signal),
      );
      work.gate.push(assessed.work);
      await timings.measure(
        "control-yield",
        () => new Promise<void>((resolve) => setImmediate(resolve)),
      );
      if (assessed.kind !== "allow" && assessed.kind !== "confirmation-required") return undefined;
      return Object.freeze({
        request,
        revisionMetadata,
        prepared: revision,
        occurrence: projected.occurrence,
        gate: assessed,
        work: frozenProjectAuthoringWork(work),
      });
    } catch {
      return undefined;
    }
  };
  const assess = async (
    requested: FinalProjectAuthoringRequestV1,
    signal: AbortSignal,
    templateFill?: ProjectOperationsDerivationV1,
    timings: AssessmentTimings = projectStageTimings<AssessmentStage>(undefined, "gate.assess"),
    basis?: PendingAttemptV1,
  ): Promise<ProjectAuthoringAssessmentAttemptV2> => {
    const work = mutableProjectAuthoringWork();
    work.timings = timings;
    const keepRefused =
      (requested.kind === "project-source" || requested.kind === "project-operations") &&
      requested.keepRefused === true;
    if (disposed)
      return Object.freeze({
        kind: "held",
        stage: "basis",
        diagnostics: Object.freeze([
          finalCoordinatorFault(new TypeError("project authoring lifecycle is disposed")),
        ]),
        work: frozenProjectAuthoringWork(work),
      });
    if (requested.kind === "project-operations") {
      const snapshot = requested.fill.snapshot;
      const stopPreparation = timings.start("operations");
      try {
        const accepted = input.history.accepted();
        if (accepted === null)
          return { kind: "stale", stage: "basis", work: frozenProjectAuthoringWork(work) };
        validateProjectSnapshotV3(snapshot, accepted);
        if (requested.derivationContext.id !== snapshot.derivationContextId)
          return { kind: "stale", stage: "basis", work: frozenProjectAuthoringWork(work) };
        if (signal.aborted)
          return { kind: "cancelled", stage: "basis", work: frozenProjectAuthoringWork(work) };
        if (operationsService === undefined)
          throw new TypeError("project operations service is not installed");
        const inspection = input.preparation.acceptedInspection(snapshot);
        if (inspection.kind === "stale")
          return { kind: "stale", stage: "basis", work: frozenProjectAuthoringWork(work) };
        if (inspection.kind === "cold-required")
          return {
            kind: "cold-required",
            reason: inspection.reason,
            work: frozenProjectAuthoringWork(work),
          };
        const acceptedNorm = {
          files: inspection.basis.derived.files.map(normalizedSourceFileForDerivedV1),
          autofixCount: 0,
          rewrites: [],
          classDegrades: [],
        };
        const sourceChange = (
          change: ProjectOperationsAssessmentV1["change"],
          derivation: ProjectOperationsDerivationV1 | undefined,
        ) => {
          stopPreparation();
          return assess(
            {
              kind: "project-source",
              change: { ...change, basis: snapshot },
              derivationContext: requested.derivationContext,
              ...(requested.metadata === undefined ? {} : { metadata: requested.metadata }),
              ...(requested.restoreProvenance === undefined
                ? {}
                : { restoreProvenance: requested.restoreProvenance }),
              ...(keepRefused ? { keepRefused: true as const } : {}),
            },
            signal,
            derivation,
            timings,
            basis,
          );
        };
        const filled = await operationsService!.execute(requested.fill, signal, acceptedNorm);
        if (filled.kind === "refused")
          return {
            kind: "refused",
            stage: "preparation",
            diagnostics: filled.diagnostics,
            ...(filled.entries === undefined ? {} : { entries: filled.entries }),
            work: frozenProjectAuthoringWork(work),
          };
        if (filled.kind === "unchanged")
          return {
            kind: "unchanged",
            snapshot,
            ...(filled.entries === undefined ? {} : { entries: filled.entries }),
            work: frozenProjectAuthoringWork(work),
          };
        const admission = requested.derivationContext.admissionConfiguration;
        const derived = await deriveProjectOperationsV1(
          filled,
          acceptedNorm,
          {
            nodeBuiltinImports: admission.nodeBuiltinImports === true ? "admitted" : "refused",
            ...(admission.databaseEngine === undefined
              ? {}
              : { databaseEngine: admission.databaseEngine }),
            ...(admission.routing === undefined ? {} : { routing: admission.routing }),
          },
          (derivation) => sourceChange(filled.change, derivation),
          basis === undefined ? undefined : directVerdicts.get(basis.candidate),
        );
        const attempt = derived.value;
        const next =
          attempt.kind === "ready" || attempt.kind === "confirmation-required"
            ? attempt.candidate
            : attempt.kind === "refused"
              ? attempt.basis
              : undefined;
        if (derived.direct !== undefined && next !== undefined)
          directVerdicts.set(next, derived.direct);
        return {
          ...derived.value,
          templateFill: {
            change: filled.change,
            templates: filled.templates,
            modules: filled.modules,
            libraryPaths: filled.libraryPaths,
            skippedChecks: derived.skippedChecks,
            ...(filled.dropped === undefined ? {} : { dropped: filled.dropped }),
            ...(filled.entries === undefined ? {} : { entries: filled.entries }),
          },
        };
      } catch (error) {
        const adapted = adaptPreparationFailureV1(error, "template-fill");
        return {
          kind: adapted.kind,
          stage: "preparation",
          diagnostics: adapted.diagnostics,
          work: frozenProjectAuthoringWork(work),
        };
      } finally {
        stopPreparation();
      }
    }
    let loaded: Awaited<ReturnType<typeof loadRequest>>;
    let boundRevisionMetadata: PendingRevisionMetadataV1;
    const stopBasis = timings.start("request-basis");
    try {
      if (requested.kind === "native-reconciliation") {
        // A saved workspace revision can be reassessed after cold recovery or
        // a held attempt. Keep its first default until its candidate key changes.
        const key = `${Buffer.from(encodeCandidateKey(requested.candidateKey)).toString("hex")}:${JSON.stringify(requested.metadata ?? {})}`;
        if (nativeMetadataCapture?.key !== key) {
          nativeMetadataCapture = {
            key,
            value: input.history
              .readDefaultMilestoneId()
              .then((defaultId) =>
                captureMilestoneAssignmentV1(requested.metadata ?? {}, defaultId),
              ),
          };
        }
        try {
          boundRevisionMetadata = await nativeMetadataCapture.value;
        } catch (error) {
          if (nativeMetadataCapture.key === key) nativeMetadataCapture = null;
          throw error;
        }
      } else {
        boundRevisionMetadata = captureMilestoneAssignmentV1(
          requested.metadata ?? {},
          await input.history.readDefaultMilestoneId(),
        );
      }
      loaded = await loadRequest(requested, work);
    } catch (error) {
      return {
        kind: "held",
        stage: "basis",
        diagnostics: [finalCoordinatorFault(error)],
        work: frozenProjectAuthoringWork(work),
      };
    } finally {
      stopBasis();
    }
    if (loaded.kind !== "loaded")
      return loaded.kind === "held"
        ? {
            kind: "held",
            stage: "basis",
            diagnostics: loaded.diagnostics,
            work: frozenProjectAuthoringWork(work),
          }
        : { kind: "stale", stage: "basis", work: frozenProjectAuthoringWork(work) };
    let prepared: PreparationAttempt;
    try {
      prepared = await withPreparationHistoryWork(work, () =>
        input.preparation.preparer.prepare(
          loaded.request,
          signal,
          templateFill,
          basis?.candidate.prepared,
          keepRefused,
        ),
      );
      workMark("gate.prepared", { templateFill: templateFill !== undefined });
    } catch (error) {
      const adapted = adaptPreparationFailureV1(error, "preparer-call");
      return {
        kind: adapted.kind,
        stage: "preparation",
        diagnostics: adapted.diagnostics,
        work: frozenProjectAuthoringWork(work),
      };
    }
    work.preparation.push(prepared.work);
    if (prepared.outcome.kind === "normalized-source-noop") {
      return Object.freeze({
        kind: "unchanged",
        snapshot: prepared.outcome.snapshot,
        ...(prepared.outcome.rewrittenPaths === undefined
          ? {}
          : {
              rewrittenPaths: prepared.outcome.rewrittenPaths,
            }),
        work: frozenProjectAuthoringWork(work),
      });
    }
    if (prepared.outcome.kind !== "prepared") {
      if (prepared.outcome.kind === "cold-required") {
        return {
          kind: "cold-required",
          reason: prepared.outcome.reason,
          work: frozenProjectAuthoringWork(work),
        };
      }
      if (prepared.outcome.kind === "held") {
        return {
          kind: "held",
          stage: "preparation",
          diagnostics: prepared.outcome.diagnostics,
          repairs: prepared.outcome.repairs,
          work: frozenProjectAuthoringWork(work),
        };
      }
      if (prepared.outcome.kind === "refused") {
        // A stale target (KST_SOURCE_TARGET_STALE) settles the shared `stale` arm, not `refused`.
        if (
          prepared.outcome.diagnostics.every(
            (diagnostic) => diagnostic.code === "KST_SOURCE_TARGET_STALE",
          )
        ) {
          return {
            kind: "stale",
            stage: "preparation",
            diagnostics: prepared.outcome.diagnostics,
            work: frozenProjectAuthoringWork(work),
          };
        }
        // A refused candidate kept as a derivation basis is pending from here, and never commits.
        // One only type errors refused, none fatal at run time, is gate-assessed for its preview.
        const refused = prepared.outcome.basis;
        let basis: ProjectAuthoringRefusedBasisV1 | undefined;
        if (refused !== undefined) {
          const typeErrors = prepared.outcome.diagnostics;
          const handoff = input.preparation.preparedHandoff(refused);
          const preview =
            handoff === undefined ||
            disposed ||
            !runsAsChecked(typeErrors) ||
            breaksQueryArity(handoff)
              ? undefined
              : await previewOfTypeErrors(
                  refused,
                  loaded.request,
                  loaded.gateBasis,
                  boundRevisionMetadata,
                  signal,
                  work,
                  timings,
                );
          if (disposed)
            await settlePrepared(
              refused,
              { kind: "not-committed", preparedRevisionId: refused.preparedId },
              work,
            );
          else basis = keepRefusedBasis(refused, { handoff, typeErrors, preview });
        }
        return {
          kind: "refused",
          stage: "preparation",
          diagnostics: prepared.outcome.diagnostics,
          ...(basis === undefined ? {} : { basis }),
          work: frozenProjectAuthoringWork(work),
        };
      }
      if (prepared.outcome.kind === "stale") {
        return {
          kind: "stale",
          stage: "preparation",
          repair: prepared.outcome.repair,
          work: frozenProjectAuthoringWork(work),
        };
      }
      return {
        kind: prepared.outcome.kind,
        stage: "preparation",
        work: frozenProjectAuthoringWork(work),
      };
    }
    const revision = prepared.outcome.revision;
    let result:
      | {
          readonly kind: "ready" | "confirmation-required";
          readonly occurrence: ProspectiveAcceptedOccurrenceProjectionV2;
          readonly gate: ProjectAuthoringCandidateV2["gate"];
        }
      | WithoutAttemptWork<
          Exclude<
            ProjectAuthoringAssessmentAttemptV2,
            {
              readonly kind: "ready" | "confirmation-required";
            }
          >
        >;
    let activeStage: "projection" | "gate" = "projection";
    let handoff: PreparedRevisionHandoffV1 | undefined;
    let nativeContent: PreparedRevisionHandoffV1["nativeContent"] | undefined;
    try {
      handoff = input.preparation.preparedHandoff(revision);
      nativeContent = handoff?.nativeContent;
      if (handoff === undefined) {
        throw new TypeError("preparation omitted its exact owner handoff");
      }
      if (
        loaded.request.kind === "native-reconciliation" &&
        (nativeContent === undefined ||
          !sameFinalBytes(
            encodeWorkspaceRevisionRefV2(nativeContent.workspace),
            encodeWorkspaceRevisionRefV2(loaded.request.workspaceRevision.ref),
          ))
      ) {
        throw new TypeError("native preparation omitted its exact captured-content disposition");
      }
      const projected = await timings.measure("history-projection", () =>
        input.history.projectOccurrence(revision.occurrenceRequest, signal),
      );
      recordHistoryWork(work, "occurrence", projected.work);
      if (projected.kind !== "projected") {
        result =
          projected.kind === "held"
            ? { kind: "held", stage: "projection", diagnostics: projected.diagnostics }
            : { kind: projected.kind, stage: "projection" };
      } else {
        activeStage = "gate";
        // Preparation and projection may finish in the same event-loop turn.
        // Answer queued control requests before the next proof phase starts.
        await timings.measure(
          "control-yield",
          () => new Promise<void>((resolve) => setImmediate(resolve)),
        );
        const assessed = await timings.measure("gate-assessment", () =>
          gate.assess(revision, projected.occurrence, loaded.gateBasis, policyBasis, signal),
        );
        work.gate.push(assessed.work);
        // The gate has finished its private assessment. Let pending control
        // requests run before publication begins on this same event loop.
        await timings.measure(
          "control-yield",
          () => new Promise<void>((resolve) => setImmediate(resolve)),
        );
        if (assessed.kind === "allow" || assessed.kind === "confirmation-required") {
          result = {
            kind: assessed.kind === "allow" ? "ready" : "confirmation-required",
            occurrence: projected.occurrence,
            gate: assessed,
          };
        } else if (assessed.kind === "refused") {
          result = { kind: "refused", assessment: assessed };
        } else if (assessed.kind === "held") {
          result = {
            kind: "held",
            stage: "gate",
            diagnostics: assessed.diagnostics,
            repairs: assessed.repairs,
          };
        } else if (assessed.kind === "stale") {
          result = { kind: "stale", stage: "gate", repair: assessed.repair };
        } else {
          result = { kind: assessed.kind, stage: "gate" };
        }
      }
    } catch (error) {
      result = { kind: "held", stage: activeStage, diagnostics: [finalCoordinatorFault(error)] };
    }
    if (result.kind === "ready" || result.kind === "confirmation-required") {
      if (handoff === undefined) {
        const diagnostics = await settlePrepared(
          revision,
          {
            kind: "not-committed",
            preparedRevisionId: revision.preparedId,
          },
          work,
        );
        return {
          kind: "held",
          stage: "settlement",
          diagnostics: diagnostics ?? [
            finalCoordinatorFault(new TypeError("preparation handoff is absent")),
          ],
          work: frozenProjectAuthoringWork(work),
        };
      }
      if (disposed) {
        const diagnostics = await settlePrepared(
          revision,
          {
            kind: "not-committed",
            preparedRevisionId: revision.preparedId,
          },
          work,
        );
        return Object.freeze({
          kind: "held",
          stage: "settlement",
          diagnostics: Object.freeze([
            finalCoordinatorFault(
              new TypeError("project authoring lifecycle was disposed during assessment"),
            ),
            ...(diagnostics ?? []),
          ]),
          work: frozenProjectAuthoringWork(work),
        });
      }
      const finalWork = frozenProjectAuthoringWork(work);
      const informationalDiagnostics = projectAuthoringInformationalDiagnosticsV1(handoff);
      const candidate: ProjectAuthoringCandidateV2 = Object.freeze({
        request: loaded.request,
        revisionMetadata: boundRevisionMetadata,
        ...(requested.restoreProvenance === undefined
          ? {}
          : {
              restoreProvenance: parseRestoreProvenanceV1(requested.restoreProvenance),
            }),
        ...((requested.kind !== "project-upgrade" && requested.kind !== "project-relink") ||
        requested.libraryChange === undefined
          ? {}
          : {
              libraryChange: Object.freeze([...requested.libraryChange]),
            }),
        prepared: revision,
        occurrence: result.occurrence,
        ...(nativeContent === undefined ? {} : { nativeContent }),
        ...(informationalDiagnostics === undefined ? {} : { informationalDiagnostics }),
        ...(handoff.rewrittenPaths === undefined ? {} : { rewrittenPaths: handoff.rewrittenPaths }),
        gate: result.gate,
        work: finalWork,
      });
      const attempt: AssessedAttemptV1 = Object.freeze({
        attempt: nextAttempt++,
        candidate,
        request: loaded.request,
        gateBasis: loaded.gateBasis,
        handoff,
        authoredSites: handoff.authoredSites,
        occurrence: result.occurrence,
        gate: result.gate,
      });
      if (!attemptMatchesAcceptedRecordV1(attempt, input.history.accepted())) {
        const diagnostics = await settlePrepared(
          revision,
          {
            kind: "not-committed",
            preparedRevisionId: revision.preparedId,
          },
          work,
        );
        return diagnostics === undefined
          ? Object.freeze({
              kind: "stale" as const,
              stage: "basis" as const,
              work: frozenProjectAuthoringWork(work),
            })
          : Object.freeze({
              kind: "held" as const,
              stage: "settlement" as const,
              diagnostics,
              work: frozenProjectAuthoringWork(work),
            });
      }
      pendingAttempts.set(attempt.attempt, attempt);
      attemptsByCandidate.set(candidate, attempt);
      return Object.freeze({ kind: result.kind, candidate, work: finalWork });
    }
    // A gate refusal after a passing check, kept as a derivation basis (`keepRefused`) without its
    // checker candidate; it is pending from here and never commits.
    if (result.kind === "refused" && "assessment" in result && keepRefused && !disposed) {
      let kept = false;
      try {
        kept = await input.preparation.settlement.keepAsBasis(revision);
      } catch {
        // Not kept: settled below.
      }
      // Disposed during the wait, the lifecycle released no attempt for it: settled below.
      if (kept && !disposed) {
        const basis = keepRefusedBasis(revision);
        return Object.freeze({ ...result, basis, work: frozenProjectAuthoringWork(work) });
      }
    }
    const settlementDiagnostics = await settlePrepared(
      revision,
      {
        kind: "not-committed",
        preparedRevisionId: revision.preparedId,
      },
      work,
    );
    if (settlementDiagnostics !== undefined) {
      return Object.freeze({
        kind: "held",
        stage: "settlement",
        diagnostics: settlementDiagnostics,
        work: frozenProjectAuthoringWork(work),
      });
    }
    return Object.freeze({
      ...result,
      work: frozenProjectAuthoringWork(work),
    }) as ProjectAuthoringAssessmentAttemptV2;
  };

  const commitInFifo = async (
    candidate: ProjectAuthoringCandidateV2,
    confirmation: ProjectAuthoringConfirmationV2 | undefined,
    signal: AbortSignal,
    origin: RevisionOriginV1,
    revisionMetadata: PendingRevisionMetadataV1 = candidate.revisionMetadata,
    invocation?: SourceInvocationKeyV1,
    overlap?: AcceptedCommitOverlapV1,
  ): Promise<ProjectAuthoringCommitAttemptV2> => {
    const work = mutableProjectAuthoringWork();
    const attempt = attemptsByCandidate.get(candidate);
    if (
      attempt === undefined ||
      pendingAttempts.get(attempt.attempt) !== attempt ||
      !("gate" in attempt)
    ) {
      return Object.freeze({
        kind: "refused",
        reason: "preparation-changed",
        work: frozenProjectAuthoringWork(work),
      });
    }
    // Consume owner authentication before performing any fallible publication work.
    // A second call cannot replay a commit or settle the frontier twice.
    forgetAttempt(attempt);
    // Once history accepts, a revision exists: the attempt never reports `held`, settles
    // `committed` and carries history's record.
    let committedRecord: Extract<AcceptedProjectCommitAttemptV2, { kind: "accepted" }> | undefined;
    const run = async (): Promise<WithoutAttemptWork<ProjectAuthoringCommitAttemptV2>> => {
      let activeStage: "basis" | "publication" | "commit" = "basis";
      try {
        const revision = attempt.handoff.revision;
        const projected = attempt.occurrence;
        const assessed = attempt.gate;
        // A derivation basis's checker candidate was taken: it never commits.
        if (
          attempt.handoff.authoredSites !== attempt.authoredSites ||
          derivationBases.has(attempt)
        ) {
          return { kind: "refused", reason: "preparation-changed" };
        }
        if (revision.correspondence.kind === "successor") {
          if (attempt.authoredSites === undefined) {
            throw new TypeError("successor preparation omitted authored-site authority");
          }
          if (projected.kind !== "successor" || projected.from === null) {
            throw new TypeError("successor preparation has an opening occurrence projection");
          }
          const correspondence = attempt.authoredSites.correspondence;
          if (
            !sameFinalBytes(
              encodeFinalProjectHeadRefV2(correspondence.fromHead),
              encodeFinalProjectHeadRefV2(projected.from.head),
            ) ||
            !sameFinalBytes(
              encodeFinalProjectHeadRefV2(correspondence.toHead),
              encodeFinalProjectHeadRefV2(projected.head),
            )
          )
            throw new TypeError("authored-site authority does not bind the projected successor");
        }
        const current = input.history.accepted();
        if (!attemptMatchesAcceptedRecordV1(attempt, current)) {
          return { kind: "stale", stage: "basis" };
        }
        if (signal.aborted) return { kind: "cancelled", stage: "basis" };
        if (
          assessed.assessment.policy.gateRuleEpoch !== policyBasis.gateRuleEpoch ||
          assessed.assessment.policy.policyContextId !== policyBasis.policyContextId ||
          assessed.assessment.preparedId !== revision.preparedId ||
          !sameProjection(assessed.assessment.occurrence, projected)
        ) {
          return { kind: "refused", reason: "assessment-changed" };
        }
        if (assessed.kind === "confirmation-required") {
          if (confirmation === undefined)
            return { kind: "refused", reason: "missing-confirmation" };
          if (
            confirmation.assessmentId !== assessed.assessment.assessmentId ||
            confirmation.confirmationId.length === 0
          ) {
            return { kind: "refused", reason: "confirmation-mismatch" };
          }
        } else if (
          confirmation !== undefined &&
          ((confirmation.rowRules === undefined && confirmation.renames === undefined) ||
            confirmation.assessmentId !== assessed.assessment.assessmentId ||
            confirmation.confirmationId.length === 0)
        ) {
          return { kind: "refused", reason: "confirmation-mismatch" };
        }
        const handoff = attempt.handoff;
        activeStage = "publication";
        const publication =
          handoff.style === null
            ? undefined
            : projectStylePublicationV1(handoff.style, (delta) => work.stylePublication.push(delta))
                .publication;
        // Only a candidate headed to commit is measured: eject admission prepares and never commits.
        const oversized = saveHistoryObjectRefusalV1(
          revision,
          publication === undefined ? [] : projectStylePublicationObjectLengthsV1(publication),
        );
        if (oversized !== undefined) {
          return { kind: "refused", stage: "commit", diagnostics: [oversized] };
        }
        const admission = acceptedAdmissionProofV3({
          revision: 3,
          preparedRevisionId: revision.preparedId,
          assessment: {
            kind: "admission-assessment",
            admissionAssessmentId: assessed.assessment.assessmentId,
          },
          ...(confirmation === undefined ? {} : { confirmationId: confirmation.confirmationId }),
          ...(confirmation?.rowRules === undefined ? {} : { rowRules: confirmation.rowRules }),
          ...(confirmation?.renames === undefined ? {} : { renames: confirmation.renames }),
        });
        const currentEndpoint =
          current === null
            ? undefined
            : Object.freeze({
                head: current.head,
                sourceManifestId: current.sourceManifestId,
                projectAssetManifestId: current.projectAssetManifestId,
                normalizedProjectRevisionId: current.normalizedProjectRevisionId,
                acceptedRevisionId: current.acceptedRevisionId,
              });
        const nextEndpoint = Object.freeze({
          head: projected.head,
          sourceManifestId: projected.sourceManifestId,
          projectAssetManifestId: projected.projectAssetManifestId,
          normalizedProjectRevisionId: projected.normalizedProjectRevisionId,
          acceptedRevisionId: projected.acceptedRevisionId,
        });
        const authoredSiteAttempt = input.preparation.authoredSiteAttempt(revision, projected);
        if (authoredSiteAttempt === undefined) {
          throw new TypeError("prepared revision has no verifier-owned authored-site attempt");
        }
        const sourceTransition = sourceCompleteAcceptedTransitionV3(
          projected.kind === "opening"
            ? { revision: 3, kind: "opening", from: null, to: nextEndpoint }
            : {
                revision: 3,
                kind: "successor",
                from: currentEndpoint!,
                to: nextEndpoint,
                correspondenceId: authoredSiteAttempt.target.correspondenceId!,
              },
        );
        const sourceTarget = certifiedSourceTargetV1({
          revision: 1,
          head: projected.head,
          acceptedRevisionId: projected.acceptedRevisionId,
          acceptedTransitionId: sourceTransition.transitionId,
          rosterId: authoredSiteAttempt.target.rosterId,
          ...(sourceTransition.kind === "successor"
            ? { correspondenceId: sourceTransition.correspondenceId }
            : {}),
        });
        const deliveryIntent =
          input.delivery === undefined
            ? undefined
            : projectDeliveryIntentV4(
                await workTimedAsync("gate.commit.delivery-build", async () =>
                  input.delivery!.build({
                    prepared: revision,
                    occurrence: projected,
                    sourceTarget,
                    expectedWorkspaceRevision:
                      attempt.request.kind === "native-reconciliation"
                        ? attempt.request.workspaceRevision.ref
                        : undefined,
                    observeWork: (delta) =>
                      work.deliveryPublication.push(Object.freeze({ ...delta })),
                  }),
                ),
              );
        const artifacts =
          deliveryIntent === undefined || input.delivery === undefined
            ? []
            : (
                await input.delivery.artifacts({
                  prepared: revision,
                  occurrence: projected,
                  intent: deliveryIntent,
                  observeWork: (delta) =>
                    work.deliveryPublication.push(Object.freeze({ ...delta })),
                })
              ).map((artifact) => Object.freeze({ kind: "artifact" as const, ...artifact }));
        const artifactAuthority = artifactAuthorityIdsOfFactsV1(handoff.facts);
        activeStage = "commit";
        const committed = await workTimedAsync("gate.commit.history", () =>
          input.history.commit(
            {
              occurrenceRequest: revision.occurrenceRequest,
              occurrence: projected,
              prepared: revision,
              normalized: handoff.facts.normalized,
              assessment: assessed.assessment,
              admission,
              artifactAuthority,
              ...(publication === undefined ? {} : { stylePublication: publication }),
              ...(deliveryIntent === undefined ? {} : { deliveryIntent }),
              authoredSiteAttempt,
              sidecars: Object.freeze([...artifacts]),
              revisionMetadata,
              origin,
              ...(invocation === undefined ? {} : { invocation }),
              ...(candidate.restoreProvenance === undefined
                ? {}
                : { restoreProvenance: candidate.restoreProvenance }),
              ...(candidate.libraryChange === undefined
                ? {}
                : { libraryChange: candidate.libraryChange }),
            },
            signal,
            overlap,
          ),
        );
        if (committed.kind === "accepted") committedRecord = committed;
        recordHistoryWork(work, "commit", committed.work);
        if (committed.kind === "accepted") {
          workMark("gate.accepted", { seq: committed.accepted.head.seq });
          const { work: _historyWork, ...outcome } = committed;
          return outcome;
        }
        if (committed.kind === "held" || committed.kind === "refused") {
          return { kind: committed.kind, stage: "commit", diagnostics: committed.diagnostics };
        }
        if (committed.kind === "stale" || committed.kind === "cancelled") {
          return { kind: committed.kind, stage: "commit" };
        }
        throw new TypeError("accepted history returned an unknown commit outcome");
      } catch (error) {
        const diagnostics = [finalCoordinatorFault(error)];
        return committedRecord === undefined
          ? { kind: "held", stage: activeStage, diagnostics }
          : { kind: "held-after-commit", stage: "commit", diagnostics, accepted: committedRecord };
      }
    };

    let result = await run();
    const revision = attempt.handoff.revision;
    const settlementDiagnostics = await settlePrepared(
      revision,
      committedRecord === undefined
        ? { kind: "not-committed", preparedRevisionId: revision.preparedId }
        : {
            kind: "committed",
            preparedRevisionId: revision.preparedId,
            acceptedRevisionId: committedRecord.accepted.acceptedRevisionId,
          },
      work,
    );
    const invalidationDiagnostics: unknown[] = [];
    const currentAfterCommit = input.history.accepted();
    for (const pending of [...pendingAttempts.values()]) {
      if (
        ("gate" in pending && attemptMatchesAcceptedRecordV1(pending, currentAfterCommit)) ||
        !forgetAttempt(pending)
      )
        continue;
      const diagnostics = await settlePrepared(
        pending.candidate.prepared,
        {
          kind: "not-committed",
          preparedRevisionId: pending.candidate.prepared.preparedId,
        },
        work,
      );
      if (diagnostics !== undefined) invalidationDiagnostics.push(...diagnostics);
    }
    const terminalSettlementDiagnostics = Object.freeze([
      ...(settlementDiagnostics ?? []),
      ...invalidationDiagnostics,
    ]);
    if (terminalSettlementDiagnostics.length > 0) {
      result =
        committedRecord === undefined
          ? { kind: "held", stage: "settlement", diagnostics: terminalSettlementDiagnostics }
          : {
              kind: "held-after-commit",
              stage: "settlement",
              accepted: committedRecord,
              diagnostics: [
                ...(result.kind === "held-after-commit" ? result.diagnostics : []),
                ...terminalSettlementDiagnostics,
              ],
            };
    }
    return Object.freeze({
      ...result,
      work: frozenProjectAuthoringWork(work),
    }) as ProjectAuthoringCommitAttemptV2;
  };

  const recover = async (
    request:
      | ({ readonly kind: "accepted-revision" } & Parameters<
          ProjectAuthoringCoordinator["recoverAccepted"]
        >[0])
      | ({ readonly kind: "native-reconciliation" } & Parameters<
          ProjectAuthoringCoordinator["recoverNative"]
        >[0]),
    signal: AbortSignal,
  ): Promise<ProjectAuthoringRecoveryAttemptV2> => {
    const work = mutableProjectAuthoringWork();
    const finish = (
      outcome: ProjectAuthoringRecoveryAttemptV2["outcome"],
    ): ProjectAuthoringRecoveryAttemptV2 =>
      Object.freeze({
        outcome,
        work: Object.freeze({
          history: Object.freeze([...work.history]),
          nativeInput: Object.freeze([...work.nativeInput]),
          preparation: Object.freeze([...work.preparation]),
        }),
      });
    const stale = () => finish({ kind: "stale", repair: { kind: "refresh-project-snapshot" } });
    try {
      if (disposed) {
        return finish({
          kind: "held",
          diagnostics: Object.freeze([
            finalCoordinatorFault(new TypeError("project authoring lifecycle is disposed")),
          ]),
        });
      }
      if (!COLD_REASONS.includes(request.reason))
        throw new TypeError("unknown project recovery reason");
      if (signal.aborted) return finish({ kind: "cancelled" });
      let basis: RecoveryBasis;
      if (request.kind === "native-reconciliation") {
        const loaded = await loadRequest(request.request, work, "recovery");
        if (loaded.kind === "stale") return stale();
        if (loaded.kind === "held") return finish(loaded);
        if (loaded.request.kind !== "native-reconciliation") {
          throw new TypeError("native recovery requires the exact native request");
        }
        if (
          loaded.request.sourceObservation.kind === "observation-gap" &&
          request.reason !== "observation-gap"
        ) {
          throw new TypeError("gapped native evidence requires explicit observation-gap recovery");
        }
        basis = Object.freeze({ kind: "native-reconciliation", request: loaded.request });
      } else {
        const accepted = input.history.accepted();
        if (
          accepted === null ||
          accepted.acceptedRevisionId !== request.snapshot.accepted.acceptedRevisionId ||
          accepted.acceptedRecordId !== request.snapshot.accepted.acceptedRecordId
        )
          return stale();
        validateProjectSnapshotV3(request.snapshot, accepted);
        const derivationContext = decodeResolvedDerivationContextV1(
          encodeResolvedDerivationContextV1(request.derivationContext),
        );
        basis = Object.freeze({
          kind: "accepted-revision",
          acceptedRevision: accepted,
          derivationContext,
        });
      }
      if (signal.aborted) return finish({ kind: "cancelled" });
      const result = await withPreparationHistoryWork(work, () =>
        input.preparation.preparer.recover(basis, request.reason, signal),
      );
      work.preparation.push(result.work);
      if (disposed) {
        return finish({
          kind: "held",
          diagnostics: Object.freeze([
            finalCoordinatorFault(
              new TypeError("project authoring lifecycle was disposed during recovery"),
            ),
          ]),
        });
      }
      if (result.outcome.kind === "recovered" && result.outcome.facts.kind !== basis.kind) {
        throw new TypeError("project recovery omitted a required accepted or acknowledged role");
      }
      return finish(result.outcome);
    } catch (error) {
      return finish({ kind: "held", diagnostics: [finalCoordinatorFault(error)] });
    }
  };
  // A write runs from its assessment (its operations, then preparation) through its commit; the
  // restart snapshot's timed flush, a synchronous store write, waits for it. The hold spans the
  // running body only: callers queue bodies (the Session FIFO, the host lifecycle queue) before
  // these wrappers run, so a queued write never holds.
  const asWrite =
    <A extends unknown[], R>(operation: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const release = input.preparation.holdAnalysisSnapshot();
      try {
        return await operation(...args);
      } finally {
        release();
      }
    };
  /**
   * A kept attempt never blocks other work: before any assessment or recovery its owner is told
   * (synchronously, so a `take` after it fails) and it is released, as `abandon` releases it. A
   * failed release is not this operation's: the preparation that follows reports what it meets.
   */
  const preemptKept = async (except?: PendingAttemptV1): Promise<void> => {
    for (const [attempt, preempted] of [...keptAttempts]) {
      if (attempt === except || !keptAttempts.delete(attempt)) continue;
      try {
        preempted();
      } catch {
        /* the owner's bookkeeping is not this operation's */
      }
      await releaseAttempt(attempt.candidate);
    }
  };
  const coordinator = Object.freeze<ProjectAuthoringCoordinator>({
    configureOperations(service) {
      if (disposed) throw new TypeError("project authoring lifecycle is disposed");
      if (operationsService !== undefined)
        throw new TypeError("project operations service is already installed");
      operationsService = service;
    },
    assess: asWrite(async (request, signal) => {
      // A call's own preparation derives from its kept attempt instead of preempting it.
      const kept =
        request.derivationBasis === undefined ||
        (request.kind !== "project-operations" && request.kind !== "project-source")
          ? undefined
          : attemptsByCandidate.get(request.derivationBasis);
      const basis = kept !== undefined && keptAttempts.has(kept) ? kept : undefined;
      if (basis !== undefined) derivationBases.add(basis);
      await preemptKept(basis);
      return assess(request, signal, undefined, undefined, basis);
    }),
    recoverAccepted: async (request, signal) => {
      await preemptKept();
      return recover({ ...request, kind: "accepted-revision" }, signal);
    },
    recoverNative: async (request, signal) => {
      await preemptKept();
      return recover({ ...request, kind: "native-reconciliation" }, signal);
    },
  });
  const lifecycle = Object.freeze<ProjectAuthoringLifecycleV1>({
    abandon: releaseAttempt,
    keep(candidate, preempted) {
      const attempt = attemptsByCandidate.get(candidate);
      if (attempt === undefined || pendingAttempts.get(attempt.attempt) !== attempt) return false;
      keptAttempts.set(attempt, preempted);
      return true;
    },
    take(candidate) {
      const attempt = attemptsByCandidate.get(candidate);
      return attempt !== undefined && keptAttempts.delete(attempt);
    },
    async dispose() {
      disposed = true;
      const released: ProjectAuthoringAttemptReleaseV1[] = [];
      for (const attempt of [...pendingAttempts.values()]) {
        released.push(await releaseAttempt(attempt.candidate));
      }
      return Object.freeze(released);
    },
  });
  PROJECT_AUTHORING_COMMITTERS.set(coordinator, asWrite(commitInFifo));
  PROJECT_AUTHORING_LIFECYCLES.set(coordinator, lifecycle);
  return coordinator;
}
