import type { CandidateKey } from "@karst/atlas";

import type {
  FinalProjectAuthoringRequestV1,
  ProjectAuthoring,
  ProjectAuthoringAttemptWorkV2,
  ProjectAuthoringConfirmationV2,
  ProjectAuthoringCoordinator,
  ProjectAuthoringRecoveryWorkV2,
} from "./project-authoring.js";
import type {
  ProjectContentAcknowledgementStore,
  ProjectContentAcknowledgementV2,
  SavedProjectAssetV1,
  SavedProjectSourceV2,
  SavedWorkspaceCaptureV2,
  SavedWorkspaceRevisionV2,
  WorkspaceRevisionRefV2,
} from "./project-preparation-foundation.js";
import type { AcceptedNativeInstallationMaterialV1 } from "./accepted-project-history/native-installation-material.js";
import type {
  NativeWorkspaceContentInstallationPlanV2,
  NativeWorkspaceAcceptedInstallationWorkV2,
} from "./native-workspace-installation.js";
import type { StableCaptureWork } from "./project-revision-preparer.js";
import type {
  AcceptedProjectRevisionV3,
  ColdReason,
  ResolvedDerivationContextV1,
} from "./project-revision-values.js";
import type { ProjectContentBlobStore } from "./source-blob-store.js";
import type { WorkspaceLease } from "./workspace-environment-contracts.js";
import type { InstallationResult } from "./source-plan-adapters.js";

/** Physical full-capture work, kept separate from canonical saved-input work. */
export interface NativeWorkspaceFilesystemCaptureWorkV2 {
  readonly attemptsStarted: number;
  readonly directoriesRead: number;
  readonly entriesEnumerated: number;
  readonly sourceFilesEnumerated: number;
  readonly sourceBytesEnumerated: number;
  readonly sourceFilesRead: number;
  readonly sourceBytesRead: number;
  readonly sourceFilesHashed: number;
  readonly sourceBytesHashed: number;
  readonly assetFilesEnumerated: number;
  readonly assetBytesEnumerated: number;
  readonly assetFilesRead: number;
  readonly assetBytesRead: number;
  readonly assetFilesHashed: number;
  readonly assetBytesHashed: number;
}

export interface NativeWorkspaceCaptureWorkV2 {
  readonly filesystem: NativeWorkspaceFilesystemCaptureWorkV2;
  readonly canonicalization: Readonly<StableCaptureWork>;
}

type NativeWorkspaceCaptureOutcomeV2 =
  | SavedWorkspaceCaptureV2
  | { readonly kind: "held"; readonly diagnostics: readonly unknown[] };

export interface NativeWorkspaceCaptureAttemptV2 {
  readonly outcome: NativeWorkspaceCaptureOutcomeV2;
  readonly work: NativeWorkspaceCaptureWorkV2;
}

type NativeWorkspaceVerificationOutcomeV2 =
  | { readonly kind: "current" }
  | { readonly kind: "changed" }
  | { readonly kind: "cancelled" }
  | {
      readonly kind: "transient-failure";
      readonly reason: "file-io" | "unstable-snapshot";
    }
  | { readonly kind: "held"; readonly diagnostics: readonly unknown[] };

export interface NativeWorkspaceVerificationAttemptV2 {
  readonly outcome: NativeWorkspaceVerificationOutcomeV2;
  readonly work: NativeWorkspaceCaptureWorkV2;
}

export interface NativeWorkspaceSnapshotterV2 {
  captureSavedRevision(signal: AbortSignal): Promise<NativeWorkspaceCaptureAttemptV2>;
  verifyCurrent(
    expected: SavedWorkspaceRevisionV2,
    signal: AbortSignal,
  ): Promise<NativeWorkspaceVerificationAttemptV2>;
  close(): Promise<void>;
}

export interface NativeWorkspaceCaptureIdentityV2 {
  readonly workspace: WorkspaceRevisionRefV2;
}

export interface NativeAcceptedSnapshotV2 {
  readonly accepted: AcceptedProjectRevisionV3;
  readonly derivationContext: ResolvedDerivationContextV1;
}

export interface NativeWorkspaceAcknowledgementWorkV2 {
  readonly phase: "load-acknowledged-input" | "settle-acknowledgement";
  readonly loadsStarted: number;
  readonly loadsCompleted: number;
  readonly sourceBlobReadsStarted: number;
  readonly sourceBlobReadsCompleted: number;
  readonly assetBlobReadsStarted: number;
  readonly assetBlobReadsCompleted: number;
  readonly sourceBlobPutsStarted: number;
  readonly sourceBlobPutsCompleted: number;
  readonly assetBlobPutsStarted: number;
  readonly assetBlobPutsCompleted: number;
  readonly advancesStarted: number;
  readonly advancesCompleted: number;
}

export interface NativeWorkspaceBindingAttemptWorkV2 {
  readonly capture: readonly NativeWorkspaceCaptureWorkV2[];
  readonly authoring: readonly ProjectAuthoringAttemptWorkV2[];
  readonly acknowledgement: readonly NativeWorkspaceAcknowledgementWorkV2[];
  readonly recovery: readonly ProjectAuthoringRecoveryWorkV2[];
}

type NativeWorkspaceBindingPhaseV2 =
  | "attaching"
  | "synchronized"
  | "assessing"
  | "awaiting-confirmation"
  | "cold-required"
  | "acknowledgement-required"
  | "refused"
  | "stale"
  | "cancelled"
  | "paused"
  | "held"
  | "detached";

interface NativeWorkspaceConfirmationRequirementV2 {
  readonly assessmentId: `aa2_b3:${string}`;
}

export interface NativeWorkspaceBindingStatusV2 {
  readonly phase: NativeWorkspaceBindingPhaseV2;
  readonly workspace: WorkspaceRevisionRefV2 | null;
  readonly accepted: Readonly<
    Pick<AcceptedProjectRevisionV3, "acceptedRevisionId" | "acceptedRecordId" | "head">
  > | null;
  readonly acknowledgement: ProjectContentAcknowledgementV2 | null;
  readonly candidateKey: CandidateKey | null;
  readonly confirmation: NativeWorkspaceConfirmationRequirementV2 | null;
  readonly coldReason: ColdReason | null;
  readonly diagnostics: readonly unknown[];
  readonly work: NativeWorkspaceBindingAttemptWorkV2;
}

type NativeWorkspaceSynchronizationOutcomeV2 =
  | "synchronized"
  | "not-synchronized"
  | "cancelled"
  | "held";

/**
 * A current, read-only synchronization proof. `status` remains the last completed
 * lifecycle observation; `outcome`, `diagnostics`, and `work` belong to this query.
 */
export interface NativeWorkspaceSynchronizationQueryV2 {
  readonly outcome: NativeWorkspaceSynchronizationOutcomeV2;
  readonly status: NativeWorkspaceBindingStatusV2;
  readonly diagnostics: readonly unknown[];
  readonly work: NativeWorkspaceBindingAttemptWorkV2;
}

export type NativeWorkspaceBindingConfirmationV2 = ProjectAuthoringConfirmationV2;

export interface NativeWorkspaceContentInstallerV2 {
  install(
    plan: NativeWorkspaceContentInstallationPlanV2,
    signal: AbortSignal,
    observe: NativeWorkspaceContentInstallationObserverV2,
  ): Promise<InstallationResult>;
}

export interface NativeWorkspaceContentInstallationWorkV2 {
  readonly scansStarted: number;
  readonly scansCompleted: number;
  readonly directoriesRead: number;
  readonly entriesEnumerated: number;
  readonly filesRead: number;
  readonly bytesRead: number;
  readonly hashesStarted: number;
  readonly hashesCompleted: number;
  readonly workspaceIdsStarted: number;
  readonly workspaceIdsCompleted: number;
  readonly mutationsStarted: number;
  readonly mutationsCompleted: number;
  readonly bytesWritten: number;
  readonly deletesCompleted: number;
}

export type NativeWorkspaceContentInstallationObserverV2 = (
  operation:
    | "scan-started"
    | "scan-completed"
    | "directory-read"
    | "entry-enumerated"
    | "file-read"
    | "hash-started"
    | "hash-completed"
    | "workspace-id-started"
    | "workspace-id-completed"
    | "mutation-started"
    | "mutation-completed"
    | "delete-completed",
  byteLength?: number,
) => void;

export interface NativeWorkspaceAcceptedInstallationAttemptV2 {
  readonly status: NativeWorkspaceBindingStatusV2;
  /** True only after this install attempt verified exact accepted, acknowledgement, and workspace. */
  readonly verifiedSynchronization: boolean;
  /**
   * True only when this attempt stopped because the folder holds a save newer than this exact
   * accepted head's durable acknowledgement. Native authoring observes that save; it is not an
   * installation hold, and the attempt never writes over it.
   */
  readonly workspaceAdvanced: boolean;
  readonly installation: InstallationResult | null;
  readonly targetWork: NativeWorkspaceAcceptedInstallationWorkV2;
  readonly installerWork: NativeWorkspaceContentInstallationWorkV2;
}

export interface NativeWorkspaceBindingV2 {
  start(signal?: AbortSignal): Promise<NativeWorkspaceBindingStatusV2>;
  /**
   * `changedOnly` (a hint that only looks for a write the watcher dropped): while the status is a
   * verdict on the last capture and the folder verifies equal to it, nothing is reconciled and the
   * status stays as it is.
   */
  refresh(signal?: AbortSignal, changedOnly?: boolean): Promise<NativeWorkspaceBindingStatusV2>;
  /** Stop native authoring; refreshes still observe saved bytes without acquiring write authority. */
  pause(): NativeWorkspaceBindingStatusV2;
  /** Re-enable native authoring; callers may omit immediate reconciliation after a refused control. */
  resume(signal?: AbortSignal, reconcile?: boolean): Promise<NativeWorkspaceBindingStatusV2>;
  /**
   * While paused, fence accepted installation against `revision`, a capture the gate admitted
   * and committed as the accepted head (a held start's repair). Paused refreshes never replace the
   * fence, so without this the head's installation would fence against an older capture. The
   * folder holds what the head records, so installation acknowledges it without writing.
   */
  adoptAdmittedCapture(revision: SavedWorkspaceRevisionV2): Promise<NativeWorkspaceBindingStatusV2>;
  confirm(
    confirmation: NativeWorkspaceBindingConfirmationV2,
    signal?: AbortSignal,
  ): Promise<NativeWorkspaceBindingStatusV2>;
  installAccepted(
    input: {
      readonly material: AcceptedNativeInstallationMaterialV1;
      readonly installer: NativeWorkspaceContentInstallerV2;
    },
    signal?: AbortSignal,
  ): Promise<NativeWorkspaceAcceptedInstallationAttemptV2>;
  /** Proves current synchronization without authoring, installation, or acknowledgement writes. */
  querySynchronization(signal?: AbortSignal): Promise<NativeWorkspaceSynchronizationQueryV2>;
  /** Returns the last completed lifecycle observation; use querySynchronization for current proof. */
  status(): NativeWorkspaceBindingStatusV2;
  /** Publishes completed lifecycle observations; use querySynchronization for current proof. */
  subscribe(listener: (status: NativeWorkspaceBindingStatusV2) => void): () => void;
  detach(): Promise<NativeWorkspaceBindingStatusV2>;
}

export type NativeAuthoringRequestV2 = Extract<
  FinalProjectAuthoringRequestV1,
  { readonly kind: "native-reconciliation" }
>;

export interface NativeWorkspaceBindingDependenciesV2 {
  readonly lease: WorkspaceLease;
  readonly snapshotter: NativeWorkspaceSnapshotterV2;
  readonly authoring: ProjectAuthoring;
  readonly recovery: Pick<ProjectAuthoringCoordinator, "recoverNative">;
  readonly acceptedSnapshot: () => Promise<NativeAcceptedSnapshotV2 | null>;
  readonly acknowledgements: ProjectContentAcknowledgementStore;
  readonly contentBlobs: ProjectContentBlobStore;
  /**
   * Vendor the URL imports a saved edit was refused for (KST_URL_IMPORT_NOT_VENDORED) as a
   * dependency change. `vendored`: the refusal reports `diagnostics` (KST_URL_IMPORTS_NOW_VENDORED) in place of its
   * KST_URL_IMPORT_NOT_VENDORED rows and the binding assesses the folder again; `failed`: they replace those rows.
   */
  readonly vendorUrlImports?: (urls: readonly string[]) => Promise<{
    readonly kind: "vendored" | "failed";
    readonly diagnostics: readonly unknown[];
  }>;
}

export interface NativeWorkspaceAcknowledgedContentV2 {
  readonly acknowledgement: ProjectContentAcknowledgementV2;
  readonly sources: readonly SavedProjectSourceV2[];
  readonly assets: readonly SavedProjectAssetV1[];
}
