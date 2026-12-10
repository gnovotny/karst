/** Native workspace surface. */
export {
  createNativeWorkspaceBindingV2,
  workspaceAdvancedPastAcknowledgedHeadV2,
} from "./native-workspace-binding.js";
export { createNativeChokidarWorkspaceBindingV2 } from "./native-chokidar-workspace-binding.js";
export type { ManagedNativeWorkspaceBindingV2 } from "./native-chokidar-workspace-binding.js";
export type {
  NativeAcceptedSnapshotV2,
  NativeWorkspaceAcceptedInstallationAttemptV2,
  NativeWorkspaceBindingAttemptWorkV2,
  NativeWorkspaceBindingDependenciesV2,
  NativeWorkspaceBindingStatusV2,
  NativeWorkspaceBindingV2,
  NativeWorkspaceCaptureAttemptV2,
  NativeWorkspaceContentInstallationObserverV2,
  NativeWorkspaceContentInstallerV2,
  NativeWorkspaceCaptureWorkV2,
  NativeWorkspaceSnapshotterV2,
} from "./native-workspace-binding-contracts.js";
export {
  createPortableSavedWorkspaceSnapshotterV2,
  createPortableSavedWorkspaceSnapshotterV2WithFs,
  nodeWorkspaceReadFs,
} from "./portable-workspace-snapshotter.js";
export {
  nativeWorkspaceAcceptedInstallationPlanV2,
  nativeWorkspaceCapturedRestorationPlanV2,
} from "./native-workspace-installation.js";
export type { NativeWorkspaceContentInstallationPlanV2 } from "./native-workspace-installation.js";
export type { AcceptedNativeInstallationMaterialV1 } from "./accepted-project-history/native-installation-material.js";
export { acceptedNativeInstallationMaterialOfV1 } from "./accepted-project-history/native-installation-material.js";
export {
  createProcessWorkspaceLeaseManager,
  FsAttachmentMetadataStore,
  nodeAttachmentMetadataFileSystem,
} from "./workspace-lease.js";
export type {
  AttachmentMetadata,
  AttachmentMetadataStore,
  CanonicalManagedWorkspaceRoot,
  ManagedWorkspaceRoot,
  WorkspaceLease,
  WorkspaceLeaseFailureReason,
  WorkspaceLeaseManager,
  WorkspaceLeaseResult,
} from "./workspace-lease.js";
export type { ProjectContentBlobStore } from "./source-blob-store.js";
export {
  FsProjectContentBlobStore,
  MemoryProjectContentBlobStore,
  nodeSourceBlobFileSystem,
} from "./source-blob-store.js";
export {
  FsProjectContentAcknowledgementStore,
  MemoryProjectContentAcknowledgementStore,
  nodeSourceAcknowledgementFileSystem,
} from "./source-acknowledgement-store.js";
export type {
  InstallationResult,
  InstallerRefusal,
  InstallReceipt,
} from "./source-plan-adapters.js";
