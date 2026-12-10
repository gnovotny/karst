import type { FinalProjectHeadRefV2 } from "../project-preparation-foundation.js";
import type {
  MilestoneHistoryPageV1,
  MilestoneMemberHistoryPageV1,
  ProjectMilestoneSummaryV1,
  ProjectViewSelectionV1,
  RevisionAnnotationV1,
  RevisionHistoryPageV1,
} from "../project-history-metadata.js";
import type {
  AcceptedProjectRevisionSelectorV2,
  AcceptedProjectRevisionV3,
} from "../project-revision-values.js";
import type { AcceptedHistoryEvidenceV2, AcceptedUserHistoryEvidenceV1 } from "./evidence.js";
// Content-addressed correspondence index decoding; rows are separate durable module parts.
export { decodeRetainedAcceptedProjectCorrespondence } from "./objects.js";
export { deliveryInterpretedArtifactKindsV1 } from "../project-revision-codecs.js";
export type { LoadedAcceptedCorrespondenceV1 } from "./history.js";
export { verifyAcceptedHistoryEvidence, verifyAcceptedUserHistoryEvidence } from "./evidence.js";
export type {
  AcceptedHistoryEvidenceV2,
  AcceptedHistoryEvidenceSelector,
  AcceptedUserHistoryEvidenceV1,
} from "./evidence.js";
import type { LoadedAcceptedProjectMaterialV2, NativeAcceptedProjectHistory } from "./history.js";
import type { CatalogRecordV1 } from "@karst/nf-core";
export { AcceptedProjectHistoryRecoveryError } from "./history.js";
export { acceptedModuleNfV1 } from "./accepted-module-nf.js";

export interface AcceptedProjectHistoryReadOnlySelector extends AcceptedProjectRevisionSelectorV2 {
  readonly head: FinalProjectHeadRefV2;
}

export interface AcceptedProjectHistoryReadOnly {
  /** The source mode this history recorded when created. */
  readonly nativeFilesystem: boolean;
  readonly readHistoryPage: (input: {
    readonly limit: number;
    readonly cursor?: { readonly observationVersion: number; readonly beforeSequence: number };
  }) => Promise<RevisionHistoryPageV1>;
  readonly readMilestonesPage: (input: {
    readonly limit: number;
    readonly cursor?: string;
  }) => Promise<MilestoneHistoryPageV1>;
  readonly readMilestoneMembersPage: (input: {
    readonly milestoneId: string;
    readonly limit: number;
    readonly cursor?: { readonly observationVersion: number; readonly afterSequence: number };
  }) => Promise<MilestoneMemberHistoryPageV1>;
  readonly readRevisionAnnotation: (
    selector: AcceptedProjectRevisionSelectorV2,
  ) => Promise<RevisionAnnotationV1 | null>;
  readonly readMilestone: (id: string) => Promise<ProjectMilestoneSummaryV1 | null>;
  readonly readDefaultMilestoneId: () => Promise<string | null>;
  readonly readViewSelection: () => Promise<ProjectViewSelectionV1>;
  readonly currentSelector: () => AcceptedProjectHistoryReadOnlySelector | null;
  readonly loadAcceptedRevision: (
    selector: AcceptedProjectRevisionSelectorV2,
  ) => Promise<AcceptedProjectRevisionV3>;
  readonly loadAcceptedRevisionMaterial: (
    selector: AcceptedProjectRevisionSelectorV2,
  ) => Promise<AcceptedProjectHistoryReadOnlyLoadedRevision>;
  readonly loadEvidence: (
    selector: AcceptedProjectHistoryReadOnlySelector,
  ) => Promise<AcceptedHistoryEvidenceV2>;
  readonly loadUserHistoryEvidence: (
    selector: AcceptedProjectHistoryReadOnlySelector,
  ) => Promise<AcceptedUserHistoryEvidenceV1>;
  readonly deliveryStatus: () => ReturnType<NativeAcceptedProjectHistory["deliveryStatus"]>;
  readonly newestDeliveredSelector: () => ReturnType<
    NativeAcceptedProjectHistory["newestDeliveredSelector"]
  >;
  /** See `AcceptedProjectHistory.readCatalogRecords`. */
  readonly readCatalogRecords: (digests: readonly string[]) => ReadonlyMap<string, CatalogRecordV1>;
  readonly close: () => Promise<void>;
}

/** The exact accepted value and fully verified retained material for read-only consumers. */
export interface AcceptedProjectHistoryReadOnlyLoadedRevision {
  readonly accepted: AcceptedProjectRevisionV3;
  readonly material: LoadedAcceptedProjectMaterialV2;
}
