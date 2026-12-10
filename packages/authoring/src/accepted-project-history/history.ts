import {
  PROJECT_ANALYSIS_ENTRY_CODEC_V2,
  PROJECT_ANALYSIS_ENTRY_NAMESPACE_V2,
  PROJECT_ANALYSIS_SNAPSHOT_EPOCH_V2,
  createProjectAnalysisSnapshotPagesV2,
  decodeProjectAnalysisSnapshotV2,
  encodeProjectAnalysisSnapshotV2,
  type ProjectAnalysisSnapshotLoadV2,
  type ProjectAnalysisSnapshotStoreV2,
  type ProjectAnalysisSnapshotV2,
} from "../project-analysis-snapshot-v2.js";
import { isDeepStrictEqual } from "node:util";
import {
  issueAcceptedNativeInstallationMaterialV1,
  type AcceptedNativeInstallationMaterialV1,
} from "./native-installation-material.js";
import { BrowserStorageQuotaError } from "@karst/os";
import {
  captureMilestoneAssignmentV1,
  formatRevisionTitleV1,
  parseStoredRevisionAnnotationV1,
  resolveRevisionMetadataV1,
  type MilestoneHistoryPageV1,
  type MilestoneMemberHistoryPageV1,
  type HistoryMutationV1,
  type HistoryMutationResultV1,
  type LibraryChangeV1,
  type PendingRevisionMetadataV1,
  type ProjectMilestoneSummaryV1,
  type ProjectViewSelectionV1,
  type RestoreProvenanceV1,
  type RevisionAnnotationV1,
  type RevisionHistoryPageV1,
  type RevisionOriginV1,
  type RevisionTitleInputV1,
  type SourceInvocationKeyV1,
} from "../project-history-metadata.js";
import { HistoryMetadataError } from "./annotations.js";
import {
  canonicalBytewiseCompare,
  hashCanonicalId,
  isCanonicalId,
  lengthPrefixedBytes,
  lengthPrefixedUtf8,
} from "@karst/crypto";
import { reuseAssertEnabled, workCount, workEnd, workStart, workTimed } from "@karst/crypto/work";
import {
  validateAcceptedStyleCheckpointV1,
  type AcceptedStyleStateV1,
  type FinalStyleArtifactV1,
  type FinalStyleCompileInputV2,
  type FinalStyleEvidenceV2,
  type FinalStyleSafetyCertificateV1,
  type StyleAccumulatorEpochV1,
  type StyleCandidateAccumulatorV1,
  type StyledProjectProjectionV3,
} from "@karst/style-engine/final-style-codecs";
import type { AcceptedColdStyleMaterialV1 } from "@karst/style-engine/cold-style-provider";

import {
  decodeDerivedProjectManifestV2,
  decodeNormalizedProjectRevisionV2,
  decodeNormalizedProjectTreeBranchV2,
  decodeNormalizedProjectTreeLeafV2,
  encodeDerivedProjectManifestV2,
  encodeNormalizedProjectRevisionV2,
  encodeNormalizedProjectTreeBranchV2,
  encodeNormalizedProjectTreeLeafV2,
  isIssuedNormalizedProjectTreeNodeV2,
  normalizedProjectRootIdV2,
  lookupNormalizedProjectLeafV2,
  validateDerivedProjectManifestV2,
  validateNormalizedProjectRevisionV2,
  validateNormalizedProjectTreeBranchV2,
  type DerivedProjectManifestV2,
  type NormalizedProjectRevisionV2,
  type NormalizedProjectTreeBranchV2,
  type NormalizedProjectTreeLeafV2,
} from "@karst/nf-transform/final-normalized-project-codecs";
import {
  indexedNormalizedTreeResolverV1,
  registeredNormalizedPublicationTreeV1,
  registerNormalizedPublicationTreeV1,
} from "../normalized-project-tree.js";
import { decodeRetainedStylesheet } from "@karst/style-engine/stylesheet-identity";
import { decodeRetainedNfModule } from "@karst/nf-core/retained-module";
import {
  sourceContentHash,
  sourceContentHashSync,
} from "@karst/nf-transform/project-correspondence";
import {
  catalogRecordDigestOfTextV1,
  catalogRecordOfTextV1,
  decodeNfRecordV1,
  isCanonicalProjectModulePath,
  type CatalogRecordRowV1,
  type CatalogRecordV1,
} from "@karst/nf-core";
import { isPortableLogicalPath } from "@karst/nf-transform/style-dependency";
import {
  ACCEPTED_PROJECT_SOURCE_LIMITS_V1,
  acceptedProjectRevisionIdV2,
  sourceCompleteAcceptedTransitionV3,
  applyCanonicalProjectSourceDelta,
  buildCanonicalProjectSource,
  decodeAcceptedWorkspaceAuthorityV3,
  decodeSourceCompleteAcceptedTransitionV3,
  decodeAcceptedProjectTransitionEndpointV2,
  decodeProjectCorrespondencePartV1,
  readProjectCorrespondenceRowsV1,
  encodeSourceCompleteAcceptedTransitionV3,
  decodeAuthoredSiteLineageWitness,
  encodeAuthoredSiteLineageWitness,
  decodeAuthoredSiteRosterIndexV1,
  validateAuthoredSiteRoster,
  decodeProjectSourceBlob,
  decodeProjectSourceTreeLeaf,
  encodeAcceptedProjectTransitionEndpointV2,
  encodeAcceptedWorkspaceAuthorityV3,
  encodeProjectSourceBlob,
  encodeProjectSourceManifest,
  encodeProjectSourceTreeBranch,
  encodeProjectSourceTreeLeaf,
  encodeProjectSourceTreeRoot,
  projectSourceContentId,
  lookupProjectSource,
  resolveAuthoredSiteAddress,
  validateCertifiedSourceTargetV1,
  ProjectSourceError,
  type AcceptedProjectTransitionEndpointV2,
  type SourceCompleteAcceptedTransitionV3,
  type AuthoredSiteRoster,
  type AuthoredSiteRef,
  type AuthoredDeclarationCandidateEdge,
  type DeclarationCorrespondence,
  type RetainedAuthoredSiteEvidenceVerification,
  type ProjectCorrespondenceIndexV1,
  type DirectProjectCorrespondenceV3,
  type ProjectCorrespondencePartV1,
  projectCorrespondenceIndexOfV1,
  type CompleteCanonicalProjectSourceV1,
  isProjectDependencyPath,
  type ProjectDependencyFileV1,
  type ProjectSourceContentId,
  type ProjectSourceTreeNodeV1,
  type ProjectSourceTreeV1,
  type ProjectSourceUpdateV1,
  type ProjectSourceOperationObserverV1,
  nfRecordClosureBoundTo,
  nfRecordIdBoundTo,
  authoredSiteRosterTreeV1,
  decodePartTreeNodeV1,
  isPartTreeNodeV1,
  projectCorrespondenceTreeV1,
  readPartTreeV1,
  type PartTreeNodeV1,
  type PartTreeRefV1,
  type PartTreeV1,
} from "@karst/atlas";
import {
  acceptedAuthoredSitePublicationFromAttemptV1,
  type VerifiedAcceptedAuthoredSiteAttemptV1,
} from "../accepted-authored-site-attempt.js";

import {
  acceptedAuthoredSiteRootsV1,
  acceptedProjectRevisionV3,
  addedProjectAssetsV1,
  buildProjectAssetTreeV1,
  contentDefinedIdChunks,
  ID_CHUNK_MAX,
  decodeAdmissionAssessmentV2,
  decodeAcceptedAdmissionProofV3,
  decodePreparedRevisionV3,
  decodeProjectAssetTreeLeafV1,
  decodeProspectiveAcceptedOccurrenceRequestV2,
  encodeAdmissionAssessmentV2,
  encodeAcceptedAdmissionProofV3,
  encodeAcceptedProjectRevisionV3,
  encodeEcosystemCandidateIdentityV1,
  encodePreparedRevisionV3,
  encodeProjectAssetManifestV1,
  encodeProjectAssetTreeBranchV1,
  encodeProjectAssetTreeLeafV1,
  encodeProjectDeliveryIntentV4,
  encodeProspectiveAcceptedOccurrenceRequestV2,
  expandProjectDeliveryIntentRootV4,
  ProjectDeliveryIntentChunkMissingError,
  projectDeliveryIntentChunksV4,
  projectDeliveryIntentRootV4,
  isOwnedPreparedRevisionV3,
  isOwnedProspectiveAcceptedOccurrenceRequestV2,
  projectAssetManifestV1,
  projectAssetRootIdV1,
  updateProjectAssetTreeV1,
  validateAcceptedAdmissionProofV3,
  validateAdmissionAssessmentV2,
  validateProjectDeliveryIntentV4,
  deliveryInterpretedArtifactKindsV1,
} from "../project-revision-codecs.js";
import {
  canonicalProjectContentAcknowledgement,
  savedProjectAssetV1,
  type CompleteCanonicalProjectAssetsV1,
  type ProjectContentAcknowledgementV2,
} from "../project-preparation-foundation.js";
import type { ColdPreparationRecoveryAuthorityV1 } from "../project-revision-preparer-join.js";
import type { ColdFactDiagnostic, ColdFactProvider } from "../project-revision-preparer.js";
import { projectStylePublicationAuthorityV1 } from "../project-style-publication.js";
import type {
  AcceptedAdmissionProofV3,
  AcceptedArtifactAuthorityIdsV1,
  AcceptedAuthoredSiteRootsV1,
  AcceptedProjectRevisionSelectorV2,
  AcceptedProjectRevisionV3,
  AdmissionAssessmentV2,
  NativeAcceptedBasisLoadAttemptV2,
  NativeAcceptedBasisSelectorV2,
  PreparedRevisionV3,
  ProjectAssetManifestV1,
  ProjectAssetRefV1,
  ProjectAssetTreeBranchV1,
  ProjectAssetTreeLeafV1,
  ProjectDeliveryIntentRootV4,
  ProjectDeliveryIntentV4,
  ProspectiveAcceptedOccurrenceProjectionV2,
  ProspectiveAcceptedOccurrenceRequestV2,
} from "../project-revision-values.js";
import {
  createFinalAcceptedHistoryWalEntryV3,
  createAcceptedProjectCheckpointDescriptorV2,
  type AcceptedProjectCheckpointDescriptorV2,
  type FinalAcceptedHistoryWalEntryV3,
} from "./codec.js";
import {
  artifactIdIssuedFor,
  artifactIdOfBytes,
  artifactIdsOfBytes,
  GenerationIds,
  LargeObjectReuse,
  pairRetainedArtifacts,
  RecentEntries,
  VerifiedArtifactIds,
  type ArtifactIdScheme,
} from "./content-reuse.js";
import {
  stageVerifiedArtifactPiece,
  admitDurableCanonicalObjectForStaging,
  createAcceptedHistoryObject,
  acceptedHistoryDurableReference,
  encodeDurableProgramObject,
  durableInstallWork,
  durableLoadWork,
  durableOperationWork,
  DurableObjectIntegrityError,
  DurableOperationError,
  decodeAcceptedHistoryStyleObject,
  retainedAcceptedHistoryObjectPayload,
  storedAcceptedHistoryDurableReference,
  type AcceptedHistoryObjectInputV1,
  type AcceptedHistoryObjectV1,
  type DurableAdapterWorkV1,
  type DurableCanonicalObjectV1,
  type DurableObjectFamily,
  decodeRetainedAcceptedProjectCorrespondence,
  decodeRetainedAuthoredSiteRoster,
} from "./objects.js";
import {
  issuedSqliteAcceptedHistoryEntry,
  issuedSqliteAcceptedHistoryObjectPositions,
  ownedSqliteAcceptedHistoryObjectValue,
  retainedSqliteAcceptedHistoryObjectPayload,
  sqliteAcceptedHistoryDurableObject,
  sqliteAcceptedHistoryObject,
  SqliteAcceptedHistoryIndeterminateCommitError,
  SqliteAcceptedHistoryIntegrityError,
  type SqliteAcceptedHistoryCommitInput,
  type SqliteAcceptedHistoryStore,
} from "./sqlite-store.js";
import {
  canonicalText,
  denseArray,
  immutableByteRecord,
  immutableByteRecordSharing,
  sameBytes,
} from "../project-preparation-codec-internal.js";

export type { CanonicalProjectSourceDeltaV1, CompleteCanonicalProjectSourceV1 } from "@karst/atlas";

export interface AcceptedProjectHistoryWorkReport {
  readonly sourceBlobsRead: number;
  readonly sourceBlobsHashed: number;
  readonly sourceBlobsWritten: number;
  readonly sourceManifestNodesRead: number;
  readonly sourceManifestNodesWritten: number;
  readonly assetBlobsRead: number;
  readonly assetBlobsWritten: number;
  readonly assetManifestNodesRead: number;
  readonly assetManifestNodesWritten: number;
  readonly normalizedTreeNodesRead: number;
  readonly normalizedTreeNodesWritten: number;
  readonly nodesRead: number;
  readonly nodesReused: number;
  readonly nodesWritten: number;
  readonly bytesRead: number;
  readonly bytesWritten: number;
  readonly styleObjectsRead: number;
  readonly styleObjectsWritten: number;
  readonly analysisPagesRead: number;
  readonly analysisPagesReused: number;
  readonly analysisPagesWritten: number;
}

/** @internal A restart snapshot load with the history work it performed. */
type AcceptedProjectAnalysisSnapshotLoadV2 = ProjectAnalysisSnapshotLoadV2 & {
  readonly work: AcceptedProjectHistoryWorkReport;
};

/** A retained dependency derivation read (`readDependencyDerivation`). */
type AcceptedDependencyDerivationLoadV1 =
  | { readonly kind: "missing" }
  | { readonly kind: "loaded"; readonly bytes: Uint8Array }
  | { readonly kind: "rejected" };

const DEPENDENCY_DERIVATION_DOMAIN = "dependency-derivation-v1";

/** The id of derivation bytes under their dependency identity. */
function dependencyDerivationId(dependencyIdentity: string, bytes: Uint8Array): string {
  const parts = [
    lengthPrefixedUtf8(DEPENDENCY_DERIVATION_DOMAIN),
    lengthPrefixedUtf8(dependencyIdentity),
    lengthPrefixedBytes(bytes),
  ];
  const preimage = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    preimage.set(part, offset);
    offset += part.byteLength;
  }
  return hashCanonicalId("b3:", preimage);
}

export interface AcceptedHistoryDiagnostic {
  readonly code:
    | "KST_AUTHORING_COORDINATION_FAILED"
    | "KST_HISTORY_INTEGRITY_FAILED"
    | "KST_HISTORY_WRITE_OUTCOME_UNKNOWN"
    | "KST_DELIVERY_PENDING"
    | "KST_BROWSER_STORAGE_QUOTA_EXCEEDED";
  readonly fault: "system" | "user";
  readonly repair: Readonly<{
    readonly id: string;
    readonly params: Readonly<Record<string, unknown>>;
  }>;
}

export interface NormalizedProjectMaterialV2 {
  readonly kind: "module" | "stylesheet";
  readonly id: `b3:${string}`;
  readonly bytes: Uint8Array;
}

const NORMALIZED_MATERIAL_BYTE_LENGTHS = new WeakMap<object, number>();

/**
 * An object's payload without a copy: a view of the private envelope of an object this module
 * owns, otherwise `object.bytes`. The caller must neither write it nor hand it out; whatever it
 * keeps it copies, or reaches only through a getter that returns a detached copy.
 */
const payloadOf = (object: AcceptedHistoryObjectV1): Uint8Array =>
  retainedAcceptedHistoryObjectPayload(object) ?? object.bytes;

/**
 * The closure objects that root a part tree. A trusting closure read stops at them: the trees are
 * read by durable id where a reader needs them, and a commit after a reopen reads the head's tree
 * only down the changed path.
 */
const PART_TREE_HOLDERS: ReadonlySet<string> = new Set(["authored-site-roster", "correspondence"]);
const MAX_DURABLE_ADDRESSES = 1 << 17;
/** Text whose UTF-16 code units are its UTF-8 bytes, so code-unit order is byte order. */
const ASCII_TEXT = /^\p{ASCII}*$/u;

function immutableNormalizedMaterial(
  value: NormalizedProjectMaterialV2,
): NormalizedProjectMaterialV2 {
  const bytes = Uint8Array.from(value.bytes);
  const material = Object.freeze({
    kind: value.kind,
    id: value.id,
    get bytes() {
      return Uint8Array.from(bytes);
    },
  });
  NORMALIZED_MATERIAL_BYTE_LENGTHS.set(material, bytes.byteLength);
  return material;
}

export interface NormalizedProjectPublicationV2 {
  readonly revision: NormalizedProjectRevisionV2;
  readonly manifest: DerivedProjectManifestV2;
  readonly material: readonly NormalizedProjectMaterialV2[];
  readonly nodes: readonly (NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2)[];
}

export interface CanonicalAcceptedStyleObject {
  readonly id: string;
  readonly bytes: Uint8Array;
}

export interface AcceptedStyleStatePublication {
  readonly acceptedStyleStateId: `ass1_b3:${string}`;
  readonly objects: readonly CanonicalAcceptedStyleObject[];
}

interface AcceptedHistorySidecarV2 {
  readonly kind: "artifact";
  readonly id: string;
  readonly bytes: Uint8Array;
}

/**
 * What the last installed commit named, each with its object's address: its artifacts by id, its
 * delivery intent's id-list chunks by chunk id and its retention-tree chunks by first root.
 */
interface CommittedPublicationV1 {
  readonly artifacts: ReadonlyMap<
    string,
    Readonly<{ sidecar: AcceptedHistorySidecarV2; address: string }>
  >;
  readonly intentChunks: ReadonlyMap<string, string>;
  readonly retention: ReadonlyMap<string, Readonly<{ roots: readonly string[]; address: string }>>;
}

type AcceptedAuthoredSitePublicationV1 =
  | Readonly<{
      readonly kind: "opening";
      readonly roster: AuthoredSiteRoster;
    }>
  | Readonly<{
      readonly kind: "successor";
      readonly previousRoster: AuthoredSiteRoster;
      readonly nextRoster: AuthoredSiteRoster;
      readonly declarations: readonly DeclarationCorrespondence[];
      readonly declarationCandidates: readonly AuthoredDeclarationCandidateEdge[];
      readonly retainedEvidence: readonly RetainedAuthoredSiteEvidenceVerification[];
      readonly correspondence: DirectProjectCorrespondenceV3;
    }>;

export interface ProspectiveAcceptedProjectV2 {
  readonly revisionMetadata?: PendingRevisionMetadataV1;
  readonly restoreProvenance?: RestoreProvenanceV1;
  /** A source-target save's key, stored beside the annotation (`lookupInvocation`). */
  readonly invocation?: SourceInvocationKeyV1;
  /** A library swap's revision: its generated title names these libraries. */
  readonly libraryChange?: readonly LibraryChangeV1[];
  /**
   * What made the revision, named by the committing caller. History records `opening` for an
   * opening whatever the caller named, and refuses it for a successor. A `karst` successor changed
   * only Karst's derivation context: its delta names no path, and its generated title is
   * "Karst updated". A `karst` restore (with `restoreProvenance`) is a replay load's reset to the
   * opening, titled "Reset for a replay".
   */
  readonly origin: RevisionOriginV1;
  readonly occurrenceRequest: ProspectiveAcceptedOccurrenceRequestV2;
  readonly occurrence: ProspectiveAcceptedOccurrenceProjectionV2;
  readonly prepared: PreparedRevisionV3;
  readonly normalized: NormalizedProjectPublicationV2;
  readonly assessment: Exclude<AdmissionAssessmentV2, { readonly outcome: "refuse" }>;
  readonly admission: AcceptedAdmissionProofV3;
  /** The prepared owners' client and server artifact authority ids the record stores. */
  readonly artifactAuthority: AcceptedArtifactAuthorityIdsV1;
  readonly stylePublication?: AcceptedStyleStatePublication;
  readonly deliveryIntent?: ProjectDeliveryIntentV4;
  readonly transitionPins?: SourceCompleteAcceptedTransitionV3["pins"];
  readonly authoredSiteAttempt: VerifiedAcceptedAuthoredSiteAttemptV1;
  readonly sidecars?: readonly AcceptedHistorySidecarV2[];
}

type ProspectiveAcceptedOccurrenceAttemptV2 =
  | {
      readonly kind: "projected";
      readonly occurrence: ProspectiveAcceptedOccurrenceProjectionV2;
      readonly work: AcceptedProjectHistoryWorkReport;
    }
  | {
      readonly kind: "stale" | "cancelled";
      readonly work: AcceptedProjectHistoryWorkReport;
    }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [AcceptedHistoryDiagnostic, ...AcceptedHistoryDiagnostic[]];
      readonly work: AcceptedProjectHistoryWorkReport;
    };

export type AcceptedProjectCommitAttemptV2 =
  | {
      readonly kind: "accepted";
      readonly accepted: AcceptedProjectRevisionV3;
      readonly annotationAtAcceptance: RevisionAnnotationV1;
      readonly work: AcceptedProjectHistoryWorkReport;
    }
  | {
      readonly kind: "stale" | "cancelled";
      readonly work: AcceptedProjectHistoryWorkReport;
    }
  | {
      readonly kind: "refused" | "held";
      readonly diagnostics: readonly [AcceptedHistoryDiagnostic, ...AcceptedHistoryDiagnostic[]];
      readonly work: AcceptedProjectHistoryWorkReport;
    };

/**
 * A commit whose durable write waits for its caller (history-commit-off-serving-path §3). The
 * commit first checks the request and builds the revision, writing nothing that claims it stored
 * or current; it then hands `prospective` the revision and runs the write (staging, the COMMIT,
 * the install) once the returned promise settles. The commit's result follows the write.
 */
export interface AcceptedCommitOverlapV1 {
  prospective(value: ProspectiveAcceptedRevisionV1): Promise<void>;
}

/** A revision built but not yet durable: what its delivery reads instead of a history load. */
export interface ProspectiveAcceptedRevisionV1 {
  readonly accepted: AcceptedProjectRevisionV3;
  readonly material: LoadedAcceptedProjectMaterialV2;
  /** Settles once the write ended: true when the revision is stored and current. */
  readonly durable: Promise<boolean>;
}

export type AcceptedProjectProgressEventV1 =
  /** `commit` stored this revision (after its COMMIT) and made it current. */
  | Readonly<{ kind: "acceptance"; accepted: AcceptedProjectRevisionV3 }>
  /** `completeDelivery` recorded this exact revision as delivered. */
  | Readonly<{ kind: "delivered"; accepted: AcceptedProjectRevisionV3 }>;

type RecoveredAcceptedProjectV2 =
  | {
      readonly kind: "recovered";
      readonly accepted: AcceptedProjectRevisionV3 | null;
      readonly work: AcceptedProjectHistoryWorkReport;
    }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [AcceptedHistoryDiagnostic, ...AcceptedHistoryDiagnostic[]];
      readonly work: AcceptedProjectHistoryWorkReport;
    };

/** A loaded revision's correspondence index and parts, decoded once by history. */
export interface LoadedAcceptedCorrespondenceV1 {
  readonly index: ProjectCorrespondenceIndexV1;
  readonly parts: readonly ProjectCorrespondencePartV1[];
}

export interface LoadedAcceptedProjectMaterialV2 {
  readonly source: CompleteCanonicalProjectSourceV1;
  /** Each asset's bytes, read from its `asset` object: the only copy history holds. */
  readonly assets: CompleteCanonicalProjectAssetsV1;
  /** Each asset's path, content id, length and MIME, in `assets` order. */
  readonly assetRefs: readonly ProjectAssetRefV1[];
  readonly normalized: NormalizedProjectPublicationV2;
  readonly deliveryIntent?: ProjectDeliveryIntentV4;
  readonly nativeInstallation?: AcceptedNativeInstallationMaterialV1;
  readonly sidecars: readonly AcceptedHistorySidecarV2[];
  /**
   * A successor's correspondence index and parts, which history decoded (and so hashed) once for
   * this material; readers take these values instead of decoding the stored objects again.
   */
  readonly correspondence?: LoadedAcceptedCorrespondenceV1;
  readonly stylePublication?: AcceptedStyleStatePublication;
}

/**
 * The record made for one sidecar array. History keeps one array per verified artifact that no code
 * writes (the issuer's bound array or its own copy) and passes it again while the artifact's bytes
 * do not change (`VerifiedArtifactIds`), so an artifact an edit leaves alone keeps one record
 * across revisions.
 */
const LOADED_SIDECAR_RECORDS = new WeakMap<Uint8Array, AcceptedHistorySidecarV2>();

/**
 * `value` as retained material, and its byte budget: `byteLength` (the source's and the
 * normalized material's, which history built and froze) plus what this copies or shares.
 */
function immutableLoadedAcceptedProjectMaterial(
  value: LoadedAcceptedProjectMaterialV2,
  byteLength: number,
): Readonly<{
  readonly material: LoadedAcceptedProjectMaterialV2;
  readonly byteLength: number;
}> {
  const ownByteRecord = <T extends Readonly<Record<string, unknown>>>(
    members: T,
    bytes: Uint8Array,
  ): T & { readonly bytes: Uint8Array } => {
    byteLength += bytes.byteLength;
    return immutableByteRecord(members, bytes);
  };
  const ownSidecarRecord = (sidecar: AcceptedHistorySidecarV2): AcceptedHistorySidecarV2 => {
    const bytes = sidecar.bytes;
    const prior = LOADED_SIDECAR_RECORDS.get(bytes);
    if (prior !== undefined && prior.kind === sidecar.kind && prior.id === sidecar.id) {
      byteLength += bytes.byteLength;
      workCount("history.loaded-material.sidecar-bytes-reused", bytes.byteLength);
      return prior;
    }
    // Both callers supply arrays no code writes: canonicalSidecars at acceptance (history's copy
    // or the issuer's bound array) and the private decoded closure at restart. Only detached
    // reads cross the public boundary.
    byteLength += bytes.byteLength;
    const record = Object.freeze({
      kind: sidecar.kind,
      id: sidecar.id,
      get bytes() {
        return bytes.slice();
      },
    });
    LOADED_SIDECAR_RECORDS.set(bytes, record);
    workCount("history.loaded-material.sidecar-bytes-retained", bytes.byteLength);
    return record;
  };
  // These producers already expose frozen records whose byte getters return detached arrays.
  // Reusing them avoids retaining a second copy of every accepted source and normalized module.
  const source = value.source;
  const assets = Object.freeze({
    revision: value.assets.revision,
    assets: Object.freeze(
      value.assets.assets.map((asset) => {
        const recordedLength = "byteLength" in asset ? asset.byteLength : undefined;
        byteLength += typeof recordedLength === "number" ? recordedLength : asset.bytes.byteLength;
        // Asset rows are immutable byte records; share their private bytes so the codec still
        // admits the wrapper's accessor without copying every asset per loaded revision.
        return immutableByteRecordSharing({ path: asset.path }, asset);
      }),
    ),
  });
  const sidecars = Object.freeze(value.sidecars.map(ownSidecarRecord));
  const stylePublication =
    value.stylePublication === undefined
      ? undefined
      : Object.freeze({
          acceptedStyleStateId: value.stylePublication.acceptedStyleStateId,
          objects: Object.freeze(
            value.stylePublication.objects.map((object) =>
              ownByteRecord({ id: object.id }, object.bytes),
            ),
          ),
        });
  return Object.freeze({
    material: Object.freeze({
      source,
      assets,
      assetRefs: value.assetRefs,
      normalized: value.normalized,
      ...(value.deliveryIntent === undefined ? {} : { deliveryIntent: value.deliveryIntent }),
      ...(value.nativeInstallation === undefined
        ? {}
        : { nativeInstallation: value.nativeInstallation }),
      sidecars,
      ...(value.correspondence === undefined ? {} : { correspondence: value.correspondence }),
      ...(stylePublication === undefined ? {} : { stylePublication }),
    }),
    byteLength,
  });
}

type AcceptedProjectRecordLoadAttemptV1 =
  | { readonly kind: "loaded"; readonly value: AcceptedProjectRevisionV3 }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [AcceptedHistoryDiagnostic, ...AcceptedHistoryDiagnostic[]];
    };

type AcceptedProjectRevisionLoadAttemptV2 =
  | {
      readonly kind: "loaded";
      readonly value: AcceptedProjectRevisionV3;
      readonly material: LoadedAcceptedProjectMaterialV2;
      readonly work: AcceptedProjectHistoryWorkReport;
    }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [AcceptedHistoryDiagnostic, ...AcceptedHistoryDiagnostic[]];
      readonly work: AcceptedProjectHistoryWorkReport;
    };

type AcceptedProjectTransitionAuthorityLoadAttemptV2 =
  | {
      readonly kind: "loaded";
      readonly value: AcceptedProjectRevisionV3;
      readonly transition: SourceCompleteAcceptedTransitionV3;
      readonly work: AcceptedProjectHistoryWorkReport;
    }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [AcceptedHistoryDiagnostic, ...AcceptedHistoryDiagnostic[]];
      readonly work: AcceptedProjectHistoryWorkReport;
    };

/**
 * The retained accepted revision whose authored-site roster is `rosterId`.
 * `absent` means no durable accepted revision in this history binds that
 * roster; it is never an integrity result.
 */
type AcceptedAuthoredSiteRosterLoadAttemptV1 =
  | {
      readonly kind: "loaded";
      readonly value: AcceptedProjectRevisionV3;
      readonly roster: AuthoredSiteRoster;
      readonly work: AcceptedProjectHistoryWorkReport;
    }
  | { readonly kind: "absent"; readonly work: AcceptedProjectHistoryWorkReport }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [AcceptedHistoryDiagnostic, ...AcceptedHistoryDiagnostic[]];
      readonly work: AcceptedProjectHistoryWorkReport;
    };

interface AcceptedProjectSourcePathV2 {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly contentHash: `b3:${string}`;
}

export type AcceptedProjectSourcePathReadAttemptV2 =
  | {
      readonly kind: "loaded";
      readonly value: AcceptedProjectRevisionV3;
      readonly files: readonly AcceptedProjectSourcePathV2[];
      readonly work: AcceptedProjectHistoryWorkReport;
    }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [AcceptedHistoryDiagnostic, ...AcceptedHistoryDiagnostic[]];
      readonly work: AcceptedProjectHistoryWorkReport;
    };

/** The commit of a source-target save, found by its invocation id. */
export type AcceptedInvocationLookupV1 =
  | {
      readonly kind: "committed";
      readonly accepted: AcceptedProjectRevisionV3;
      /** The revision it succeeded; null for an opening. */
      readonly previous: AcceptedProjectRevisionSelectorV2 | null;
      readonly key: SourceInvocationKeyV1;
    }
  | { readonly kind: "absent" }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [AcceptedHistoryDiagnostic, ...AcceptedHistoryDiagnostic[]];
    };

/** Exact WAL evidence for a protocol attempt whose response may have been lost. */
type AcceptedAssessmentLookupAttemptV2 =
  | {
      readonly kind: "accepted";
      readonly value: AcceptedProjectRevisionV3;
      readonly work: AcceptedProjectHistoryWorkReport;
    }
  | {
      readonly kind: "not-accepted";
      readonly work: AcceptedProjectHistoryWorkReport;
    }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [AcceptedHistoryDiagnostic, ...AcceptedHistoryDiagnostic[]];
      readonly work: AcceptedProjectHistoryWorkReport;
    };

export interface AcceptedProjectHistory {
  accepted(): AcceptedProjectRevisionV3 | null;
  lookupAcceptedAssessment(
    assessment: Exclude<AdmissionAssessmentV2, { readonly outcome: "refuse" }>,
  ): Promise<AcceptedAssessmentLookupAttemptV2>;
  /**
   * Synchronous, like `accepted()`: the revision whose commit recorded `invocationId`
   * (`ProspectiveAcceptedProjectV2.invocation`), `absent`, or `held` while history is poisoned or
   * the read fails.
   */
  lookupInvocation(invocationId: string): AcceptedInvocationLookupV1;
  /**
   * Synchronous: the key the commit of `accepted` recorded and its predecessor's selector;
   * `absent` when that commit recorded none (or no such revision); `held` as `lookupInvocation`.
   */
  lookupRevisionInvocation(accepted: AcceptedProjectRevisionSelectorV2):
    | {
        readonly kind: "committed";
        readonly previous: AcceptedProjectRevisionSelectorV2 | null;
        readonly key: SourceInvocationKeyV1;
      }
    | Exclude<AcceptedInvocationLookupV1, { readonly kind: "committed" }>;
  projectOccurrence(
    request: ProspectiveAcceptedOccurrenceRequestV2,
    signal: AbortSignal,
  ): Promise<ProspectiveAcceptedOccurrenceAttemptV2>;
  commit(
    request: ProspectiveAcceptedProjectV2,
    signal: AbortSignal,
    overlap?: AcceptedCommitOverlapV1,
  ): Promise<AcceptedProjectCommitAttemptV2>;
  loadAcceptedRevision(
    selector: AcceptedProjectRevisionSelectorV2,
  ): Promise<AcceptedProjectRevisionLoadAttemptV2>;
  readSourcePaths(
    selector: AcceptedProjectRevisionSelectorV2,
    paths: readonly string[],
  ): Promise<AcceptedProjectSourcePathReadAttemptV2>;
  recover(): Promise<RecoveredAcceptedProjectV2>;
  checkpoint(): Promise<
    | {
        readonly kind: "checkpoint";
        readonly checkpoint: AcceptedProjectCheckpointDescriptorV2;
        readonly work: AcceptedProjectHistoryWorkReport;
      }
    | {
        readonly kind: "held";
        readonly diagnostics: readonly [AcceptedHistoryDiagnostic, ...AcceptedHistoryDiagnostic[]];
        readonly work: AcceptedProjectHistoryWorkReport;
      }
  >;
  /**
   * Store catalog record rows outside acceptance, committed before any text names them. Inserts
   * every new row in one transaction; a stored
   * digest keeps its row. A row whose text does not hash to its digest, or is not JSON, refuses
   * the whole write with KST_AUTHORING_COORDINATION_FAILED; historical mode refuses it as it refuses every mutation.
   */
  writeCatalogRecords(rows: readonly CatalogRecordRowV1[]): Promise<void>;
  /**
   * The parsed record of each stored digest; an absent digest is absent from the map. Each row is
   * hashed against its digest once per process. A row that fails throws
   * `AcceptedProjectHistoryRecoveryError` with KST_HISTORY_INTEGRITY_FAILED `divergent-closure` (or
   * `corrupt-closure` when its bytes are not JSON), naming the digest.
   */
  readCatalogRecords(digests: readonly string[]): ReadonlyMap<string, CatalogRecordV1>;
}

/** @internal Closed seam used only by native project preparation composition. */
export interface NativeAcceptedProjectHistory extends AcceptedProjectHistory {
  /** The source mode this history recorded when created. */
  readonly nativeFilesystem: boolean;
  /**
   * Synchronous: the revision an overlapped commit built and has not yet written, or null. It is
   * not current: `accepted()` still names its predecessor.
   */
  prospectiveAccepted(): AcceptedProjectRevisionV3 | null;
  /**
   * Synchronous: whether every accepted revision since the opening keeps the opening's source and
   * asset manifests: only revisions that kept the content (library swaps, upgrade or
   * configuration successors, a restore among them) followed it. False with no accepted revision,
   * while history is poisoned, or when a read fails.
   */
  openingContentKept(): boolean;
  /**
   * Synchronous: the fewest hex characters (at least 7) that tell every accepted revision id
   * apart (`shortRevisionId`). It only grows.
   */
  revisionShortLength(): number;
  /**
   * The accepted revision a short ref (`#N` or a hex prefix of its id) names, read in one
   * transaction. None throws `HistoryMetadataError` `missing-revision`; several throw
   * `HistoryRefAmbiguousError` (KST_HISTORY_REF_AMBIGUOUS). A malformed ref throws `TypeError`.
   */
  resolveRevisionRef(ref: string): Promise<AcceptedProjectRevisionSelectorV2>;
  readHistoryPage(input: {
    readonly limit: number;
    readonly cursor?: { readonly observationVersion: number; readonly beforeSequence: number };
  }): Promise<RevisionHistoryPageV1>;
  readMilestonesPage(input: {
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<MilestoneHistoryPageV1>;
  readMilestoneMembersPage(input: {
    readonly milestoneId: string;
    readonly limit: number;
    readonly cursor?: { readonly observationVersion: number; readonly afterSequence: number };
  }): Promise<MilestoneMemberHistoryPageV1>;
  readRevisionAnnotation(
    selector: AcceptedProjectRevisionSelectorV2,
  ): Promise<RevisionAnnotationV1 | null>;
  readInitialRevisionAnnotation(
    selector: AcceptedProjectRevisionSelectorV2,
  ): Promise<RevisionAnnotationV1 | null>;
  readRestoreAcceptance(operationId: string): Promise<RevisionAnnotationV1 | null>;
  readHistoryOperationReceipt(
    operationId: string,
  ): Promise<HistoryMutationResultV1<unknown> | null>;
  readMilestone(id: string): Promise<ProjectMilestoneSummaryV1 | null>;
  readDefaultMilestoneId(): Promise<string | null>;
  readViewSelection(): Promise<ProjectViewSelectionV1>;
  mutateHistory(
    operationId: string,
    operation: HistoryMutationV1,
  ): Promise<HistoryMutationResultV1<unknown>>;
  /** Release the project-owned SQLite connection. */
  close(): Promise<void>;
  /**
   * Resolves once every revision committed so far survives an OS crash. A record outside history
   * that names an accepted head waits for it first.
   */
  syncCommitted(): Promise<void>;
  /** @internal Restart analysis snapshot retained for one accepted selector. */
  loadAnalysisSnapshot(
    selector: AcceptedProjectRevisionSelectorV2,
  ): Promise<AcceptedProjectAnalysisSnapshotLoadV2>;
  /** @internal Replace the retained snapshot once its selector is durable and still current. */
  writeAnalysisSnapshot(snapshot: ProjectAnalysisSnapshotV2): Promise<"written" | "stale">;
  /**
   * The retained dependency derivation of `dependencyIdentity`: bytes the project service
   * produced from the dependency files that identity names. A row whose bytes do not hash to its
   * id under that identity is `rejected`.
   */
  readDependencyDerivation(dependencyIdentity: string): AcceptedDependencyDerivationLoadV1;
  /** Replace the one retained dependency derivation. */
  writeDependencyDerivation(dependencyIdentity: string, bytes: Uint8Array): Promise<void>;
  /**
   * The content ids of the dependency files of a source manifest this history built or loaded,
   * by path, from the retained tree's leaves; null once the tree is no longer retained.
   */
  retainedDependencyContentIds(
    sourceManifestId: string,
  ): ReadonlyMap<string, ProjectSourceContentId> | null;
  /** @internal Read-only projection of this process's verified delivery readiness. */
  deliveryStatus():
    | Readonly<{ readonly kind: "none" }>
    | Readonly<{
        readonly kind: "pending" | "complete";
        readonly accepted: AcceptedProjectRevisionV3;
      }>;
  /**
   * The highest-sequence accepted entry whose delivery acknowledgement names its exact delivery
   * intent: the newest record a delivery completed, in this process or an earlier one. Null before
   * any acknowledgement.
   */
  newestDeliveredSelector(): Readonly<
    AcceptedProjectRevisionSelectorV2 & { readonly head: AcceptedProjectRevisionV3["head"] }
  > | null;
  /**
   * Point-read an accepted record without its retained material: its admission proof, such as
   * the renames a restore composes.
   */
  loadAcceptedRecord(
    selector: AcceptedProjectRevisionSelectorV2,
  ): Promise<AcceptedProjectRecordLoadAttemptV1>;
  /** Run one short publication boundary only while the selector is current. */
  runIfCurrent<T>(
    selector: AcceptedProjectRevisionSelectorV2,
    operation: () => Promise<T>,
  ): Promise<Readonly<{ kind: "current"; value: T }> | Readonly<{ kind: "stale" }>>;
  /** @internal Called by the delivery owner after all exact delivery phases settle.
   * Recovery requires delivery to verify the current revision again. */
  completeDelivery(
    completion: AcceptedProjectRevisionSelectorV2 & {
      readonly deliveryIntentId: NonNullable<AcceptedProjectRevisionV3["deliveryIntentId"]>;
    },
  ): Promise<boolean>;
  /** @internal Allows one newer accepted occurrence after this exact candidate has
   * been proven permanently undeliverable. The candidate remains pending and is
   * never recorded as delivered. Recovery must prove the refusal again. */
  permitPermanentDeliverySupersession(
    refusal: AcceptedProjectRevisionSelectorV2 & {
      readonly deliveryIntentId: NonNullable<AcceptedProjectRevisionV3["deliveryIntentId"]>;
    },
  ): Promise<boolean>;
  /** @internal Exact historical material lookup for native preparation recovery endpoints. */
  loadAcceptedTransitionEndpoint(
    endpoint: AcceptedProjectTransitionEndpointV2,
  ): Promise<AcceptedProjectRevisionLoadAttemptV2>;
  /** @internal Point-read accepted/transition identity without retained project closure. */
  loadAcceptedTransitionAuthority(
    endpoint: AcceptedProjectTransitionEndpointV2,
  ): Promise<AcceptedProjectTransitionAuthorityLoadAttemptV2>;
  /** @internal Durable accepted revision by the roster id its canonical addresses name. */
  loadAuthoredSiteRoster(rosterId: string): Promise<AcceptedAuthoredSiteRosterLoadAttemptV1>;
  loadNativeAcceptedBasis(
    selector: NativeAcceptedBasisSelectorV2,
  ): Promise<NativeAcceptedBasisLoadAttemptV2>;
}

/**
 * A held recovery, revision load or catalog record read, or a refused catalog record write,
 * thrown with its coded diagnostics: by this history's synchronous reads, by the read-only
 * history, and by project-service for the service's own history at start.
 */
export class AcceptedProjectHistoryRecoveryError extends Error {
  readonly code: AcceptedHistoryDiagnostic["code"];
  readonly fault: AcceptedHistoryDiagnostic["fault"];
  readonly repair: AcceptedHistoryDiagnostic["repair"];
  readonly reason: unknown;
  constructor(
    readonly diagnostics: readonly [AcceptedHistoryDiagnostic, ...AcceptedHistoryDiagnostic[]],
  ) {
    super(diagnostics.map((diagnostic) => diagnostic.code).join(","));
    this.name = "AcceptedProjectHistoryRecoveryError";
    this.code = diagnostics[0].code;
    this.fault = diagnostics[0].fault;
    this.repair = diagnostics[0].repair;
    this.reason = diagnostics[0].repair.params.reason;
  }
}

class AcceptedProjectHistoryIntegrityError extends Error {
  constructor(
    readonly reason: "missing-closure" | "corrupt-closure" | "divergent-closure" | "history-gap",
    /** The required artifact (such as an interpreted unit) the closure lacks, when known. */
    readonly artifactId?: string,
  ) {
    super(
      `accepted project history integrity: ${reason}${artifactId === undefined ? "" : ` (${artifactId})`}`,
    );
    this.name = "AcceptedProjectHistoryIntegrityError";
  }
}

type MutableWork = {
  -readonly [K in keyof AcceptedProjectHistoryWorkReport]: AcceptedProjectHistoryWorkReport[K];
};
interface SourceAddresses {
  readonly source: Map<string, string>;
  readonly nodes: Map<string, string>;
}
interface AssetRow extends Omit<ProjectAssetTreeLeafV1, "kind" | "id"> {
  readonly bytes: Uint8Array;
}
const ASSET_REFS = new WeakMap<readonly AssetRow[], readonly ProjectAssetRefV1[]>();
/** The references of an asset state's rows, built once per state. */
function assetRefsOf(rows: readonly AssetRow[]): readonly ProjectAssetRefV1[] {
  let refs = ASSET_REFS.get(rows);
  if (refs === undefined) {
    refs = Object.freeze(
      rows.map(({ path, contentId, byteLength, mimeType }) =>
        Object.freeze({ path, contentId, byteLength, mimeType }),
      ),
    );
    ASSET_REFS.set(rows, refs);
  }
  return refs;
}
/** A complete asset state: every row, node and address of one asset tree, with no predecessor. */
interface AssetState {
  /** Every row, sorted by path. */
  readonly rows: readonly AssetRow[];
  readonly rowsByPath: ReadonlyMap<string, AssetRow>;
  readonly manifest: ProjectAssetManifestV1;
  readonly root: ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1 | null;
  readonly nodesById: ReadonlyMap<string, ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1>;
  readonly sourceAddresses: ReadonlyMap<string, string>;
  readonly nodeAddresses: ReadonlyMap<string, string>;
}
/**
 * The row of an asset a request adds: the saved asset the request was issued from. A request
 * decoded from its record names the asset by content id only, so history refuses to write it.
 */
function addedAssetRow(
  added: ReadonlyMap<string, AssetRow> | undefined,
  path: string,
  ref: Omit<ProjectAssetRefV1, "path">,
): AssetRow {
  const row = added?.get(path);
  if (row === undefined || row.contentId !== ref.contentId)
    throw new TypeError("the request does not carry the bytes of an asset it adds");
  return row;
}
/** The normalized material id a leaf names; none for an asset leaf or a branch. */
function normalizedMaterialIdOf(node: NormalizedTreeNode): string | undefined {
  if (node.kind === "branch" || node.value.kind === "asset") return undefined;
  return node.value.kind === "module" ? node.value.nfId : node.value.normalizedId;
}
/** The object address of `id`: this update's, else its complete predecessor state's. */
function addressOf(
  own: ReadonlyMap<string, string>,
  prior: ReadonlyMap<string, string>,
  id: string,
): string {
  const address = own.get(id) ?? prior.get(id);
  if (address === undefined) throw new AcceptedProjectHistoryIntegrityError("missing-closure");
  return address;
}
type NormalizedTreeNode = NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2;
/** An authored file's content id and content hash. */
type SourceHash = Readonly<{ contentId: string; hash: `b3:${string}` }>;
/** A commit's change to the head's state, read before its COMMIT (`planHeadInstall`). */
interface HeadInstall {
  readonly normalizedHead: {
    readonly revisionId: string;
    readonly root: NormalizedTreeNode | null;
  };
  /** The head's normalized material's byte length after the install. */
  readonly normalizedMaterialBytes: number;
  readonly added: readonly { readonly node: NormalizedTreeNode; readonly address: string }[];
  /** The ids of the nodes the head replaced. */
  readonly removed: readonly string[];
  /** Each material whose count of head leaves changes: the count after, and what it staged. */
  readonly material: readonly {
    readonly id: string;
    readonly refs: number;
    readonly staged:
      | { readonly item: NormalizedProjectMaterialV2; readonly address: string }
      | undefined;
  }[];
  readonly removedPaths: readonly string[];
  readonly sourceHashes: ReadonlyMap<string, SourceHash>;
  readonly sourceHashHead: string | undefined;
  readonly visits: number;
}
/** A normalized publication as a commit read it: its tree from the root down to the held nodes. */
interface WalkedNormalized {
  readonly revision: NormalizedProjectRevisionV2;
  readonly manifest: DerivedProjectManifestV2;
  readonly root: NormalizedTreeNode | null;
  /** The nodes and material the head's maps lack, canonical, and the held nodes the walk met. */
  readonly nodes: ReadonlyMap<string, NormalizedTreeNode>;
  readonly material: ReadonlyMap<string, NormalizedProjectMaterialV2>;
  readonly shared: ReadonlySet<string>;
}
/** Normalized nodes and material a commit staged that the head's maps lack, with their addresses. */
interface StagedNormalized {
  readonly nodes: ReadonlyMap<
    string,
    { readonly node: NormalizedTreeNode; readonly address: string }
  >;
  readonly material: ReadonlyMap<
    string,
    { readonly item: NormalizedProjectMaterialV2; readonly address: string }
  >;
}
interface ProjectionMaterial extends RetainedProjectionMaterial {
  readonly request: ProspectiveAcceptedOccurrenceRequestV2;
  /** The hashes of the authored files this projection writes, by path; its commit installs them. */
  readonly sourceHashes: ReadonlyMap<string, SourceHash>;
}
/** A projection rebuilt from a retained closure: its request is decoded only when verifying. */
interface RetainedProjectionMaterial {
  readonly occurrence: ProspectiveAcceptedOccurrenceProjectionV2;
  readonly sourceTree: ProjectSourceTreeV1;
  readonly sourcePublications: readonly AcceptedHistoryObjectInputV1[];
  readonly assetState: AssetState;
  readonly assetPublications: readonly AcceptedHistoryObjectInputV1[];
}

const ZERO_WORK = Object.freeze({
  sourceBlobsRead: 0,
  sourceBlobsHashed: 0,
  sourceBlobsWritten: 0,
  sourceManifestNodesRead: 0,
  sourceManifestNodesWritten: 0,
  assetBlobsRead: 0,
  assetBlobsWritten: 0,
  assetManifestNodesRead: 0,
  assetManifestNodesWritten: 0,
  normalizedTreeNodesRead: 0,
  normalizedTreeNodesWritten: 0,
  nodesRead: 0,
  nodesReused: 0,
  nodesWritten: 0,
  bytesRead: 0,
  bytesWritten: 0,
  styleObjectsRead: 0,
  styleObjectsWritten: 0,
  analysisPagesRead: 0,
  analysisPagesReused: 0,
  analysisPagesWritten: 0,
} satisfies AcceptedProjectHistoryWorkReport);
/** A work report of no history work: a prospective revision's delivery reads nothing. */
export const ZERO_ACCEPTED_HISTORY_WORK: AcceptedProjectHistoryWorkReport = ZERO_WORK;
function work(): MutableWork {
  return { ...ZERO_WORK };
}
function inputDiagnostic(): AcceptedHistoryDiagnostic {
  return Object.freeze({
    code: "KST_AUTHORING_COORDINATION_FAILED",
    fault: "system",
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({
        component: "accepted-history-input",
        reason: "malformed-input",
      }),
    }),
  });
}
function integrityDiagnostic(
  reason: AcceptedProjectHistoryIntegrityError["reason"],
  artifactId?: string,
): AcceptedHistoryDiagnostic {
  return Object.freeze({
    code: "KST_HISTORY_INTEGRITY_FAILED",
    fault: "system",
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({
        component: "accepted-history-integrity",
        reason,
        ...(artifactId === undefined ? {} : { artifactId }),
      }),
    }),
  });
}

/** The KST_HISTORY_INTEGRITY_FAILED diagnostic of a load or commit failure, naming the missing artifact when known. */
function integrityDiagnosticOf(error: unknown): AcceptedHistoryDiagnostic {
  const cause = error instanceof DurableOperationError ? error.reason : error;
  return integrityDiagnostic(
    reasonOf(error),
    cause instanceof AcceptedProjectHistoryIntegrityError ? cause.artifactId : undefined,
  );
}

/** The artifact ids an accepted closure holds for this ecosystem and delivery, with their id schemes. */
function requiredArtifactIdsOf(
  ecosystem: PreparedRevisionV3["ecosystem"],
  delivery: ProjectDeliveryIntentV4 | undefined,
): Map<string, ArtifactIdScheme> {
  const interpreted = delivery?.interpreted;
  const ids = new Map<string, ArtifactIdScheme>(
    [
      ...(ecosystem === undefined
        ? []
        : [
            ecosystem.ecosystemCandidateDigest,
            ecosystem.baseClientLibraryHash,
            ecosystem.ecosystemModuleHash,
          ]),
      ...(delivery === undefined
        ? []
        : [
            // clientArtifactId names the authenticated compiler recipe, not a byte artifact.
            // The serving contract names whichever cold/projection modules this image actually serves.
            delivery.serverArtifactId,
            delivery.browserShellRuntimeId,
            delivery.servingContractId,
            ...(delivery.debugArtifactIds ?? []),
            ...(delivery.serverPieceIds ?? []),
            ...(delivery.libraryModuleIds ?? []),
            ...(delivery.publicationPieceIds ?? []),
            ...(delivery.interpreted?.partIds ?? []),
          ]),
    ].map((id) => [id, "content"] as const),
  );
  for (const [id, kind] of deliveryInterpretedArtifactKindsV1(interpreted)) {
    ids.set(id, kind === "unit" ? "nf-unit" : "nf-record");
  }
  return ids;
}

/**
 * The intent a WAL root names, its id-list chunks taken from the retained chunk objects. A chunk
 * the closure does not hold is `missing-closure` naming it; any other mismatch is divergent.
 */
function expandedDeliveryIntent(
  root: ProjectDeliveryIntentRootV4,
  chunks: readonly Uint8Array[],
): ProjectDeliveryIntentV4 {
  const byId = new Map<string, Uint8Array>(
    chunks.map((bytes) => [hashCanonicalId("b3:", bytes), bytes]),
  );
  try {
    return expandProjectDeliveryIntentRootV4(root, (id) => byId.get(id));
  } catch (error) {
    if (error instanceof ProjectDeliveryIntentChunkMissingError)
      throw new AcceptedProjectHistoryIntegrityError("missing-closure", error.chunkId);
    throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
  }
}

/** The missing artifact a KST_HISTORY_INTEGRITY_FAILED names: an interpreted record or unit first. */
function namedMissingArtifact(
  ids: ReadonlyMap<string, ArtifactIdScheme>,
  missing: readonly string[],
): string {
  return (
    missing.find((id) => ids.get(id) === "nf-unit") ??
    missing.find((id) => ids.get(id) !== "content") ??
    missing[0]!
  );
}

/**
 * The writer's interpreted closure check: each listed record is present, is a record of its
 * projection, and the units its roster names are exactly the listed units. A record naming a unit
 * or part the closure does not carry cannot commit. A record this process's issuer encoded to
 * exactly these bytes is checked from the issuer's lists (`nfRecordClosureBoundTo`); every
 * other record is decoded.
 */
function requireInterpretedUnitClosure(
  interpreted: NonNullable<ProjectDeliveryIntentV4["interpreted"]>,
  artifacts: readonly AcceptedHistorySidecarV2[],
): void {
  const named = new Set<string>();
  const namedParts = new Set<string>();
  const byId = new Map(artifacts.map((artifact) => [artifact.id as string, artifact.bytes]));
  for (const [projection, id] of [
    ["client", interpreted.clientRecordId],
    ["server", interpreted.serverRecordId],
  ] as const) {
    if (id === null) continue;
    const bytes = byId.get(id);
    if (bytes === undefined) throw new TypeError("accepted interpreted record is absent");
    const issued = nfRecordIdBoundTo(bytes) === id ? nfRecordClosureBoundTo(bytes) : undefined;
    if (issued !== undefined) {
      for (const partId of issued.partIds) {
        namedParts.add(partId);
        if (!byId.has(partId))
          throw new TypeError("accepted interpreted record does not decode", {
            cause: new TypeError(`host-binding part ${partId} is absent`),
          });
      }
      if (issued.projection !== projection)
        throw new TypeError("accepted interpreted record has another projection");
      for (const unitId of issued.unitIds) named.add(unitId);
      continue;
    }
    workCount("history.commit.interpreted-record-decodes");
    let record: ReturnType<typeof decodeNfRecordV1>;
    try {
      // Each host-binding part the root names must be a listed artifact of this closure.
      record = decodeNfRecordV1(bytes, { verify: "issuer" }, (partId) => {
        namedParts.add(partId);
        return byId.get(partId);
      });
    } catch (error) {
      throw new TypeError("accepted interpreted record does not decode", { cause: error });
    }
    if (record.projection !== projection)
      throw new TypeError("accepted interpreted record has another projection");
    for (const row of record.units) named.add(row.unitId);
  }
  if (
    named.size !== interpreted.unitIds.length ||
    interpreted.unitIds.some((id) => !named.has(id))
  ) {
    throw new TypeError("accepted interpreted unit closure is incomplete");
  }
  if (
    namedParts.size !== interpreted.partIds.length ||
    interpreted.partIds.some((id) => !namedParts.has(id))
  ) {
    throw new TypeError("accepted interpreted host-binding part closure is incomplete");
  }
}
/**
 * The browser refused the acceptance's SQLite write for quota and it is not committed: the
 * statement failed before COMMIT, or a read-back proved a refused COMMIT did not land. A coded
 * user refusal, not corruption and not a write that cold recovery must settle.
 */
function storageQuotaDiagnostic(): AcceptedHistoryDiagnostic {
  return Object.freeze({
    code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
    fault: "user",
    repair: Object.freeze({
      id: "free-browser-storage",
      params: Object.freeze({ component: "accepted-history" }),
    }),
  });
}
function ambiguityDiagnostic(): AcceptedHistoryDiagnostic {
  return Object.freeze({
    code: "KST_HISTORY_WRITE_OUTCOME_UNKNOWN",
    fault: "system",
    repair: Object.freeze({
      id: "recover-accepted-history-write",
      params: Object.freeze({
        operation: "wal-append",
        action: "cold-recover",
      }),
    }),
  });
}
/**
 * A `karst` successor's title: "Karst updated". It changed Karst's derivation context and at most
 * the dependency files Karst writes, so a delta that names another path is no `karst` successor,
 * and the commit is malformed.
 */
function karstTitleInput(request: {
  readonly sourceDelta: { readonly mutations: readonly { readonly path: string }[] };
  readonly assetDelta: { readonly mutations: readonly unknown[] };
}): RevisionTitleInputV1 {
  if (
    request.sourceDelta.mutations.some((mutation) => !isProjectDependencyPath(mutation.path)) ||
    request.assetDelta.mutations.length > 0
  )
    throw new TypeError("a karst successor changes no source or asset path but dependency files");
  return { kind: "startup" };
}
function endpointOf(
  value: Pick<
    ProspectiveAcceptedOccurrenceProjectionV2,
    | "head"
    | "sourceManifestId"
    | "projectAssetManifestId"
    | "normalizedProjectRevisionId"
    | "acceptedRevisionId"
  >,
): AcceptedProjectTransitionEndpointV2 {
  return Object.freeze({
    head: value.head,
    sourceManifestId: value.sourceManifestId,
    projectAssetManifestId: value.projectAssetManifestId,
    normalizedProjectRevisionId: value.normalizedProjectRevisionId,
    acceptedRevisionId: value.acceptedRevisionId,
  });
}
function selectorMatches(
  selector: AcceptedProjectRevisionSelectorV2,
  value: AcceptedProjectRevisionV3,
): boolean {
  return (
    selector.acceptedRevisionId === value.acceptedRevisionId &&
    selector.acceptedRecordId === value.acceptedRecordId
  );
}

function bindSourcePathRead(
  selectorValue: AcceptedProjectRevisionSelectorV2,
  pathsValue: readonly string[],
): Readonly<{
  selector: AcceptedProjectRevisionSelectorV2;
  paths: readonly string[];
}> {
  const acceptedRevisionId = selectorValue?.acceptedRevisionId;
  const acceptedRecordId = selectorValue?.acceptedRecordId;
  if (
    !isCanonicalId("apr2_b3:", acceptedRevisionId) ||
    !isCanonicalId("aprr3_b3:", acceptedRecordId) ||
    !Array.isArray(pathsValue)
  ) {
    throw new TypeError("source path read input is malformed");
  }
  const pathValues = denseArray(pathsValue, "source path read paths");
  if (pathValues.length > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxDeltaRows) {
    throw new TypeError("source path read exceeds the bounded delta roster");
  }
  const canonicalModulePath = (path: string): boolean => isCanonicalProjectModulePath(path);
  const paths = pathValues.map((pathValue, index) => {
    if (typeof pathValue !== "string") {
      throw new TypeError("source path read path must be text");
    }
    const pathBytes = canonicalText(pathValue, `source path read paths[${index}]`, {
      nonempty: true,
    });
    const path = pathValue;
    if (
      pathBytes.byteLength > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxPathUtf8Bytes ||
      path.split("/").length > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxPathSegments ||
      !(
        canonicalModulePath(path) ||
        isProjectDependencyPath(path) ||
        (isPortableLogicalPath(path) && path.endsWith(".css") && !path.endsWith(".module.css"))
      )
    ) {
      throw new TypeError("source path read requires canonical selected source paths");
    }
    return path;
  });
  paths.sort(canonicalBytewiseCompare);
  for (let index = 1; index < paths.length; index += 1) {
    if (paths[index - 1] === paths[index]) {
      throw new TypeError("source path read contains a duplicate path");
    }
  }
  return Object.freeze({
    selector: Object.freeze({
      acceptedRevisionId,
      acceptedRecordId,
    }),
    paths: Object.freeze(paths),
  });
}

function immutableSourcePath(
  path: string,
  bytesValue: Uint8Array,
  contentHash: `b3:${string}`,
): AcceptedProjectSourcePathV2 {
  const bytes = Uint8Array.from(bytesValue);
  return Object.freeze({
    path,
    get bytes() {
      return Uint8Array.from(bytes);
    },
    contentHash,
  });
}
function occurrenceMatches(
  left: ProspectiveAcceptedOccurrenceProjectionV2,
  right: ProspectiveAcceptedOccurrenceProjectionV2,
): boolean {
  return isDeepStrictEqual(left, right);
}

export function createAcceptedProjectHistory(input: {
  readonly store: SqliteAcceptedHistoryStore;
  readonly observeProgress?: (event: AcceptedProjectProgressEventV1) => void;
  /**
   * Re-verify every loaded closure against its accepted row. Only the evidence verifier sets it:
   * its store holds externally supplied evidence, not history this process committed. Ordinary
   * loads trust stored history.
   */
  readonly verifyLoadedMaterial?: boolean;
  /** The bound of each committed-id generation; tests lower it to exercise the storage fallbacks. */
  readonly committedIdLimit?: number;
}): NativeAcceptedProjectHistory {
  return new FinalAcceptedProjectHistory(
    input.store,
    input.observeProgress ?? (() => undefined),
    input.verifyLoadedMaterial === true,
    input.committedIdLimit ?? COMMITTED_ID_LIMIT,
  );
}

/**
 * Ids per committed-id generation. A generation caches what storage holds, so a dropped id is read
 * back from storage when a commit names it again.
 */
const COMMITTED_ID_LIMIT = 65_536;
/** Source trees kept by manifest: the accepted head, its recent predecessors and candidates. */
const SOURCE_TREE_LIMIT = 16;
const ASSET_STATE_LIMIT = 16;
/**
 * Projected occurrences kept by request id for their commit. A request that never commits (a preview,
 * a dry run, a refusal) leaves its entry until the next commit, so the bound holds between commits;
 * a commit past it recomputes the same material from its request.
 */
const PROJECTION_LIMIT = 16;
/**
 * How long after a delivery completes its row compression and due WAL checkpoint wait. Browsers
 * fetch and apply the revision, and a CRUD page queries its server data, in the first 100-250 ms
 * after `serving`, and the checkpoint (about 12 ms on a CRUD write) and the rows' rewrite run on
 * the thread that answers them.
 */
const WAL_CHECKPOINT_DELAY_MS = 250;
/**
 * Raw bytes of committed rows waiting for compression at which a commit schedules it without
 * waiting for a delivery to complete: deliveries that keep failing or are superseded complete
 * none, and their rows would otherwise wait for `close`.
 */
const UNCOMPRESSED_ROWS_CAP_BYTES = 8 * 1024 * 1024;
/** The payload of every retention-tree chunk object, which commits only to its roots. */
const RETENTION_CHUNK_PAYLOAD = new TextEncoder().encode("accepted-publication-closure-v3");

export interface AcceptedHistoryPreparationAdaptersV1 {
  readonly facts: ColdFactProvider;
  readonly recovery: ColdPreparationRecoveryAuthorityV1;
  readonly analysisSnapshots?: ProjectAnalysisSnapshotStoreV2;
}

function coldHistoryDiagnostic(error: unknown): ColdFactDiagnostic {
  return Object.freeze({
    code: "KST_HISTORY_INTEGRITY_FAILED",
    fault: "system",
    message:
      error instanceof Error
        ? error.message
        : "accepted history preparation material is unavailable",
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({
        component: "accepted-history-integrity",
        reason: "divergent-closure",
      }),
    }),
  });
}

function sameAcceptedEndpoint(
  accepted: AcceptedProjectRevisionV3,
  endpoint: AcceptedProjectTransitionEndpointV2,
): boolean {
  return (
    accepted.acceptedRevisionId === endpoint.acceptedRevisionId &&
    accepted.sourceManifestId === endpoint.sourceManifestId &&
    accepted.projectAssetManifestId === endpoint.projectAssetManifestId &&
    accepted.normalizedProjectRevisionId === endpoint.normalizedProjectRevisionId &&
    isDeepStrictEqual(accepted.head, endpoint.head)
  );
}

interface CanonicalAcceptedAuthoredSitesV1 {
  readonly roots: AcceptedAuthoredSiteRootsV1;
  readonly roster: AuthoredSiteRoster;
  readonly previousRoster?: AuthoredSiteRoster;
  readonly correspondence?: DirectProjectCorrespondenceV3;
  readonly retainedEvidence: readonly RetainedAuthoredSiteEvidenceVerification[];
}

/** Consume the exact frozen matcher output retained by the prepared attempt. */
function canonicalAcceptedAuthoredSitesV1(
  value: AcceptedAuthoredSitePublicationV1,
  occurrence: ProspectiveAcceptedOccurrenceProjectionV2,
): CanonicalAcceptedAuthoredSitesV1 {
  if (value.kind === "opening") {
    if (occurrence.kind !== "opening") {
      throw new TypeError("opening authored-site material requires an opening occurrence");
    }
    const roster = validateAuthoredSiteRoster(value.roster);
    if (!isDeepStrictEqual(roster.head, occurrence.head)) {
      throw new TypeError("opening authored-site roster does not bind the accepted head");
    }
    return Object.freeze({
      roots: acceptedAuthoredSiteRootsV1(
        {
          rosterId: roster.rosterId,
          lineageWitnessIds: [],
        },
        true,
      ),
      roster,
      retainedEvidence: Object.freeze([]),
    });
  }
  if (occurrence.kind !== "successor") {
    throw new TypeError("successor authored-site material requires a successor occurrence");
  }
  const correspondence = value.correspondence;
  const previousRoster = validateAuthoredSiteRoster(value.previousRoster);
  const roster = validateAuthoredSiteRoster(value.nextRoster);
  if (
    !isDeepStrictEqual(previousRoster.head, occurrence.from.head) ||
    !isDeepStrictEqual(roster.head, occurrence.head)
  )
    throw new TypeError("authored-site roster heads do not bind the accepted transition");
  const referencedLineage = new Set<string>();
  for (const row of correspondence.authoredSites) {
    if (row.kind !== "preserve" && row.kind !== "break") continue;
    if (row.evidence.kind === "lineage") referencedLineage.add(row.evidence.witnessId);
  }
  const lineageWitnessIds = value.retainedEvidence
    .map((item) => item.witness.witnessId)
    .sort(canonicalBytewiseCompare) as `aslw1_b3:${string}`[];
  if (
    new Set(lineageWitnessIds).size !== lineageWitnessIds.length ||
    referencedLineage.size !== lineageWitnessIds.length ||
    lineageWitnessIds.some((id) => !referencedLineage.has(id))
  )
    throw new TypeError("authored-site retained witnesses are not the exact referenced set");
  return Object.freeze({
    roots: acceptedAuthoredSiteRootsV1(
      {
        rosterId: roster.rosterId,
        correspondenceId: correspondence.correspondenceId,
        lineageWitnessIds,
      },
      false,
    ),
    roster,
    previousRoster,
    correspondence,
    retainedEvidence: Object.freeze([...value.retainedEvidence]),
  });
}

/**
 * Adapt the sole accepted-history owner to the preparer join's narrow cold fact and recovery
 * inputs. The adapters expose retained values, never compiler state.
 */
export function createAcceptedHistoryPreparationAdaptersV1(
  history: AcceptedProjectHistory &
    Pick<
      NativeAcceptedProjectHistory,
      "loadAcceptedTransitionEndpoint" | "loadAcceptedTransitionAuthority"
    > &
    Partial<Pick<NativeAcceptedProjectHistory, "loadAnalysisSnapshot" | "writeAnalysisSnapshot">>,
): AcceptedHistoryPreparationAdaptersV1 {
  const adapt = (
    accepted: AcceptedProjectRevisionV3,
    result: Extract<AcceptedProjectRevisionLoadAttemptV2, { readonly kind: "loaded" }>,
  ) => {
    const correspondence = result.material.correspondence?.index;
    if (correspondence?.correspondenceId !== accepted.authoredSites.correspondenceId) {
      throw new TypeError("accepted correspondence sidecar does not match its record");
    }
    return Object.freeze({
      kind: "loaded" as const,
      material: Object.freeze({
        accepted: result.value,
        source: result.material.source,
        assets: result.material.assets,
        normalized: result.material.normalized,
        ...(correspondence === undefined ? {} : { correspondence }),
      }),
    });
  };
  const load = async (accepted: AcceptedProjectRevisionV3) => {
    const result = await history.loadAcceptedRevision({
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
    });
    return result.kind === "loaded" ? adapt(accepted, result) : result;
  };

  const facts: ColdFactProvider = Object.freeze({
    accepted: () => history.accepted(),
    readCatalogRecords: (digests: readonly string[]) => history.readCatalogRecords(digests),
    async loadAccepted(selector: Parameters<ColdFactProvider["loadAccepted"]>[0]) {
      try {
        const current = history.accepted();
        if (current === null) return { kind: "missing" as const };
        const result =
          selector.kind === "accepted-revision"
            ? await load(selector.accepted)
            : await history
                .loadAcceptedTransitionEndpoint(selector.endpoint)
                .then((loaded) =>
                  loaded.kind === "loaded" ? adapt(loaded.value, loaded) : loaded,
                );
        if (result.kind === "loaded") return result;
        return {
          kind: "held" as const,
          diagnostics: [coldHistoryDiagnostic(result.diagnostics[0])] as const,
        };
      } catch (error) {
        return {
          kind: "held" as const,
          diagnostics: [coldHistoryDiagnostic(error)] as const,
        };
      }
    },
    async loadAcceptedTransitionAuthority(endpoint: AcceptedProjectTransitionEndpointV2) {
      try {
        const result = await history.loadAcceptedTransitionAuthority(endpoint);
        if (result.kind === "loaded")
          return {
            kind: "loaded" as const,
            authority: Object.freeze({
              accepted: result.value,
              transition: result.transition,
            }),
          };
        return {
          kind: "held" as const,
          diagnostics: [coldHistoryDiagnostic(result.diagnostics[0])] as const,
        };
      } catch (error) {
        return {
          kind: "held" as const,
          diagnostics: [coldHistoryDiagnostic(error)] as const,
        };
      }
    },
  });

  const recovery: ColdPreparationRecoveryAuthorityV1 = Object.freeze({
    async loadStyle(accepted: AcceptedProjectRevisionV3, signal: AbortSignal) {
      if (signal.aborted) return { kind: "cancelled" as const };
      try {
        const loaded = await history.loadAcceptedRevision({
          acceptedRevisionId: accepted.acceptedRevisionId,
          acceptedRecordId: accepted.acceptedRecordId,
        });
        if (signal.aborted) return { kind: "cancelled" as const };
        if (loaded.kind === "held")
          return {
            kind: "held" as const,
            diagnostics: [coldHistoryDiagnostic(loaded.diagnostics[0])] as const,
          };
        if (accepted.styleRoot === undefined && loaded.material.stylePublication === undefined) {
          return { kind: "unselected" as const };
        }
        if (accepted.styleRoot === undefined || loaded.material.stylePublication === undefined) {
          throw new TypeError("accepted style root and retained publication disagree");
        }
        const decoded = new Map(
          loaded.material.stylePublication.objects.map((object) => {
            const value = decodeAcceptedHistoryStyleObject(object.bytes);
            return [value.kind, value.value] as const;
          }),
        );
        const requireStyle = <T>(kind: Parameters<typeof decoded.get>[0]): T => {
          const value = decoded.get(kind);
          if (value === undefined) throw new TypeError(`accepted style ${kind} is missing`);
          return value as T;
        };
        const material: AcceptedColdStyleMaterialV1 = Object.freeze({
          acceptedRevisionId: accepted.acceptedRevisionId,
          acceptedRecordId: accepted.acceptedRecordId,
          acceptedStyleState: requireStyle<AcceptedStyleStateV1>("accepted-state"),
          epoch: requireStyle<StyleAccumulatorEpochV1>("epoch"),
          accumulator: requireStyle<StyleCandidateAccumulatorV1>("accumulator"),
          projection: requireStyle<StyledProjectProjectionV3>("styled-project"),
          evidence: requireStyle<FinalStyleEvidenceV2>("evidence"),
          compileInput: requireStyle<FinalStyleCompileInputV2>("compile-input"),
          artifact: requireStyle<FinalStyleArtifactV1>("artifact"),
          safetyCertificate: requireStyle<FinalStyleSafetyCertificateV1>("safety-certificate"),
        });
        if (
          material.acceptedStyleState.acceptedStyleStateId !==
          accepted.styleRoot.acceptedStyleStateId
        ) {
          throw new TypeError("accepted style state does not match its record");
        }
        return { kind: "loaded" as const, material };
      } catch (error) {
        return {
          kind: "held" as const,
          diagnostics: [coldHistoryDiagnostic(error)] as const,
        };
      }
    },
  });
  const { loadAnalysisSnapshot, writeAnalysisSnapshot } = history;
  if (loadAnalysisSnapshot === undefined || writeAnalysisSnapshot === undefined) {
    return Object.freeze({ facts, recovery });
  }
  const analysisSnapshots: ProjectAnalysisSnapshotStoreV2 = Object.freeze({
    load: (selector: Parameters<ProjectAnalysisSnapshotStoreV2["load"]>[0]) =>
      loadAnalysisSnapshot.call(history, selector),
    write: (snapshot: ProjectAnalysisSnapshotV2) => writeAnalysisSnapshot.call(history, snapshot),
  });
  return Object.freeze({ facts, recovery, analysisSnapshots });
}

/** `node` as a canonical value: as it is when the normalized-tree constructors built it. */
function canonicalNormalizedTreeNode(node: NormalizedTreeNode): NormalizedTreeNode {
  if (isIssuedNormalizedProjectTreeNodeV2(node)) return node;
  workCount("history.commit.normalized-node-decodes");
  return node.kind === "leaf"
    ? decodeNormalizedProjectTreeLeafV2(encodeNormalizedProjectTreeLeafV2(node))
    : decodeNormalizedProjectTreeBranchV2(encodeNormalizedProjectTreeBranchV2(node));
}

const NO_NORMALIZED_NODES: ReadonlyMap<string, NormalizedTreeNode> = new Map();
const NO_NORMALIZED_MATERIAL: ReadonlyMap<string, NormalizedProjectMaterialV2> = new Map();

class FinalAcceptedProjectHistory implements NativeAcceptedProjectHistory {
  private current: AcceptedProjectRevisionV3 | null = null;
  private currentEntry: FinalAcceptedHistoryWalEntryV3 | null = null;
  /** The revision an overlapped commit built and has not yet written (`prospectiveAccepted`). */
  private prospective: AcceptedProjectRevisionV3 | null = null;
  /**
   * `openingContentKept`'s scan: the opening's manifests and the last sequence checked against
   * them; null once a revision changed them, which no later revision undoes. Unset until read.
   */
  private openingContent:
    | { readonly source: string; readonly assets: string; through: number }
    | null
    | undefined;
  private serving = false;
  private deliveredRecordId: AcceptedProjectRevisionV3["acceptedRecordId"] | null = null;
  /**
   * A completed delivery's row compression and due WAL checkpoint, waiting
   * `WAL_CHECKPOINT_DELAY_MS` (`scheduleIdleWrites`).
   */
  private checkpointTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly workBaselines = new WeakMap<
    MutableWork,
    ReturnType<SqliteAcceptedHistoryStore["workSnapshot"]>
  >();
  private queue: Promise<void> = Promise.resolve();
  /** The previous snapshot encode's pages; unchanged pages keep their bytes and ids. */
  private readonly analysisSnapshotPages = createProjectAnalysisSnapshotPagesV2();
  private poisoned: AcceptedHistoryDiagnostic | null = null;
  private recovered = false;
  private identity: {
    readonly sessionId: string;
    readonly walEpoch: string;
  } | null = null;
  private readonly projections = new RecentEntries<ProjectionMaterial>(PROJECTION_LIMIT);
  /** By manifest id; a manifest beyond the bound is loaded again from its accepted row. */
  private readonly sourceTrees = new RecentEntries<{
    readonly tree: ProjectSourceTreeV1;
    readonly addresses: SourceAddresses;
  }>(SOURCE_TREE_LIMIT);
  /** By manifest id; a state beyond the bound is loaded again from its accepted row. */
  private readonly assetStates = new RecentEntries<AssetState>(ASSET_STATE_LIMIT);
  /**
   * The head's state below holds exactly the accepted head: only the head's commit or its first
   * load writes it. `headSourceHashes` holds the head's authored files' hashes by path, all of
   * them for the source manifest `sourceHashHead`; another hash is computed where it is read
   * (`sourceHashOf`) and not kept.
   */
  private headSourceHashes = new Map<string, SourceHash>();
  private sourceHashHead: string | undefined;
  /** Head leaves naming each normalized material id: equal content shares one id across paths. */
  private readonly normalizedMaterialRefs = new Map<string, number>();
  private normalizedMaterial = new Map<string, NormalizedProjectMaterialV2>();
  private normalizedMaterialAddresses = new Map<string, string>();
  private normalizedNodeAddresses = new Map<string, string>();
  private normalizedNodes = new Map<
    string,
    NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2
  >();
  private normalizedHead: {
    readonly revisionId: string;
    readonly root: NormalizedTreeNode | null;
  } | null = null;
  /** The head's normalized material's byte length. */
  private normalizedMaterialBytes = 0;
  /**
   * History's own tree: each branch it walked or loaded to its two child nodes, each module or
   * stylesheet leaf to its material, so a retained tree is read from its root alone.
   */
  private readonly normalizedLinks = new WeakMap<
    NormalizedTreeNode,
    readonly [NormalizedTreeNode, NormalizedTreeNode] | NormalizedProjectMaterialV2
  >();
  /** Each retained material with its row's accepted value, so a hit reads no row. */
  private readonly loadedAcceptedMaterials = new Map<
    string,
    Readonly<{ value: AcceptedProjectRevisionV3; material: LoadedAcceptedProjectMaterialV2 }>
  >();
  /** Parsed catalog records by digest, each hashed once; records are immutable. */
  private readonly catalogRecords = new Map<string, CatalogRecordV1>();

  // Keys are private publication rows. Their first address owns a snapshot, so
  // later internal stages cannot observe mutation of a retained byte array.
  private readonly ownedObjects = new WeakMap<
    AcceptedHistoryObjectInputV1,
    ReturnType<typeof sqliteAcceptedHistoryObject>
  >();
  private readonly stagedObjects = new Map<
    string,
    ReturnType<typeof sqliteAcceptedHistoryObject>
  >();
  // Unchanged artifacts, rosters and correspondence parts reuse their owned object and verified id
  // instead of being encoded and hashed again on every edit.
  // Exact private artifact arrays and immutable atlas carriers own these rows. A supplied
  // id never selects this path; canonicalSidecars or the atlas issuer admitted the key.
  private readonly retainedPublicationRows = new WeakMap<
    object,
    {
      readonly row: AcceptedHistoryObjectInputV1;
      readonly address: string;
      readonly durable: DurableCanonicalObjectV1;
    }
  >();
  /**
   * `family\0id` to the address of a part tree object, roster, part or artifact this history added
   * or read, or of a roster, correspondence or artifact a load read. An entry is used only while
   * storage or the attempt holds its address.
   */
  private readonly durableAddresses = new Map<string, string>();
  /**
   * The addresses below a part tree node, roster or correspondence object this history added or
   * read: a node's children in tree order, a holder's root. A commit walks the head's tree beside
   * its own through them, reading only an object it lacks (one stored before a reopen).
   */
  private readonly treeBelow = new Map<string, readonly (string | undefined)[]>();
  /**
   * The physical piece id of each interpreted artifact id a commit hashed or a load read from its
   * stored reference row. An interpreted id names its bytes under a domain, so its piece id is
   * another hash of the same bytes; a content id's piece id is its own digest.
   */
  private readonly artifactPieceIds = new Map<string, string>();
  private readonly objectDurableReferences = new WeakMap<
    AcceptedHistoryObjectInputV1,
    { readonly family: DurableObjectFamily; readonly id: string }
  >();
  private readonly largeObjects = new LargeObjectReuse<
    ReturnType<typeof sqliteAcceptedHistoryObject>
  >();
  private readonly verifiedArtifactSidecars = new VerifiedArtifactIds();
  /**
   * The publication the last installed commit named. Storage keeps every committed object for
   * good, and that commit verified each artifact's bytes against its id, so the next commit takes
   * an artifact with the same id and the same array, an id-list chunk with the same id and a
   * retention chunk with the same roots as stored, without checking, hashing or staging them
   * again: its whole-publication walks touch only what the edit changed. A durable read that
   * refuses a row drops it, so that row is checked again as a cold commit checks it.
   */
  private committedPublication: CommittedPublicationV1 | undefined;
  private readonly stagedDurableObjects = new Map<string, DurableCanonicalObjectV1>();
  /**
   * Ids storage holds that the latest two commits wrote or looked up. A warm commit looks
   * up almost only ids its predecessor wrote or looked up; an older id is read back from storage.
   */
  private readonly verifiedCommittedObjects: GenerationIds;
  private readonly verifiedCommittedDurableObjects: GenerationIds;
  /** Durable rows a decoding read refused: a later trusted read does not count them as verified. */
  private readonly refusedDurableObjects = new Set<string>();
  /** Recovery selected a head whose predecessor state no load has installed yet. */
  private recoveredHeadUnloaded = false;
  constructor(
    private readonly sqliteStore: SqliteAcceptedHistoryStore,
    private readonly observeProgress: (event: AcceptedProjectProgressEventV1) => void,
    private readonly verifyLoadedMaterial = false,
    committedIdLimit = COMMITTED_ID_LIMIT,
  ) {
    this.verifiedCommittedObjects = new GenerationIds(committedIdLimit);
    this.verifiedCommittedDurableObjects = new GenerationIds(committedIdLimit);
  }
  get nativeFilesystem(): boolean {
    return this.sqliteStore.nativeFilesystem;
  }

  accepted(): AcceptedProjectRevisionV3 | null {
    return this.current;
  }

  prospectiveAccepted(): AcceptedProjectRevisionV3 | null {
    return this.prospective;
  }

  openingContentKept(): boolean {
    const latest = this.current;
    if (latest === null || this.poisoned !== null || this.openingContent === null) return false;
    try {
      const at = (sequence: number) =>
        sequence === latest.head.seq
          ? latest
          : this.sqliteStore.readEntryBySequence(sequence)?.entry.acceptedRevision;
      let scan = this.openingContent;
      if (scan === undefined) {
        const opening = at(0);
        if (opening === undefined) return false;
        scan = this.openingContent = {
          source: opening.sourceManifestId,
          assets: opening.projectAssetManifestId,
          through: 0,
        };
      }
      // Each revision is checked once per recovery: a status read after no commit reads nothing.
      while (scan.through < latest.head.seq) {
        const next = at(scan.through + 1);
        if (next === undefined) return false;
        if (next.sourceManifestId !== scan.source || next.projectAssetManifestId !== scan.assets) {
          this.openingContent = null;
          return false;
        }
        scan.through += 1;
      }
      return scan.through === latest.head.seq;
    } catch {
      return false;
    }
  }

  resolveRevisionRef(ref: string): Promise<AcceptedProjectRevisionSelectorV2> {
    return this.serialized(async () =>
      this.sqliteStore.readTransaction(() =>
        this.sqliteStore.annotations.resolveRef(ref, this.sqliteStore.revisionShortLength()),
      ),
    );
  }
  readHistoryPage(input: {
    readonly limit: number;
    readonly cursor?: { readonly observationVersion: number; readonly beforeSequence: number };
  }): Promise<RevisionHistoryPageV1> {
    return this.serialized(async () => this.sqliteStore.annotations.historyPage(input));
  }
  readMilestonesPage(input: {
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<MilestoneHistoryPageV1> {
    return this.serialized(async () => this.sqliteStore.annotations.milestonePage(input));
  }
  readMilestoneMembersPage(input: {
    readonly milestoneId: string;
    readonly limit: number;
    readonly cursor?: { readonly observationVersion: number; readonly afterSequence: number };
  }): Promise<MilestoneMemberHistoryPageV1> {
    return this.serialized(async () => this.sqliteStore.annotations.milestoneMembersPage(input));
  }
  readRevisionAnnotation(
    selector: AcceptedProjectRevisionSelectorV2,
  ): Promise<RevisionAnnotationV1 | null> {
    return this.serialized(async () => this.sqliteStore.annotations.annotation(selector));
  }
  readInitialRevisionAnnotation(
    selector: AcceptedProjectRevisionSelectorV2,
  ): Promise<RevisionAnnotationV1 | null> {
    return this.serialized(async () => this.sqliteStore.annotations.initialAnnotation(selector));
  }
  readRestoreAcceptance(operationId: string): Promise<RevisionAnnotationV1 | null> {
    return this.serialized(async () => this.sqliteStore.annotations.restoreAcceptance(operationId));
  }
  readHistoryOperationReceipt(
    operationId: string,
  ): Promise<HistoryMutationResultV1<unknown> | null> {
    return this.serialized(async () => this.sqliteStore.annotations.operationReceipt(operationId));
  }
  readMilestone(id: string): Promise<ProjectMilestoneSummaryV1 | null> {
    return this.serialized(async () => this.sqliteStore.annotations.milestone(id));
  }
  readDefaultMilestoneId(): Promise<string | null> {
    return this.serialized(async () => this.sqliteStore.annotations.defaultMilestoneId());
  }
  readViewSelection(): Promise<ProjectViewSelectionV1> {
    return this.serialized(async () => this.sqliteStore.annotations.viewSelection());
  }
  mutateHistory(
    operationId: string,
    operation: HistoryMutationV1,
  ): Promise<HistoryMutationResultV1<unknown>> {
    return this.serialized(async () => {
      if (!this.recovered) await this.recoverNow(this.newWork());
      return this.sqliteStore.annotations.mutate(operationId, operation);
    });
  }

  private emitProgress(event: AcceptedProjectProgressEventV1): void {
    try {
      this.observeProgress(event);
    } catch {
      // Optional observation cannot change accepted-history ownership.
    }
  }

  runIfCurrent<T>(
    selector: AcceptedProjectRevisionSelectorV2,
    operation: () => Promise<T>,
  ): Promise<Readonly<{ kind: "current"; value: T }> | Readonly<{ kind: "stale" }>> {
    const current = this.current;
    if (current === null || !selectorMatches(selector, current)) {
      return Promise.resolve(Object.freeze({ kind: "stale" as const }));
    }
    // The external operation must not own the accepted-history queue: a slow
    // gateway must never delay a later logical acceptance. Recheck on its
    // completion so its owner can withdraw a stale external effect.
    return operation().then((value) =>
      this.serialized(async () => {
        const completedCurrent = this.current;
        return completedCurrent !== null && selectorMatches(selector, completedCurrent)
          ? Object.freeze({ kind: "current" as const, value })
          : Object.freeze({ kind: "stale" as const });
      }),
    );
  }

  revisionShortLength(): number {
    return this.sqliteStore.revisionShortLength();
  }

  deliveryStatus(): ReturnType<NativeAcceptedProjectHistory["deliveryStatus"]> {
    const accepted = this.current;
    if (!this.serving || accepted === null) return Object.freeze({ kind: "none" });
    return Object.freeze({
      kind:
        this.poisoned === null && this.deliveredRecordId === accepted.acceptedRecordId
          ? "complete"
          : "pending",
      accepted,
    });
  }

  newestDeliveredSelector(): ReturnType<NativeAcceptedProjectHistory["newestDeliveredSelector"]> {
    const accepted = this.sqliteStore.readNewestDeliveredEntry()?.entry.acceptedRevision;
    return accepted === undefined
      ? null
      : Object.freeze({
          head: accepted.head,
          acceptedRevisionId: accepted.acceptedRevisionId,
          acceptedRecordId: accepted.acceptedRecordId,
        });
  }

  completeDelivery(
    completion: AcceptedProjectRevisionSelectorV2 & {
      readonly deliveryIntentId: NonNullable<AcceptedProjectRevisionV3["deliveryIntentId"]>;
    },
  ): Promise<boolean> {
    const { acceptedRevisionId, acceptedRecordId, deliveryIntentId } = completion;
    return this.serialized(async () => {
      const current = this.current;
      if (
        !this.recovered ||
        this.poisoned !== null ||
        current === null ||
        current.acceptedRevisionId !== acceptedRevisionId ||
        current.acceptedRecordId !== acceptedRecordId ||
        current.deliveryIntentId !== deliveryIntentId
      )
        return false;
      this.deliveredRecordId = acceptedRecordId;
      try {
        this.sqliteStore.acknowledgeDelivery({
          acceptedRevisionId,
          acceptedRecordId,
          deliveryIntentId,
        });
      } catch {
        // The gateway already serves this exact revision. Leave recovery an
        // unacknowledged row so it safely repeats delivery after restart.
        this.deliveredRecordId = null;
      }
      if (this.deliveredRecordId === acceptedRecordId)
        this.emitProgress(Object.freeze({ kind: "delivered", accepted: current }));
      this.scheduleIdleWrites();
      return true;
    });
  }

  permitPermanentDeliverySupersession(
    refusal: AcceptedProjectRevisionSelectorV2 & {
      readonly deliveryIntentId: NonNullable<AcceptedProjectRevisionV3["deliveryIntentId"]>;
    },
  ): Promise<boolean> {
    const { acceptedRevisionId, acceptedRecordId, deliveryIntentId } = refusal;
    return this.serialized(async () => {
      const current = this.current;
      if (
        !this.recovered ||
        this.poisoned !== null ||
        !this.serving ||
        current === null ||
        this.deliveredRecordId === current.acceptedRecordId ||
        current.acceptedRevisionId !== acceptedRevisionId ||
        current.acceptedRecordId !== acceptedRecordId ||
        current.deliveryIntentId !== deliveryIntentId
      )
        return false;
      return true;
    });
  }

  lookupAcceptedAssessment(
    value: Exclude<AdmissionAssessmentV2, { readonly outcome: "refuse" }>,
  ): Promise<AcceptedAssessmentLookupAttemptV2> {
    // Detach before queueing so a mutable caller cannot retarget the lookup.
    let assessment: AdmissionAssessmentV2;
    try {
      assessment = decodeAdmissionAssessmentV2(encodeAdmissionAssessmentV2(value));
      if (assessment.outcome === "refuse") throw new TypeError("refusal cannot be accepted");
    } catch {
      return Promise.resolve({ kind: "held", diagnostics: [inputDiagnostic()], work: ZERO_WORK });
    }
    return this.serialized(async () => {
      const report = this.newWork();
      try {
        if (this.poisoned !== null)
          return {
            kind: "held" as const,
            diagnostics: [this.poisoned] as const,
            work: this.finishWork(report),
          };
        if (!this.recovered) await this.recoverNow(report);
        const row = this.sqliteStore
          .readEntriesByAssessment(assessment.assessmentId)
          .map((snapshot) => snapshot.entry)
          .find((candidate) =>
            occurrenceMatches(candidate.assessment.occurrence, assessment.occurrence),
          );
        if (
          row === undefined ||
          row.assessment.assessmentId !== assessment.assessmentId ||
          !occurrenceMatches(row.assessment.occurrence, assessment.occurrence)
        ) {
          return { kind: "not-accepted" as const, work: this.finishWork(report) };
        }
        // Commit/recovery verified this immutable WAL row. The current head may
        // be later; neither a request-ledger receipt nor current content is proof.
        return {
          kind: "accepted" as const,
          value: row.acceptedRevision,
          work: this.finishWork(report),
        };
      } catch (error) {
        if (error instanceof DurableOperationError) mergeDurableWork(report, error.work);
        return {
          kind: "held" as const,
          diagnostics: [integrityDiagnosticOf(error)] as const,
          work: this.finishWork(report),
        };
      }
    });
  }

  lookupInvocation(invocationId: string): AcceptedInvocationLookupV1 {
    if (this.poisoned !== null) return { kind: "held", diagnostics: [this.poisoned] };
    try {
      const found = this.sqliteStore.annotations.invocation(invocationId);
      if (found === null) return { kind: "absent" };
      const row = this.sqliteStore.readEntryBySelector(found.accepted)?.entry;
      if (row === undefined || !selectorMatches(found.accepted, row.acceptedRevision))
        throw new AcceptedProjectHistoryIntegrityError("history-gap");
      return {
        kind: "committed",
        accepted: row.acceptedRevision,
        previous: found.previous,
        key: found.key,
      };
    } catch (error) {
      return { kind: "held", diagnostics: [integrityDiagnosticOf(error)] };
    }
  }

  lookupRevisionInvocation(
    accepted: AcceptedProjectRevisionSelectorV2,
  ): ReturnType<AcceptedProjectHistory["lookupRevisionInvocation"]> {
    if (this.poisoned !== null) return { kind: "held", diagnostics: [this.poisoned] };
    try {
      const found = this.sqliteStore.annotations.invocationAt(accepted);
      return found === null
        ? { kind: "absent" }
        : { kind: "committed", previous: found.previous, key: found.key };
    } catch (error) {
      return { kind: "held", diagnostics: [integrityDiagnosticOf(error)] };
    }
  }

  projectOccurrence(
    requestValue: ProspectiveAcceptedOccurrenceRequestV2,
    signal: AbortSignal,
  ): Promise<ProspectiveAcceptedOccurrenceAttemptV2> {
    return this.serialized(async () => {
      const report = this.newWork();
      if (signal.aborted) return { kind: "cancelled" as const, work: this.finishWork(report) };
      if (this.poisoned)
        return {
          kind: "held" as const,
          diagnostics: [this.poisoned] as const,
          work: this.finishWork(report),
        };
      let request: ProspectiveAcceptedOccurrenceRequestV2;
      try {
        // An issued request is canonical and carries the bytes of the assets it adds; any other
        // value is round-tripped into one, which names those assets by reference only.
        request = isOwnedProspectiveAcceptedOccurrenceRequestV2(requestValue)
          ? requestValue
          : decodeProspectiveAcceptedOccurrenceRequestV2(
              encodeProspectiveAcceptedOccurrenceRequestV2(requestValue),
            );
      } catch {
        return {
          kind: "held" as const,
          diagnostics: [inputDiagnostic()] as const,
          work: this.finishWork(report),
        };
      }
      try {
        if (!this.recovered) await this.recoverNow(report);
        if (!this.requestMatchesCurrent(request))
          return { kind: "stale" as const, work: this.finishWork(report) };
        const material = await this.projectMaterial(request, report);
        if (signal.aborted) return { kind: "cancelled" as const, work: this.finishWork(report) };
        this.projections.set(request.requestId, material);
        return {
          kind: "projected" as const,
          occurrence: material.occurrence,
          work: this.finishWork(report),
        };
      } catch (error) {
        if (error instanceof DurableOperationError) mergeDurableWork(report, error.work);
        return {
          kind: "held" as const,
          diagnostics: [
            error instanceof ProjectSourceError ||
            error instanceof TypeError ||
            error instanceof RangeError
              ? inputDiagnostic()
              : integrityDiagnosticOf(error),
          ] as const,
          work: this.finishWork(report),
        };
      }
    });
  }

  commit(
    request: ProspectiveAcceptedProjectV2,
    signal: AbortSignal,
    overlap?: AcceptedCommitOverlapV1,
  ): Promise<AcceptedProjectCommitAttemptV2> {
    const acceptedAuthoredSitePublication = acceptedAuthoredSitePublicationFromAttemptV1(
      request.authoredSiteAttempt,
      request.prepared,
      request.occurrence,
    ) as AcceptedAuthoredSitePublicationV1;
    // Two phases. The first checks the request and builds the revision and its owned material,
    // writing nothing that claims it stored or current. The second (`write`) stages its objects,
    // runs the COMMIT and installs it. Without `overlap` they run back to back, as one operation.
    type BuiltAcceptanceV1 = Readonly<{
      kind: "built";
      accepted: AcceptedProjectRevisionV3;
      material: LoadedAcceptedProjectMaterialV2;
      write: () => AcceptedProjectCommitAttemptV2;
    }>;
    const built = this.serialized(
      async (): Promise<AcceptedProjectCommitAttemptV2 | BuiltAcceptanceV1> => {
        const report = this.newWork();
        if (signal.aborted) return { kind: "cancelled" as const, work: this.finishWork(report) };
        if (this.poisoned)
          return {
            kind: "held" as const,
            diagnostics: [this.poisoned] as const,
            work: this.finishWork(report),
          };
        if (
          this.sqliteStore.annotations.viewSelection().mode === "historical" &&
          request.restoreProvenance === undefined
        )
          throw new HistoryMetadataError("historical-mode");
        let inputComplete = false;
        const failed = (error: unknown): AcceptedProjectCommitAttemptV2 => {
          if (error instanceof DurableOperationError) mergeDurableWork(report, error.work);
          this.clearStaged();
          const malformed =
            !inputComplete &&
            (error instanceof TypeError ||
              error instanceof RangeError ||
              error instanceof ProjectSourceError);
          return {
            kind: malformed ? ("refused" as const) : ("held" as const),
            diagnostics: [malformed ? inputDiagnostic() : integrityDiagnosticOf(error)] as const,
            work: this.finishWork(report),
          };
        };
        try {
          const prepareStarted = workStart();
          if (!this.recovered) await this.recoverNow(report);
          // A value the codec module constructed or decoded is canonical and frozen; only any other
          // value is round-tripped into one.
          const occurrenceRequest = isOwnedProspectiveAcceptedOccurrenceRequestV2(
            request.occurrenceRequest,
          )
            ? request.occurrenceRequest
            : decodeProspectiveAcceptedOccurrenceRequestV2(
                encodeProspectiveAcceptedOccurrenceRequestV2(request.occurrenceRequest),
              );
          if (!this.requestMatchesCurrent(occurrenceRequest))
            return { kind: "stale" as const, work: this.finishWork(report) };
          await this.loadRecoveredHeadState(report);
          const prepared = isOwnedPreparedRevisionV3(request.prepared)
            ? request.prepared
            : decodePreparedRevisionV3(encodePreparedRevisionV3(request.prepared));
          const assessment = validateAdmissionAssessmentV2(request.assessment, prepared);
          if (assessment.outcome === "refuse") throw new TypeError("refusal cannot be committed");
          const admission = validateAcceptedAdmissionProofV3(
            decodeAcceptedAdmissionProofV3(encodeAcceptedAdmissionProofV3(request.admission)),
            assessment,
          );
          if (
            occurrenceRequest.requestId !== prepared.occurrenceRequest.requestId ||
            occurrenceRequest.requestId !== assessment.occurrence.requestId ||
            !occurrenceMatches(request.occurrence, assessment.occurrence)
          )
            throw new TypeError("prospective occurrence cross-reference mismatch");
          const material = await this.projectMaterial(occurrenceRequest, report);
          if (!occurrenceMatches(material.occurrence, request.occurrence))
            return { kind: "stale" as const, work: this.finishWork(report) };
          if (signal.aborted) return { kind: "cancelled" as const, work: this.finishWork(report) };
          const validateStarted = workStart();
          const normalized = await this.validateNormalized(
            request.normalized,
            prepared,
            material,
            report,
          );
          workEnd("history.commit.validate-normalized", validateStarted);
          workCount("history.commit.normalized-nodes", normalized.nodes.size);
          workCount("history.commit.normalized-material", normalized.material.size);
          if (
            normalized.revision.normalizedProjectRevisionId !==
            material.occurrence.normalizedProjectRevisionId
          )
            throw new TypeError("normalized publication does not bind occurrence");
          const style =
            request.stylePublication === undefined
              ? undefined
              : this.canonicalStyle(request.stylePublication, prepared, material.occurrence);
          if (prepared.style?.acceptedStyleStateId !== style?.acceptedStyleStateId)
            throw new TypeError("style or authority publication does not bind occurrence");
          const delivery =
            request.deliveryIntent === undefined
              ? undefined
              : await validateProjectDeliveryIntentV4(
                  request.deliveryIntent,
                  material.occurrence,
                  style === undefined
                    ? null
                    : {
                        acceptedStyleStateId: style.acceptedStyleStateId,
                        artifactId: prepared.style!.artifactId,
                      },
                  {
                    verifyAcknowledgement: (acknowledgement) =>
                      this.verifyProjectedAcknowledgedContent(material, acknowledgement, report),
                  },
                );
          if ((delivery !== undefined) !== this.serving)
            throw new TypeError(
              this.serving
                ? "serving acceptance requires an exact delivery intent"
                : "offline acceptance forbids a delivery intent",
            );
          const authoredSites = canonicalAcceptedAuthoredSitesV1(
            acceptedAuthoredSitePublication,
            material.occurrence,
          );
          const accepted = acceptedProjectRevisionV3({
            revision: 3,
            admissionConfiguration: prepared.admissionConfiguration,
            acceptedRevisionId: material.occurrence.acceptedRevisionId,
            head: material.occurrence.head,
            sourceManifestId: material.occurrence.sourceManifestId,
            projectAssetManifestId: material.occurrence.projectAssetManifestId,
            derivedManifestId: normalized.manifest.manifestId,
            normalizedProjectRevisionId: normalized.revision.normalizedProjectRevisionId,
            derivationAuthority: {
              kind: "derivation-context",
              derivationContextId: prepared.derivationContextId,
            },
            admission,
            authoredSites: authoredSites.roots,
            ...(prepared.ecosystem === undefined ? {} : { ecosystem: prepared.ecosystem }),
            clientArtifactAuthorityId: request.artifactAuthority.clientArtifactAuthorityId,
            serverArtifactAuthorityId: request.artifactAuthority.serverArtifactAuthorityId,
            ...(style === undefined
              ? {}
              : {
                  styleRoot: {
                    kind: "accepted-style-state" as const,
                    acceptedStyleStateId: style.acceptedStyleStateId,
                  },
                }),
            ...(delivery === undefined ? {} : { deliveryIntentId: delivery.intentId }),
          });
          const pendingMetadata = captureMilestoneAssignmentV1(
            request.revisionMetadata ?? {},
            this.sqliteStore.annotations.defaultMilestoneId(),
          );
          const origin: RevisionOriginV1 =
            occurrenceRequest.kind === "opening" ? "opening" : request.origin;
          // A `karst` restore is a replay load's reset to the opening: titled for that, not for its target.
          const titleInput: RevisionTitleInputV1 =
            origin === "karst" && request.restoreProvenance !== undefined
              ? ({ kind: "replay-reset" } as const)
              : request.restoreProvenance?.kind === "milestone"
                ? ({
                    kind: "restore-milestone",
                    milestoneTitle: request.restoreProvenance.milestoneTitle,
                  } as const)
                : request.restoreProvenance?.kind === "revision" &&
                    request.restoreProvenance.targetTitle !== undefined
                  ? ({
                      kind: "restore-revision",
                      targetTitle: request.restoreProvenance.targetTitle,
                    } as const)
                  : request.libraryChange !== undefined && occurrenceRequest.kind !== "opening"
                    ? ({ kind: "library", libraries: request.libraryChange } as const)
                    : occurrenceRequest.kind === "opening"
                      ? { kind: "opening" }
                      : origin === "karst"
                        ? karstTitleInput(occurrenceRequest)
                        : ({
                            kind: "successor",
                            sourceDelta: occurrenceRequest.sourceDelta,
                            assetDelta: occurrenceRequest.assetDelta,
                          } as const);
          const revisionMetadata = resolveRevisionMetadataV1(pendingMetadata, titleInput);
          const fallbackTitle = formatRevisionTitleV1(titleInput);
          const transition = sourceCompleteAcceptedTransitionV3(
            material.occurrence.kind === "opening"
              ? {
                  revision: 3,
                  kind: "opening",
                  from: null,
                  to: endpointOf(material.occurrence),
                  ...(request.transitionPins === undefined ? {} : { pins: request.transitionPins }),
                }
              : {
                  revision: 3,
                  kind: "successor",
                  from: this.requireCurrentEndpoint(material.occurrence),
                  to: endpointOf(material.occurrence),
                  correspondenceId: authoredSites.roots.correspondenceId!,
                  ...(request.transitionPins === undefined ? {} : { pins: request.transitionPins }),
                },
          );
          if (delivery !== undefined) {
            validateCertifiedSourceTargetV1(delivery.sourceTarget, transition);
            if (delivery.sourceTarget.rosterId !== authoredSites.roots.rosterId) {
              throw new TypeError("delivery source target does not bind the accepted roster");
            }
          }
          const sidecars = this.canonicalSidecars(
            request.sidecars ?? [],
            authoredSites.correspondence,
            prepared,
            material.occurrence,
            delivery,
          );
          const storedAnnotation = parseStoredRevisionAnnotationV1({
            revision: 1,
            accepted: {
              acceptedRevisionId: accepted.acceptedRevisionId,
              acceptedRecordId: accepted.acceptedRecordId,
            },
            ...revisionMetadata,
            version: 0,
            restoreProvenance: request.restoreProvenance ?? null,
          });
          const owned = immutableLoadedAcceptedProjectMaterial(
            Object.freeze({
              source: material.sourceTree.source,
              assets: Object.freeze({ revision: 1 as const, assets: material.assetState.rows }),
              assetRefs: assetRefsOf(material.assetState.rows),
              normalized: this.normalizedView(normalized),
              ...(delivery === undefined ? {} : { deliveryIntent: delivery }),
              ...(delivery === undefined
                ? {}
                : {
                    nativeInstallation: issueAcceptedNativeInstallationMaterialV1({
                      accepted,
                      deliveryIntent: delivery,
                      sourceTree: material.sourceTree,
                      sourceHash: this.sourceHashOf(material.sourceTree, material.sourceHashes),
                      assetManifestId: material.assetState.manifest.manifestId,
                      assets: material.assetState.rows,
                    }),
                  }),
              sidecars,
              ...(authoredSites.correspondence === undefined
                ? {}
                : {
                    correspondence: Object.freeze({
                      index: projectCorrespondenceIndexOfV1(authoredSites.correspondence),
                      parts: authoredSites.correspondence.parts,
                    }),
                  }),
              ...(style === undefined ? {} : { stylePublication: style }),
            }),
            material.sourceTree.manifest.totalByteLength,
          );
          workEnd("history.commit.prepare", prepareStarted);
          const predecessor = this.current;
          const predecessorEntry = this.currentEntry;
          const write = (): AcceptedProjectCommitAttemptV2 => {
            let install: () => AcceptedProjectCommitAttemptV2;
            try {
              // Between the phases only this commit may change the head: the Session FIFO holds
              // every other commit. A head that moved anyway is not this revision's basis.
              if (this.current !== predecessor || this.currentEntry !== predecessorEntry)
                return { kind: "stale" as const, work: this.finishWork(report) };
              if (this.poisoned)
                return {
                  kind: "held" as const,
                  diagnostics: [this.poisoned] as const,
                  work: this.finishWork(report),
                };
              const publicationInputs = workTimed("history.commit.publication-inputs", () =>
                this.publicationInputs({
                  request: occurrenceRequest,
                  prepared,
                  assessment,
                  admission,
                  material,
                  normalized,
                  style,
                  delivery,
                  sidecars,
                  accepted,
                  transition,
                  authoredSites,
                }),
              );
              workCount("history.commit.publication-rows", publicationInputs.rows.length);
              workCount("history.commit.durable-objects", publicationInputs.durableObjects.length);
              const wal = createFinalAcceptedHistoryWalEntryV3({
                kind: "final-accept",
                revision: 3,
                ...publicationInputs.named,
                acceptedRevision: accepted,
                transition,
                assessment,
                ...(delivery === undefined
                  ? {}
                  : { deliveryIntent: projectDeliveryIntentRootV4(delivery) }),
              });
              inputComplete = true;
              // Only rows storage does not already hold are staged and checked: a held object's closure
              // was proven when it was committed.
              const fresh = publicationInputs.rows.filter(
                (input) => !this.verifiedCommittedObjects.has(this.addressObject(input)),
              );
              for (const input of fresh) this.stageObject(input);
              const installStarted = workStart();
              for (const object of publicationInputs.durableObjects)
                this.installDurable(object, report);
              workEnd("history.commit.install-durable", installStarted);
              const closure = workTimed("history.commit.verify-closure", () =>
                this.verifyProspectiveClosure(fresh, publicationInputs.durableReferences),
              );
              mergeDurableWork(report, closure.work);
              if (closure.kind === "missing")
                throw new AcceptedProjectHistoryIntegrityError("missing-closure");
              if (signal.aborted) {
                this.clearStaged();
                return { kind: "cancelled" as const, work: this.finishWork(report) };
              }
              const expectedCurrent =
                this.currentEntry === null
                  ? null
                  : {
                      sequence: this.currentEntry.acceptedRevision.head.seq,
                      entryId: this.currentEntry.entryId,
                      acceptedRevisionId: this.currentEntry.acceptedRevision.acceptedRevisionId,
                      acceptedRecordId: this.currentEntry.acceptedRevision.acceptedRecordId,
                    };
              const commitInput = {
                expectedCurrent,
                revisionMetadata,
                fallbackTitle,
                restoreProvenance: request.restoreProvenance ?? null,
                origin,
                ...(request.invocation === undefined ? {} : { invocation: request.invocation }),
                entry: issuedSqliteAcceptedHistoryEntry(wal),
                objects: Object.freeze([
                  ...this.stagedObjects.values(),
                  ...[...this.stagedDurableObjects.values()].map(
                    sqliteAcceptedHistoryDurableObject,
                  ),
                ]),
                ...(this.current !== null &&
                this.current.acceptedRecordId !== this.deliveredRecordId &&
                this.current.deliveryIntentId !== undefined
                  ? {
                      supersededPendingDelivery: {
                        acceptedRevisionId: this.current.acceptedRevisionId,
                        acceptedRecordId: this.current.acceptedRecordId,
                        deliveryIntentId: this.current.deliveryIntentId,
                      },
                    }
                  : {}),
              } as const;
              // Nothing above claims the revision is stored or current: staged objects and caches
              // keyed by content. A COMMIT that fails discards the staged objects, and the head, its
              // material and the committed ids stay the predecessor's. After it, only assignments,
              // outside the catch below.
              const headInstall = this.planHeadInstall(
                this.current,
                accepted,
                normalized,
                publicationInputs.normalized,
                material,
              );
              const stored = this.commitNow(commitInput);
              if (stored.kind === "refused") {
                this.clearStaged();
                return {
                  kind: "held" as const,
                  diagnostics: [stored.diagnostic] as const,
                  work: this.finishWork(report),
                };
              }
              const annotationAtAcceptance = this.sqliteStore.annotations.reported(
                storedAnnotation,
                {
                  sequence: accepted.head.seq,
                  acceptedAt: stored.acceptedAt,
                  origin,
                },
              );
              install = () => {
                this.current = accepted;
                this.currentEntry = wal;
                this.verifiedCommittedObjects.advance();
                this.verifiedCommittedDurableObjects.advance();
                for (const id of this.stagedObjects.keys()) this.verifiedCommittedObjects.add(id);
                for (const key of this.stagedDurableObjects.keys())
                  this.verifiedCommittedDurableObjects.add(key);
                this.clearStaged();
                this.rememberLoadedAcceptedMaterial(
                  wal.acceptedRevision,
                  owned.material,
                  owned.byteLength + headInstall.normalizedMaterialBytes,
                );
                this.assetStates.set(material.assetState.manifest.manifestId, material.assetState);
                this.committedPublication = publicationInputs.committed;
                this.projections.clear();
                workTimed("history.commit.retain-head", () => this.installHead(headInstall));
                this.emitProgress(Object.freeze({ kind: "acceptance", accepted }));
                // A revision with a delivery compresses its rows once that delivery completes, or
                // at once when undelivered commits leave UNCOMPRESSED_ROWS_CAP_BYTES raw.
                if (
                  delivery === undefined ||
                  this.sqliteStore.uncompressedBytes() >= UNCOMPRESSED_ROWS_CAP_BYTES
                )
                  this.scheduleIdleWrites();
                return {
                  kind: "accepted" as const,
                  accepted,
                  annotationAtAcceptance,
                  work: this.finishWork(report),
                };
              };
            } catch (error) {
              return failed(error);
            }
            return install();
          };
          if (overlap === undefined) return write();
          return Object.freeze({
            kind: "built" as const,
            accepted,
            material: owned.material,
            write: () => workTimed("history.commit.write", write),
          });
        } catch (error) {
          return failed(error);
        }
      },
    );
    if (overlap === undefined) return built as Promise<AcceptedProjectCommitAttemptV2>;
    return built.then(async (first) => {
      if (first.kind !== "built") return first;
      let settle!: (durable: boolean) => void;
      const durable = new Promise<boolean>((resolve) => {
        settle = resolve;
      });
      let result: AcceptedProjectCommitAttemptV2 | undefined;
      this.prospective = first.accepted;
      try {
        // The caller's delivery runs until it would wait; the write follows. A caller that
        // throws or rejects lets the write run at once. Other history operations may run while
        // the caller holds it: the write checks that the head did not move.
        await Promise.resolve()
          .then(() =>
            overlap.prospective(
              Object.freeze({ accepted: first.accepted, material: first.material, durable }),
            ),
          )
          .catch(() => undefined);
        result = await this.serialized(async () => first.write());
        return result;
      } finally {
        this.prospective = null;
        settle(result?.kind === "accepted");
      }
    });
  }

  /**
   * The COMMIT, on the store's own connection: undefined once the entry is stored, else the
   * diagnostic of a COMMIT that did not land. An indeterminate COMMIT is settled by its re-read.
   */
  private commitNow(
    input: SqliteAcceptedHistoryCommitInput,
  ):
    | { readonly kind: "stored"; readonly acceptedAt: number }
    | { readonly kind: "refused"; readonly diagnostic: AcceptedHistoryDiagnostic } {
    // A checkpoint still waiting runs before the next acceptance, as it did in its delivery.
    if (this.checkpointTimer !== undefined) this.checkpointNow();
    const refused = (diagnostic: AcceptedHistoryDiagnostic) =>
      ({ kind: "refused", diagnostic }) as const;
    try {
      const stored = this.sqliteStore.commitAcceptance(
        input,
        issuedSqliteAcceptedHistoryObjectPositions(input.objects),
      );
      return { kind: "stored", acceptedAt: stored.acceptedAt };
    } catch (error) {
      if (!(error instanceof SqliteAcceptedHistoryIndeterminateCommitError))
        return refused(
          error instanceof BrowserStorageQuotaError
            ? storageQuotaDiagnostic()
            : integrityDiagnosticOf(error),
        );
      try {
        const resolved = this.sqliteStore.resolveIndeterminateAcceptance();
        if (resolved.kind === "committed")
          return { kind: "stored", acceptedAt: resolved.snapshot.acceptedAt };
        return refused(
          error.reason instanceof BrowserStorageQuotaError
            ? storageQuotaDiagnostic()
            : ambiguityDiagnostic(),
        );
      } catch {
        return refused(ambiguityDiagnostic());
      }
    }
  }

  loadAcceptedRevision(
    selector: AcceptedProjectRevisionSelectorV2,
  ): Promise<AcceptedProjectRevisionLoadAttemptV2> {
    return this.serialized(async () => {
      const report = this.newWork();
      try {
        const retained = this.retainedAcceptedLoad(selector);
        if (retained !== undefined)
          return { kind: "loaded" as const, ...retained, work: this.finishWork(report) };
        const row = await this.loadAcceptedEntryNow(selector, report);
        const material = await this.loadRetainedAcceptedMaterial(selector, report, row);
        return {
          kind: "loaded" as const,
          value: row.acceptedRevision,
          material,
          work: this.finishWork(report),
        };
      } catch (error) {
        if (error instanceof DurableOperationError) mergeDurableWork(report, error.work);
        return {
          kind: "held" as const,
          diagnostics: [integrityDiagnosticOf(error)] as const,
          work: this.finishWork(report),
        };
      }
    });
  }
  loadAcceptedRecord(
    selector: AcceptedProjectRevisionSelectorV2,
  ): Promise<AcceptedProjectRecordLoadAttemptV1> {
    return this.serialized(async () => {
      try {
        const row = await this.loadAcceptedEntryNow(selector, this.newWork());
        return { kind: "loaded" as const, value: row.acceptedRevision };
      } catch (error) {
        return { kind: "held" as const, diagnostics: [integrityDiagnosticOf(error)] as const };
      }
    });
  }
  loadAcceptedTransitionEndpoint(
    endpointValue: AcceptedProjectTransitionEndpointV2,
  ): Promise<AcceptedProjectRevisionLoadAttemptV2> {
    let endpoint: AcceptedProjectTransitionEndpointV2;
    try {
      endpoint = decodeAcceptedProjectTransitionEndpointV2(
        encodeAcceptedProjectTransitionEndpointV2(endpointValue),
      );
    } catch {
      return Promise.resolve({
        kind: "held",
        diagnostics: [inputDiagnostic()],
        work: ZERO_WORK,
      });
    }
    return this.serialized(async () => {
      const report = this.newWork();
      try {
        if (this.poisoned !== null)
          throw new AcceptedProjectHistoryIntegrityError("corrupt-closure");
        if (!this.recovered) await this.recoverNow(report);
        const row = this.sqliteStore.readEntryByHead(endpoint.head)?.entry;
        if (row === undefined || !sameAcceptedEndpoint(row.acceptedRevision, endpoint)) {
          throw new AcceptedProjectHistoryIntegrityError("history-gap");
        }
        const selector = Object.freeze({
          acceptedRevisionId: row.acceptedRevision.acceptedRevisionId,
          acceptedRecordId: row.acceptedRevision.acceptedRecordId,
        });
        const material = await this.loadRetainedAcceptedMaterial(selector, report, row);
        return {
          kind: "loaded" as const,
          value: row.acceptedRevision,
          material,
          work: this.finishWork(report),
        };
      } catch (error) {
        if (error instanceof DurableOperationError) mergeDurableWork(report, error.work);
        return {
          kind: "held" as const,
          diagnostics: [integrityDiagnosticOf(error)] as const,
          work: this.finishWork(report),
        };
      }
    });
  }
  loadAcceptedTransitionAuthority(
    endpointValue: AcceptedProjectTransitionEndpointV2,
  ): Promise<AcceptedProjectTransitionAuthorityLoadAttemptV2> {
    let endpoint: AcceptedProjectTransitionEndpointV2;
    try {
      endpoint = decodeAcceptedProjectTransitionEndpointV2(
        encodeAcceptedProjectTransitionEndpointV2(endpointValue),
      );
    } catch {
      return Promise.resolve({
        kind: "held",
        diagnostics: [inputDiagnostic()],
        work: ZERO_WORK,
      });
    }
    return this.serialized(async () => {
      const report = this.newWork();
      try {
        if (this.poisoned !== null)
          throw new AcceptedProjectHistoryIntegrityError("corrupt-closure");
        if (!this.recovered) await this.recoverNow(report);
        const row = this.sqliteStore.readEntryByHead(endpoint.head)?.entry;
        if (
          row === undefined ||
          !sameAcceptedEndpoint(row.acceptedRevision, endpoint) ||
          !sameAcceptedEndpoint(row.acceptedRevision, row.transition.to) ||
          (row.transition.kind === "successor"
            ? row.acceptedRevision.authoredSites.correspondenceId !==
              row.transition.correspondenceId
            : row.acceptedRevision.authoredSites.correspondenceId !== undefined)
        ) {
          throw new AcceptedProjectHistoryIntegrityError("history-gap");
        }
        return {
          kind: "loaded" as const,
          value: row.acceptedRevision,
          transition: row.transition,
          work: this.finishWork(report),
        };
      } catch (error) {
        if (error instanceof DurableOperationError) mergeDurableWork(report, error.work);
        return {
          kind: "held" as const,
          diagnostics: [integrityDiagnosticOf(error)] as const,
          work: this.finishWork(report),
        };
      }
    });
  }
  loadAuthoredSiteRoster(rosterId: string): Promise<AcceptedAuthoredSiteRosterLoadAttemptV1> {
    if (!isCanonicalId("b3:", rosterId))
      return Promise.resolve({ kind: "absent", work: ZERO_WORK });
    return this.serialized(async () => {
      const report = this.newWork();
      try {
        if (this.poisoned !== null)
          throw new AcceptedProjectHistoryIntegrityError("corrupt-closure");
        if (!this.recovered) await this.recoverNow(report);
        const stored = this.readVerifiedDurable("authored-site-roster", rosterId);
        if (stored === null) return { kind: "absent" as const, work: this.finishWork(report) };
        if (stored.kind !== "durable-object") {
          throw new DurableObjectIntegrityError("corrupt", "authored-site-roster", rosterId);
        }
        const index = decodeAuthoredSiteRosterIndexV1(stored.object.bytes);
        if (index.rosterId !== rosterId) {
          throw new DurableObjectIntegrityError("divergent", "authored-site-roster", rosterId);
        }
        if (index.kind !== "project")
          return { kind: "absent" as const, work: this.finishWork(report) };
        // A transition also retains its predecessor roster; only the revision
        // whose own roster this is binds its source.
        const row = this.sqliteStore.readEntryByHead(index.head)?.entry;
        if (row === undefined || row.acceptedRevision.authoredSites.rosterId !== rosterId) {
          return { kind: "absent" as const, work: this.finishWork(report) };
        }
        const roster = decodeRetainedAuthoredSiteRoster(stored.object.bytes, (id) => {
          const object = this.loadDurableObject(
            id.startsWith("ptn1_b3:") ? "part-tree-node" : "authored-site-roster-part",
            id,
          );
          mergeDurableWork(report, object.work);
          return object.object.bytes;
        });
        return {
          kind: "loaded" as const,
          value: row.acceptedRevision,
          roster,
          work: this.finishWork(report),
        };
      } catch (error) {
        if (error instanceof DurableOperationError) mergeDurableWork(report, error.work);
        return {
          kind: "held" as const,
          diagnostics: [integrityDiagnosticOf(error)] as const,
          work: this.finishWork(report),
        };
      }
    });
  }
  readSourcePaths(
    selectorValue: AcceptedProjectRevisionSelectorV2,
    pathsValue: readonly string[],
  ): Promise<AcceptedProjectSourcePathReadAttemptV2> {
    let input: ReturnType<typeof bindSourcePathRead>;
    try {
      input = bindSourcePathRead(selectorValue, pathsValue);
    } catch {
      return Promise.resolve({
        kind: "held",
        diagnostics: [inputDiagnostic()],
        work: ZERO_WORK,
      });
    }
    return this.serialized(async () => {
      const report = this.newWork();
      try {
        const row = await this.loadAcceptedEntryNow(input.selector, report);
        const accepted = row.acceptedRevision;
        const state = await this.sourceState(accepted.sourceManifestId, report, row);
        const files: AcceptedProjectSourcePathV2[] = [];
        for (const path of input.paths) {
          const leaf = lookupProjectSource(state.tree, path, this.sourceObserver(report));
          if (leaf === null) continue;
          const address = state.addresses.source.get(leaf.contentId);
          if (address === undefined) {
            throw new AcceptedProjectHistoryIntegrityError("missing-closure");
          }
          const object = this.readHistoryObject(address);
          if (object === null) {
            throw new AcceptedProjectHistoryIntegrityError("missing-closure");
          }
          if (object.kind !== "source") {
            throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
          }
          const bytes = decodeProjectSourceBlob(object.bytes);
          if (bytes.byteLength !== leaf.byteLength) {
            throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
          }
          files.push(
            immutableSourcePath(
              path,
              bytes,
              this.headSourceHashes.get(leaf.path)?.contentId === leaf.contentId
                ? this.headSourceHashes.get(leaf.path)!.hash
                : await sourceContentHash(bytes),
            ),
          );
        }
        return {
          kind: "loaded" as const,
          value: accepted,
          files: Object.freeze(files),
          work: this.finishWork(report),
        };
      } catch (error) {
        if (error instanceof DurableOperationError) {
          mergeDurableWork(report, error.work);
        }
        return {
          kind: "held" as const,
          diagnostics: [integrityDiagnosticOf(error)] as const,
          work: this.finishWork(report),
        };
      }
    });
  }
  recover(): Promise<RecoveredAcceptedProjectV2> {
    return this.serialized(async () => {
      const report = this.newWork();
      try {
        await this.recoverNow(report);
        return {
          kind: "recovered" as const,
          accepted: this.current,
          work: this.finishWork(report),
        };
      } catch (error) {
        if (error instanceof DurableOperationError) mergeDurableWork(report, error.work);
        return {
          kind: "held" as const,
          diagnostics: [integrityDiagnosticOf(error)] as const,
          work: this.finishWork(report),
        };
      }
    });
  }
  checkpoint(): Promise<
    | {
        readonly kind: "checkpoint";
        readonly checkpoint: AcceptedProjectCheckpointDescriptorV2;
        readonly work: AcceptedProjectHistoryWorkReport;
      }
    | {
        readonly kind: "held";
        readonly diagnostics: readonly [AcceptedHistoryDiagnostic, ...AcceptedHistoryDiagnostic[]];
        readonly work: AcceptedProjectHistoryWorkReport;
      }
  > {
    return this.serialized(async () => {
      const report = this.newWork();
      try {
        if (!this.recovered) await this.recoverNow(report);
        const snapshot = this.sqliteStore.readCurrentSnapshot();
        const accepted = snapshot?.entry.acceptedRevision ?? null;
        const checkpoint = createAcceptedProjectCheckpointDescriptorV2({
          revision: 2,
          sessionId: this.sqliteStore.identity.sessionId,
          walEpoch: this.sqliteStore.identity.walEpoch,
          acceptedSchema: "source-complete-incremental-basis+authored-sites/6",
          accepted:
            accepted === null
              ? null
              : {
                  acceptedRevisionId: accepted.acceptedRevisionId,
                  acceptedRecordId: accepted.acceptedRecordId,
                },
          head: accepted?.head ?? null,
          entryId: snapshot?.entry.entryId ?? null,
        });
        this.sqliteStore.writeLogicalCheckpoint(checkpoint);
        return {
          kind: "checkpoint" as const,
          checkpoint,
          work: this.finishWork(report),
        };
      } catch (error) {
        if (error instanceof DurableOperationError) mergeDurableWork(report, error.work);
        return {
          kind: "held" as const,
          diagnostics: [integrityDiagnosticOf(error)] as const,
          work: this.finishWork(report),
        };
      }
    });
  }
  private async projectMaterial(
    request: ProspectiveAcceptedOccurrenceRequestV2,
    report: MutableWork,
  ): Promise<ProjectionMaterial> {
    const cached = this.projections.get(request.requestId);
    if (cached !== undefined) return cached;
    let sourceTree: ProjectSourceTreeV1;
    let sourcePublications: readonly AcceptedHistoryObjectInputV1[];
    let assetState: AssetState;
    let assetPublications: readonly AcceptedHistoryObjectInputV1[];
    // The hashes of the authored files this projection writes, by path; equal content hashes once.
    const hashes = new Map<string, SourceHash>();
    const byContent = new Map<string, SourceHash>();
    const hashWritten = async (
      path: string,
      contentId: string,
      bytes: Uint8Array,
    ): Promise<void> => {
      let hash = byContent.get(contentId);
      if (hash === undefined) {
        const held = this.headSourceHashes.get(path);
        if (held?.contentId === contentId) hash = held;
        else {
          hash = Object.freeze({ contentId, hash: await sourceContentHash(bytes) });
          report.sourceBlobsHashed += 1;
        }
        byContent.set(contentId, hash);
      }
      hashes.set(path, hash);
    };
    if (request.kind === "opening") {
      sourceTree = await buildCanonicalProjectSource(request.source, this.sourceObserver(report));
      // Acknowledgements cover authored files only; a dependency path read hashes on demand.
      for (const file of request.source.files) {
        const leaf = lookupProjectSource(sourceTree, file.path, this.sourceObserver(report))!;
        await hashWritten(leaf.path, leaf.contentId, file.bytes);
      }
      const projectedSource = this.sourceInputs(sourceTree, null, report);
      sourcePublications = projectedSource.publications;
      this.sourceTrees.set(sourceTree.manifest.manifestId, {
        tree: sourceTree,
        addresses: projectedSource.addresses,
      });
      ({ state: assetState, publications: assetPublications } = this.openAssets(request, report));
      this.assetStates.set(assetState.manifest.manifestId, assetState);
    } else {
      const predecessorSource = await this.sourceState(
        request.sourceDelta.fromSourceManifestId,
        report,
      );
      const update = await applyCanonicalProjectSourceDelta(
        predecessorSource.tree,
        request.sourceDelta,
        this.sourceObserver(report),
      );
      sourceTree = update.tree;
      for (const file of update.changedSourceFiles) {
        if (file.kind === "dependency") continue;
        await hashWritten(file.path, file.contentId, file.bytes);
      }
      const projectedSource = this.sourceUpdateInputs(update, predecessorSource.addresses, report);
      sourcePublications = projectedSource.publications;
      this.sourceTrees.set(sourceTree.manifest.manifestId, {
        tree: sourceTree,
        addresses: projectedSource.addresses,
      });
      const predecessorAssets = await this.assetState(
        request.assetDelta.fromAssetManifestId,
        report,
      );
      ({ state: assetState, publications: assetPublications } = this.updateAssets(
        predecessorAssets,
        request.assetDelta,
        sourceTree,
        report,
      ));
      for (const file of update.changedSourceFiles) {
        if (assetState.rowsByPath.has(file.path))
          throw new TypeError("source and asset paths overlap");
      }
      this.assetStates.set(assetState.manifest.manifestId, assetState);
    }
    if (this.identity === null) throw new AcceptedProjectHistoryIntegrityError("history-gap");
    const head = Object.freeze({
      sessionId: this.identity.sessionId,
      walEpoch: this.identity.walEpoch,
      seq: request.kind === "opening" ? 0 : request.from.head.seq + 1,
      projectId: request.normalizedProjectRevisionId,
    });
    const base = {
      head,
      sourceManifestId: sourceTree.manifest.manifestId,
      projectAssetManifestId: assetState.manifest.manifestId,
      normalizedProjectRevisionId: request.normalizedProjectRevisionId,
    };
    const acceptedRevisionId = acceptedProjectRevisionIdV2(base);
    const occurrence =
      request.kind === "opening"
        ? Object.freeze({
            revision: 2 as const,
            kind: "opening" as const,
            requestId: request.requestId,
            from: null,
            ...base,
            headProjectId: request.normalizedProjectRevisionId,
            acceptedRevisionId,
          })
        : Object.freeze({
            revision: 2 as const,
            kind: "successor" as const,
            requestId: request.requestId,
            from: request.from,
            ...base,
            headProjectId: request.normalizedProjectRevisionId,
            acceptedRevisionId,
          });
    return Object.freeze({
      request,
      occurrence,
      sourceTree,
      sourcePublications,
      assetState,
      assetPublications,
      sourceHashes: hashes,
    });
  }

  private sourceInputs(
    tree: ProjectSourceTreeV1,
    _prior: SourceAddresses | null,
    _report: MutableWork,
  ): {
    readonly publications: readonly AcceptedHistoryObjectInputV1[];
    readonly addresses: SourceAddresses;
  } {
    const pubs: AcceptedHistoryObjectInputV1[] = [];
    const source = new Map<string, string>();
    for (const file of [...tree.source.files, ...(tree.source.dependencies ?? [])]) {
      const node = tree.nodes.find((n) => n.nodeKind === "leaf" && n.path === file.path);
      if (node === undefined || node.nodeKind !== "leaf")
        throw new TypeError("source leaf missing");
      const input = {
        kind: "source" as const,
        roots: [] as const,
        bytes: encodeProjectSourceBlob(file.bytes),
      };
      source.set(node.contentId, this.addressObject(input));
      pubs.push(input);
    }
    const byId = new Map(tree.nodes.map((node) => [node.id, node]));
    const nodes = new Map<string, string>();
    const add = (id: ProjectSourceTreeNodeV1["id"]): string => {
      const found = nodes.get(id);
      if (found !== undefined) return found;
      const node = byId.get(id);
      if (node === undefined) throw new TypeError("source node missing");
      const roots =
        node.nodeKind === "leaf"
          ? [source.get(node.contentId)!]
          : node.children.map((child) => add(child.childId));
      const input = {
        kind: "source-manifest" as const,
        roots,
        bytes:
          node.nodeKind === "leaf"
            ? encodeProjectSourceTreeLeaf(node)
            : node.isRoot
              ? encodeProjectSourceTreeRoot(node)
              : encodeProjectSourceTreeBranch(node),
      };
      const address = this.addressObject(input);
      nodes.set(id, address);
      pubs.push(input);
      return address;
    };
    const roots = tree.root === null ? [] : [add(tree.root)];
    pubs.push({
      kind: "source-manifest",
      roots,
      bytes: encodeProjectSourceManifest(tree.manifest),
    });
    return { publications: Object.freeze(pubs), addresses: { source, nodes } };
  }
  private sourceUpdateInputs(
    update: ProjectSourceUpdateV1,
    prior: SourceAddresses,
    _report: MutableWork,
  ): {
    readonly publications: readonly AcceptedHistoryObjectInputV1[];
    readonly addresses: SourceAddresses;
  } {
    const pubs: AcceptedHistoryObjectInputV1[] = [];
    // Content-addressed entries are immutable. Extending the shared lookup
    // indexes cannot change any predecessor tree and avoids copying its roster.
    const source = prior.source;
    for (const file of update.changedSourceFiles) {
      const input = {
        kind: "source" as const,
        roots: [] as const,
        bytes: encodeProjectSourceBlob(file.bytes),
      };
      source.set(file.contentId, this.addressObject(input));
      pubs.push(input);
    }
    const changed = new Map(update.changedNodes.map((node) => [node.id, node]));
    const nodes = prior.nodes;
    const add = (id: ProjectSourceTreeNodeV1["id"]): string => {
      const priorId = nodes.get(id);
      if (!changed.has(id) && priorId !== undefined) return priorId;
      const node = changed.get(id);
      if (node === undefined) throw new AcceptedProjectHistoryIntegrityError("missing-closure");
      const roots =
        node.nodeKind === "leaf"
          ? [source.get(node.contentId)!]
          : node.children.map((child) => add(child.childId));
      const input = {
        kind: "source-manifest" as const,
        roots,
        bytes:
          node.nodeKind === "leaf"
            ? encodeProjectSourceTreeLeaf(node)
            : node.isRoot
              ? encodeProjectSourceTreeRoot(node)
              : encodeProjectSourceTreeBranch(node),
      };
      const address = this.addressObject(input);
      nodes.set(id, address);
      pubs.push(input);
      return address;
    };
    const roots = update.tree.root === null ? [] : [add(update.tree.root)];
    pubs.push({
      kind: "source-manifest",
      roots,
      bytes: encodeProjectSourceManifest(update.manifest),
    });
    return { publications: Object.freeze(pubs), addresses: { source, nodes } };
  }
  private openAssets(
    request: Extract<ProspectiveAcceptedOccurrenceRequestV2, { kind: "opening" }>,
    report: MutableWork,
  ): {
    readonly state: AssetState;
    readonly publications: readonly AcceptedHistoryObjectInputV1[];
  } {
    const sourcePaths = new Set(request.source.files.map((file) => file.path));
    const added = addedProjectAssetsV1(request);
    const rows = request.assets.map((ref) => {
      if (sourcePaths.has(ref.path)) throw new TypeError("source and asset paths overlap");
      return addedAssetRow(added, ref.path, ref);
    });
    return this.assetInputs(rows, null, report);
  }
  private updateAssets(
    prior: AssetState,
    delta: Extract<ProspectiveAcceptedOccurrenceRequestV2, { kind: "successor" }>["assetDelta"],
    sourceTree: ProjectSourceTreeV1,
    report: MutableWork,
  ): {
    readonly state: AssetState;
    readonly publications: readonly AcceptedHistoryObjectInputV1[];
  } {
    if (delta.fromAssetManifestId !== prior.manifest.manifestId)
      throw new TypeError("asset delta predecessor mismatch");
    // An asset-free commit keeps its predecessor's state and publishes its manifest object again.
    if (delta.mutations.length === 0) {
      return {
        state: prior,
        publications: Object.freeze([
          {
            kind: "asset-manifest" as const,
            roots: prior.root === null ? [] : [prior.nodeAddresses.get(prior.root.id)!],
            bytes: encodeProjectAssetManifestV1(prior.manifest),
          },
        ]),
      };
    }
    const byPath = new Map<string, AssetRow | null>();
    const added = addedProjectAssetsV1(delta);
    let previous = "";
    for (const mutation of delta.mutations) {
      if (previous.length > 0 && canonicalBytewiseCompare(mutation.path, previous) <= 0)
        throw new TypeError("asset mutations must be sorted and unique");
      previous = mutation.path;
      const before = prior.rowsByPath.get(mutation.path);
      if (
        (before === undefined) !== (mutation.before === null) ||
        (before !== undefined &&
          (mutation.before!.contentId !== before.contentId ||
            mutation.before!.byteLength !== before.byteLength ||
            mutation.before!.mimeType !== before.mimeType))
      )
        throw new TypeError("asset mutation before image mismatch");
      if (mutation.after === null) {
        if (before === undefined) throw new TypeError("asset deletion is incomplete");
        byPath.set(mutation.path, null);
      } else {
        const after = addedAssetRow(added, mutation.path, mutation.after);
        if (
          (after.path.endsWith(".ts") ||
            after.path.endsWith(".tsx") ||
            after.path.endsWith(".css")) &&
          lookupProjectSource(sourceTree, after.path, this.sourceObserver(report)) !== null
        )
          throw new TypeError("source and asset paths overlap");
        if (before !== undefined && after.contentId === before.contentId)
          throw new TypeError("asset delta contains no-op");
        byPath.set(mutation.path, after);
      }
    }
    const updatedTree = updateProjectAssetTreeV1(
      prior.root,
      (id) => {
        report.assetManifestNodesRead += 1;
        const node = prior.nodesById.get(id);
        if (node === undefined) throw new AcceptedProjectHistoryIntegrityError("missing-closure");
        return node;
      },
      delta.mutations.map((mutation) => ({
        path: mutation.path,
        after:
          mutation.after === null
            ? null
            : (() => {
                const row = byPath.get(mutation.path)!;
                return {
                  path: row.path,
                  contentId: row.contentId,
                  byteLength: row.byteLength,
                  mimeType: row.mimeType,
                };
              })(),
      })),
    );
    const manifest = projectAssetManifestV1({
      revision: 1,
      assetCount:
        updatedTree.root === null
          ? 0
          : updatedTree.root.kind === "leaf"
            ? 1
            : updatedTree.root.assetCount,
      totalByteLength:
        updatedTree.root === null
          ? 0
          : updatedTree.root.kind === "leaf"
            ? updatedTree.root.byteLength
            : updatedTree.root.totalByteLength,
      root: updatedTree.root === null ? null : projectAssetRootIdV1(updatedTree.root),
    });
    const pubs: AcceptedHistoryObjectInputV1[] = [];
    const source = new Map<string, string>();
    for (const mutation of delta.mutations) {
      if (mutation.after === null) continue;
      const row = byPath.get(mutation.path)!;
      if (row === null) throw new TypeError("asset mutation row is absent");
      const input = {
        kind: "asset" as const,
        roots: [] as const,
        bytes: row.bytes,
      };
      source.set(row.contentId, this.addressObject(input));
      pubs.push(input);
    }
    const nodes = new Map<string, string>();
    const changedById = new Map(updatedTree.changedNodes.map((node) => [node.id, node]));
    const add = (id: ProjectAssetTreeLeafV1["id"] | ProjectAssetTreeBranchV1["id"]): string => {
      const retained = nodes.get(id) ?? prior.nodeAddresses.get(id);
      if (!changedById.has(id) && retained !== undefined) return retained;
      const node = changedById.get(id);
      if (node === undefined) throw new AcceptedProjectHistoryIntegrityError("missing-closure");
      const roots =
        node.kind === "leaf"
          ? [addressOf(source, prior.sourceAddresses, node.contentId)]
          : node.children.map((child) => add(child.nodeId));
      const input = {
        kind: "asset-manifest" as const,
        roots,
        bytes:
          node.kind === "leaf"
            ? encodeProjectAssetTreeLeafV1(node)
            : encodeProjectAssetTreeBranchV1(node),
      };
      const address = this.addressObject(input);
      nodes.set(id, address);
      pubs.push(input);
      return address;
    };
    const roots = updatedTree.root === null ? [] : [add(updatedTree.root.id)];
    pubs.push({
      kind: "asset-manifest",
      roots,
      bytes: encodeProjectAssetManifestV1(manifest),
    });
    // The new state is complete: the new tree's nodes and addresses, the changed ones from this
    // update and the rest from its predecessor, so nothing reads through a chain of states.
    const rowsByPath = new Map(prior.rowsByPath);
    for (const [path, row] of byPath) {
      if (row === null) rowsByPath.delete(path);
      else rowsByPath.set(path, row);
    }
    const nodesById = new Map<string, ProjectAssetTreeLeafV1 | ProjectAssetTreeBranchV1>();
    const nodeAddresses = new Map<string, string>();
    const sourceAddresses = new Map<string, string>();
    const pending = updatedTree.root === null ? [] : [updatedTree.root];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      nodesById.set(node.id, node);
      nodeAddresses.set(node.id, addressOf(nodes, prior.nodeAddresses, node.id));
      if (node.kind === "leaf") {
        sourceAddresses.set(
          node.contentId,
          addressOf(source, prior.sourceAddresses, node.contentId),
        );
        continue;
      }
      for (const child of node.children) {
        const found = changedById.get(child.nodeId) ?? prior.nodesById.get(child.nodeId);
        if (found === undefined) throw new AcceptedProjectHistoryIntegrityError("missing-closure");
        pending.push(found);
      }
    }
    return {
      state: Object.freeze({
        rows: Object.freeze(
          [...rowsByPath.values()].sort((left, right) =>
            canonicalBytewiseCompare(left.path, right.path),
          ),
        ),
        rowsByPath,
        manifest,
        root: updatedTree.root,
        nodesById,
        sourceAddresses,
        nodeAddresses,
      }),
      publications: Object.freeze(pubs),
    };
  }
  private assetInputs(
    rows: readonly AssetRow[],
    _prior: AssetState | null,
    _report: MutableWork,
  ): {
    readonly state: AssetState;
    readonly publications: readonly AcceptedHistoryObjectInputV1[];
  } {
    const tree = buildProjectAssetTreeV1(rows);
    const manifest = projectAssetManifestV1({
      revision: 1,
      assetCount: rows.length,
      totalByteLength: rows.reduce((sum, row) => sum + row.byteLength, 0),
      root: tree.root === null ? null : projectAssetRootIdV1(tree.root),
    });
    const pubs: AcceptedHistoryObjectInputV1[] = [];
    const source = new Map<string, string>();
    for (const row of rows) {
      const input = {
        kind: "asset" as const,
        roots: [] as const,
        bytes: row.bytes,
      };
      source.set(row.contentId, this.addressObject(input));
      pubs.push(input);
    }
    const nodes = new Map<string, string>();
    const byId = new Map(tree.nodes.map((node) => [node.id, node]));
    const add = (id: ProjectAssetTreeLeafV1["id"] | ProjectAssetTreeBranchV1["id"]): string => {
      const retained = nodes.get(id);
      if (retained !== undefined) return retained;
      const node = byId.get(id);
      if (node === undefined) throw new TypeError("asset node missing");
      const roots =
        node.kind === "leaf"
          ? [source.get(node.contentId)!]
          : node.children.map((child) => add(child.nodeId));
      const input = {
        kind: "asset-manifest" as const,
        roots,
        bytes:
          node.kind === "leaf"
            ? encodeProjectAssetTreeLeafV1(node)
            : encodeProjectAssetTreeBranchV1(node),
      };
      const address = this.addressObject(input);
      nodes.set(id, address);
      pubs.push(input);
      return address;
    };
    const roots = tree.root === null ? [] : [add(tree.root.id)];
    pubs.push({
      kind: "asset-manifest",
      roots,
      bytes: encodeProjectAssetManifestV1(manifest),
    });
    const state: AssetState = Object.freeze({
      rows: Object.freeze(
        [...rows].sort((left, right) => canonicalBytewiseCompare(left.path, right.path)),
      ),
      rowsByPath: new Map(rows.map((row) => [row.path, row])),
      manifest,
      root: tree.root,
      nodesById: new Map(tree.nodes.map((node) => [node.id, node])),
      sourceAddresses: source,
      nodeAddresses: nodes,
    });
    return { state, publications: Object.freeze(pubs) };
  }

  /**
   * Reads `value`'s tree from its root and stops at every node the head holds (none for the
   * evidence verifier): a node id binds its subtree and the head's maps hold exactly the
   * predecessor's closure, so a held node is the predecessor's whole subtree. Every other node is
   * resolved from the publication, must carry the id its parent names, and is canonical; a
   * branch is checked against its children and a leaf against its source or asset row, and each
   * changed path's coverage is checked. A leaf's material is the head's or the publication's,
   * copied and decoded under its id. The evidence verifier's walk must reach every node of
   * `value`.
   */
  private async validateNormalized(
    value: NormalizedProjectPublicationV2,
    prepared: PreparedRevisionV3,
    projection: RetainedProjectionMaterial & {
      readonly request: ProspectiveAcceptedOccurrenceRequestV2;
    },
    report: MutableWork,
    evidence = false,
  ): Promise<WalkedNormalized> {
    const revision = decodeNormalizedProjectRevisionV2(
      encodeNormalizedProjectRevisionV2(value.revision),
    );
    const manifest = decodeDerivedProjectManifestV2(encodeDerivedProjectManifestV2(value.manifest));
    validateDerivedProjectManifestV2(manifest, revision);
    if (
      prepared.normalizedProject.normalizedProjectRevisionId !==
        revision.normalizedProjectRevisionId ||
      prepared.derivedManifest.manifestId !== manifest.manifestId
    )
      throw new TypeError("prepared normalized roots diverge");
    if (
      !evidence &&
      this.current !== null &&
      this.normalizedHead?.revisionId !== this.current.normalizedProjectRevisionId
    )
      throw new TypeError("accepted normalized root is unavailable");
    const held = evidence ? NO_NORMALIZED_NODES : this.normalizedNodes;
    const heldMaterial = evidence ? NO_NORMALIZED_MATERIAL : this.normalizedMaterial;
    const tree = registeredNormalizedPublicationTreeV1(value);
    if (tree === undefined) throw new TypeError("normalized publication tree is unregistered");
    // Evidence holds nothing, so it links nothing.
    const links = evidence ? undefined : this.normalizedLinks;
    const nodes = new Map<string, NormalizedTreeNode>();
    const material = new Map<string, NormalizedProjectMaterialV2>();
    const shared = new Set<string>();
    const leaves: NormalizedProjectTreeLeafV2[] = [];
    const visit = (id: NormalizedTreeNode["id"]): NormalizedTreeNode => {
      const known = held.get(id);
      if (known !== undefined) {
        shared.add(id);
        return known;
      }
      const node = canonicalNormalizedTreeNode(tree.resolve(id));
      if (node.id !== id) throw new TypeError("normalized node is not the one its parent names");
      report.normalizedTreeNodesRead += 1;
      nodes.set(id, node);
      if (node.kind === "leaf") {
        leaves.push(node);
        return node;
      }
      const left = visit(node.children[0]!.nodeId);
      const right = visit(node.children[1]!.nodeId);
      workCount("history.commit.normalized-branch-checks");
      validateNormalizedProjectTreeBranchV2(node, left, right);
      links?.set(node, [left, right]);
      return node;
    };
    let root: NormalizedTreeNode | null = null;
    if (revision.root !== null) {
      if (tree.root === null) throw new TypeError("normalized root is absent");
      root = visit(tree.root.id);
    }
    validateNormalizedProjectRevisionV2(revision, root);
    // Dependency files are accepted source with no normalized leaf.
    if (
      revision.leafCount !==
      projection.sourceTree.source.files.length + projection.assetState.manifest.assetCount
    )
      throw new TypeError("normalized population does not match complete source and assets");
    const verifyLeaf = (node: NormalizedProjectTreeLeafV2): void => {
      const leaf = node.value;
      workCount("history.commit.normalized-leaf-checks");
      if (leaf.kind === "asset") {
        const asset = projection.assetState.rowsByPath.get(leaf.path);
        if (
          asset === undefined ||
          leaf.contentId !== asset.contentId ||
          leaf.byteLength !== asset.byteLength ||
          leaf.mimeType !== asset.mimeType
        )
          throw new TypeError("normalized asset does not match source asset");
        return;
      }
      const source = lookupProjectSource(
        projection.sourceTree,
        leaf.path,
        this.sourceObserver(report),
      );
      if (source === null || source.kind !== leaf.kind)
        throw new TypeError("normalized source kind or path is absent");
      const id = leaf.kind === "module" ? leaf.nfId : leaf.normalizedId;
      const known = material.get(id) ?? heldMaterial.get(id);
      if (known !== undefined) {
        if (known.kind !== leaf.kind) throw new TypeError("normalized payload is absent");
        links?.set(node, known);
        return;
      }
      const supplied = tree.material(leaf.kind, id);
      if (supplied === undefined) throw new TypeError("normalized payload is absent");
      const owned = immutableNormalizedMaterial({ kind: leaf.kind, id, bytes: supplied.bytes });
      this.verifyNormalizedMaterial(owned);
      material.set(id, owned);
      links?.set(node, owned);
    };
    const request = projection.request;
    const changedPaths =
      request.kind === "successor"
        ? new Set([
            ...request.sourceDelta.mutations.map((row) => row.path),
            ...request.assetDelta.mutations.map((row) => row.path),
          ])
        : null;
    // A held leaf at a path no delta touches is the predecessor's, whose source or asset row the
    // successor keeps. Every other leaf is checked; the changed-path loop checks those it reaches.
    for (const leaf of leaves) if (changedPaths?.has(leaf.value.path) !== true) verifyLeaf(leaf);
    for (const path of changedPaths ?? []) {
      let found: NormalizedProjectTreeLeafV2 | undefined;
      const leaf = await lookupNormalizedProjectLeafV2(
        root,
        (id) => {
          report.normalizedTreeNodesRead += 1;
          const node = nodes.get(id) ?? held.get(id);
          if (node?.kind === "leaf") found = node;
          return node;
        },
        path,
      );
      const exists =
        projection.assetState.rowsByPath.has(path) ||
        ((path.endsWith(".ts") || path.endsWith(".tsx") || path.endsWith(".css")) &&
          (lookupProjectSource(projection.sourceTree, path, this.sourceObserver(report))?.kind ??
            "dependency") !== "dependency");
      if ((leaf !== undefined) !== exists)
        throw new TypeError("normalized changed-path coverage is incomplete");
      if (leaf !== undefined) verifyLeaf((found ?? root) as NormalizedProjectTreeLeafV2);
    }
    // A loaded closure's material is its leaves', so a walk that reaches every node reaches it.
    if (evidence && nodes.size !== value.nodes.length)
      throw new TypeError("normalized publication contains unreachable nodes");
    return { revision, manifest, root, nodes, material, shared };
  }
  private verifyNormalizedMaterial(value: NormalizedProjectMaterialV2): void {
    try {
      if (value.kind === "module") decodeRetainedNfModule(value.bytes, value.id);
      else if (value.kind === "stylesheet") decodeRetainedStylesheet(value.bytes, value.id);
      else throw new TypeError("invalid normalized material kind");
    } catch {
      throw new TypeError("malformed normalized material");
    }
  }
  private canonicalStyle(
    value: AcceptedStyleStatePublication,
    prepared: PreparedRevisionV3,
    occurrence: ProspectiveAcceptedOccurrenceProjectionV2,
  ): AcceptedStyleStatePublication {
    if (!isCanonicalId("ass1_b3:", value.acceptedStyleStateId))
      throw new TypeError("invalid accepted style state id");
    const authority = projectStylePublicationAuthorityV1(value);
    const decoded = new Map<
      ReturnType<typeof decodeAcceptedHistoryStyleObject>["kind"],
      ReturnType<typeof decodeAcceptedHistoryStyleObject>
    >();
    const objects = (
      authority === undefined
        ? value.objects.map((object) => {
            let styleObject: ReturnType<typeof decodeAcceptedHistoryStyleObject>;
            try {
              styleObject = decodeAcceptedHistoryStyleObject(object.bytes);
            } catch {
              throw new TypeError("style object is not canonical");
            }
            if (styleObject.id !== object.id)
              throw new TypeError("style object id does not bind bytes");
            if (decoded.has(styleObject.kind)) throw new TypeError("duplicate style object kind");
            decoded.set(styleObject.kind, styleObject);
            return Object.freeze({
              id: object.id,
              bytes: Uint8Array.from(object.bytes),
            });
          })
        : [...value.objects]
    ).sort((a, b) => canonicalBytewiseCompare(a.id, b.id));
    if (objects.length !== 8 || new Set(objects.map((object) => object.id)).size !== objects.length)
      throw new TypeError("duplicate style object");
    const requireStyle = <T>(
      kind: ReturnType<typeof decodeAcceptedHistoryStyleObject>["kind"],
    ): T => {
      const object = decoded.get(kind);
      if (object === undefined) throw new TypeError("style closure is incomplete");
      return object.value as T;
    };
    const material = authority ?? {
      acceptedStyleState: requireStyle<AcceptedStyleStateV1>("accepted-state"),
      epoch: requireStyle<StyleAccumulatorEpochV1>("epoch"),
      accumulator: requireStyle<StyleCandidateAccumulatorV1>("accumulator"),
      projection: requireStyle<StyledProjectProjectionV3>("styled-project"),
      evidence: requireStyle<FinalStyleEvidenceV2>("evidence"),
      compileInput: requireStyle<FinalStyleCompileInputV2>("compile-input"),
      artifact: requireStyle<FinalStyleArtifactV1>("artifact"),
      safetyCertificate: requireStyle<FinalStyleSafetyCertificateV1>("safety-certificate"),
    };
    const {
      acceptedStyleState: state,
      epoch,
      accumulator,
      projection: styled,
      evidence,
      compileInput,
      artifact,
      safetyCertificate: safety,
    } = material;
    if (authority !== undefined) {
      const expectedIds = new Set<string>([
        state.acceptedStyleStateId,
        epoch.epochId,
        accumulator.accumulatorId,
        styled.styledProjectId,
        evidence.evidenceId,
        compileInput.compileInputId,
        artifact.artifactId,
        safety.certificateId,
      ]);
      if (expectedIds.size !== 8 || objects.some((object) => !expectedIds.has(object.id))) {
        throw new TypeError("style closure is incomplete");
      }
    }
    if (
      state.acceptedStyleStateId !== value.acceptedStyleStateId ||
      state.normalizedProjectRevisionId !== occurrence.normalizedProjectRevisionId ||
      prepared.style === undefined ||
      prepared.style.acceptedStyleStateId !== state.acceptedStyleStateId ||
      prepared.style.epochId !== state.epochId ||
      prepared.style.prospectiveAccumulatorId !== state.accumulatorId ||
      prepared.style.styledProjectId !== state.styledProjectId ||
      prepared.style.evidenceId !== state.evidenceId ||
      prepared.style.compileInputId !== state.compileInputId ||
      prepared.style.artifactId !== state.artifactId ||
      prepared.style.emittedAssetManifestId !== state.emittedAssetManifestId ||
      prepared.style.safetyCertificateId !== state.safetyCertificateId ||
      epoch.epochId !== state.epochId ||
      accumulator.accumulatorId !== state.accumulatorId ||
      accumulator.epochId !== state.epochId ||
      styled.styledProjectId !== state.styledProjectId ||
      styled.epochId !== state.epochId ||
      styled.accumulatorId !== state.accumulatorId ||
      styled.selectedCssGraphId !== epoch.selectedCssGraphId ||
      styled.candidateDiscovery !== epoch.candidateDiscovery ||
      compileInput.catalogAuthorityId !== epoch.catalogAuthorityId ||
      compileInput.nativeBindingAuthorityId !== epoch.nativeBindingAuthorityId ||
      compileInput.resolverPolicyId !== epoch.resolverPolicyId ||
      compileInput.optimizerPolicyId !== epoch.optimizerPolicyId ||
      compileInput.safetyPolicyId !== epoch.safetyPolicyId ||
      evidence.evidenceId !== state.evidenceId ||
      compileInput.compileInputId !== state.compileInputId ||
      compileInput.styledProjectId !== state.styledProjectId ||
      compileInput.accumulatorId !== state.accumulatorId ||
      artifact.artifactId !== state.artifactId ||
      artifact.emittedAssetManifestId !== state.emittedAssetManifestId ||
      safety.certificateId !== state.safetyCertificateId ||
      safety.compileInputId !== compileInput.compileInputId ||
      safety.artifactId !== artifact.artifactId ||
      safety.safetyPolicyId !== compileInput.safetyPolicyId
    ) {
      throw new TypeError("style state cross-reference mismatch");
    }
    if (authority === undefined) {
      validateAcceptedStyleCheckpointV1(
        {
          revision: 1,
          checkpointId: "asc1_b3:" as `asc1_b3:${string}`,
          acceptedRevisionId: occurrence.acceptedRevisionId,
          acceptedStyleState: state,
          accumulator,
          compileInput,
          artifact,
          safetyCertificate: safety,
        },
        false,
      );
    }
    return Object.freeze({
      acceptedStyleStateId: value.acceptedStyleStateId,
      objects: Object.freeze(objects),
    });
  }
  /** The artifact sidecars, each bound to its required id; `correspondence` to its endpoints. */
  private canonicalSidecars(
    values: readonly AcceptedHistorySidecarV2[],
    correspondence: ProjectCorrespondenceIndexV1 | undefined,
    prepared: PreparedRevisionV3,
    occurrence: ProspectiveAcceptedOccurrenceProjectionV2,
    delivery: ProjectDeliveryIntentV4 | undefined,
  ): readonly AcceptedHistorySidecarV2[] {
    const requiredArtifacts = this.requiredArtifactIds(prepared, delivery);
    // Ids this process's issuer bound to exactly the array it passed: history keeps that array by
    // reference unless it already keeps a bound array under the id (`retainedBytes`). Every other
    // array is copied, unless it equals the array kept under its id, and hashed below when it
    // differs from that array. The last commit's sidecar with the same id and array is taken as it
    // is: that commit checked its id and bytes.
    const issued = new Set<string>();
    const committed = this.committedPublication?.artifacts;
    const sidecars = values
      .map((value): AcceptedHistorySidecarV2 => {
        const bytes = value.bytes;
        const held = committed?.get(value.id);
        if (held !== undefined && held.sidecar.bytes === bytes && value.kind === "artifact") {
          issued.add(value.id);
          return held.sidecar;
        }
        if (
          value.kind !== "artifact" ||
          typeof value.id !== "string" ||
          value.id.length === 0 ||
          !(bytes instanceof Uint8Array)
        ) {
          throw new TypeError("invalid accepted-history sidecar");
        }
        const scheme = requiredArtifacts.get(value.id);
        const boundToId = scheme !== undefined && artifactIdIssuedFor(value.id, scheme, bytes);
        if (boundToId) issued.add(value.id);
        return Object.freeze({
          kind: value.kind,
          id: value.id,
          bytes: this.verifiedArtifactSidecars.retainedBytes(value.id, bytes, boundToId),
        });
      })
      // Code-unit order, which is byte order for the ASCII ids checked below.
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    for (let index = 0; index < sidecars.length; index += 1) {
      const id = sidecars[index]!.id;
      if (!ASCII_TEXT.test(id)) throw new TypeError("accepted-history sidecar id is not ASCII");
      if (index > 0 && sidecars[index - 1]!.id === id)
        throw new TypeError("duplicate accepted-history sidecar");
    }
    if ((correspondence === undefined) !== (occurrence.kind === "opening"))
      throw new TypeError("accepted correspondence closure is incomplete");
    if (occurrence.kind === "successor") {
      const value = correspondence!;
      if (
        value.kind !== "direct" ||
        prepared.correspondence.kind !== "successor" ||
        value.correspondenceId !== prepared.correspondence.correspondenceId ||
        !isDeepStrictEqual(value.fromHead, occurrence.from.head) ||
        !isDeepStrictEqual(value.toHead, occurrence.head)
      )
        throw new TypeError("accepted correspondence does not bind its exact endpoints");
    }
    if (sidecars.length !== requiredArtifacts.size)
      throw new TypeError("accepted artifact closure is incomplete");
    const prefixOf = (id: string) => id.slice(0, id.lastIndexOf(":") + 1);
    if (
      sidecars.some(
        (artifact) =>
          !requiredArtifacts.has(artifact.id) ||
          (committed?.get(artifact.id)?.sidecar !== artifact &&
            !isCanonicalId(prefixOf(artifact.id), artifact.id)),
      ) ||
      !this.verifiedArtifactSidecars.verify(sidecars, (artifact) => {
        if (issued.has(artifact.id)) return true;
        workCount("history.artifact-id-hashed");
        return (
          artifactIdOfBytes(artifact.id, requiredArtifacts.get(artifact.id)!, artifact.bytes) ===
          artifact.id
        );
      })
    )
      throw new TypeError("accepted artifact bytes do not bind their required id");
    if (delivery?.interpreted !== undefined)
      requireInterpretedUnitClosure(delivery.interpreted, sidecars);
    return Object.freeze(sidecars);
  }
  /**
   * Every artifact id the record's closure holds, with the scheme its id names its bytes under.
   * The interpreted records and units the delivery lists are listed explicitly, never
   * derived from record bytes, so the writer and the loader compute the same set before reading.
   */
  private requiredArtifactIds(
    prepared: PreparedRevisionV3,
    delivery: ProjectDeliveryIntentV4 | undefined,
  ): Map<string, ArtifactIdScheme> {
    if (delivery !== undefined && !isDeepStrictEqual(delivery.ecosystem, prepared.ecosystem))
      throw new TypeError("delivery ecosystem differs from accepted ecosystem");
    return requiredArtifactIdsOf(prepared.ecosystem, delivery);
  }
  private publicationInputs(input: {
    readonly request: ProspectiveAcceptedOccurrenceRequestV2;
    readonly prepared: PreparedRevisionV3;
    readonly assessment: Exclude<AdmissionAssessmentV2, { outcome: "refuse" }>;
    readonly admission: AcceptedAdmissionProofV3;
    readonly material: ProjectionMaterial;
    readonly normalized: WalkedNormalized;
    readonly style?: AcceptedStyleStatePublication;
    readonly delivery?: ProjectDeliveryIntentV4;
    readonly sidecars: readonly AcceptedHistorySidecarV2[];
    readonly accepted: AcceptedProjectRevisionV3;
    readonly transition: SourceCompleteAcceptedTransitionV3;
    readonly authoredSites: CanonicalAcceptedAuthoredSitesV1;
  }): {
    readonly rows: readonly AcceptedHistoryObjectInputV1[];
    readonly durableReferences: ReadonlyMap<string, string>;
    readonly durableObjects: readonly DurableCanonicalObjectV1[];
    readonly normalized: StagedNormalized;
    /** What the next commit takes as stored once this one is installed. */
    readonly committed: CommittedPublicationV1;
    /** The objects the WAL entry names. */
    readonly named: Pick<
      FinalAcceptedHistoryWalEntryV3,
      "recordObjectId" | "transitionObjectId" | "assessmentObjectId" | "deliveryIntentObjectId"
    >;
  } {
    const rows: AcceptedHistoryObjectInputV1[] = [
      ...input.material.sourcePublications,
      ...input.material.assetPublications,
    ];
    const durableReferences = new Map<string, string>();
    const durableObjects = new Map<string, DurableCanonicalObjectV1>();
    const assertPieces = reuseAssertEnabled();
    const rememberDurable = (
      durable: { readonly family: DurableObjectFamily; readonly id: string },
      bytes: Uint8Array,
    ): string => {
      const key = `${durable.family}\0${durable.id}`;
      const previous = durableObjects.get(key);
      if (previous !== undefined && !sameBytes(previous.bytes, bytes))
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      if (previous === undefined) durableObjects.set(key, { ...durable, bytes });
      return key;
    };
    const add = (
      kind: AcceptedHistoryObjectInputV1["kind"],
      bytes: Uint8Array,
      roots: readonly string[] = [],
      durable?: { readonly family: DurableObjectFamily; readonly id: string },
    ) => {
      const requiresDurable =
        kind === "artifact" ||
        kind === "style-object" ||
        kind === "correspondence" ||
        kind === "correspondence-part" ||
        kind === "authored-site-roster" ||
        kind === "authored-site-roster-part" ||
        kind === "part-tree-node" ||
        kind === "authored-site-lineage-witness";
      if (requiresDurable !== (durable !== undefined))
        throw new AcceptedProjectHistoryIntegrityError("missing-closure");
      // An artifact object's id is derived from its piece id, which every caller bound to `bytes`.
      if (assertPieces && kind === "artifact" && hashCanonicalId("b3:", bytes) !== durable!.id)
        throw new Error("artifact piece id names other bytes (KARST_REUSE_ASSERT)");
      const row = { kind, bytes, roots };
      if (durable !== undefined) this.objectDurableReferences.set(row, durable);
      rows.push(row);
      const address = this.addressObject(row);
      if (durable !== undefined) durableReferences.set(address, rememberDurable(durable, bytes));
      return address;
    };
    /**
     * The object of `carrier`, an immutable value this history added before or one it adds now
     * with the roots `roots()` gives. A held object's roots are held, as the commit that stored it
     * proved, so `roots` runs only for an object storage does not hold: a part tree is walked down
     * to the subtrees the head already holds. `durableKey`, the `family\0id` the carrier names,
     * finds an object storage holds when this process never added the carrier: one a loaded
     * closure read, or one `findHeld` reads from the head's tree when neither finds it.
     */
    const addRetained = (
      carrier: object,
      kind: AcceptedHistoryObjectInputV1["kind"],
      produce: () => DurableCanonicalObjectV1,
      roots: () => readonly string[] = () => [],
      durableKey?: string,
      findHeld?: () => void,
    ): string => {
      const retained = this.retainedPublicationRows.get(carrier);
      let known = durableKey === undefined ? undefined : this.durableAddresses.get(durableKey);
      if (retained === undefined && known === undefined && findHeld !== undefined) {
        findHeld();
        known = this.durableAddresses.get(durableKey!);
      }
      if (
        retained === undefined &&
        known !== undefined &&
        this.heldHistoryObject(known) &&
        (this.stagedDurableObjects.has(durableKey!) || this.committedDurableObject(durableKey!))
      ) {
        if (reuseAssertEnabled()) {
          const durable = produce();
          if (`${durable.family}\0${durable.id}` !== durableKey)
            throw new Error("retained carrier names another durable object (KARST_REUSE_ASSERT)");
        }
        workCount("history.commit.retained-publication-objects", 1);
        return known;
      }
      if (retained !== undefined) {
        const key = `${retained.durable.family}\0${retained.durable.id}`;
        // This commit already added the row and its durable object (the next and previous rosters
        // share a subtree): installing them writes or compares it, so storage need not prove it.
        if (durableReferences.get(retained.address) === key) {
          workCount("history.commit.retained-publication-objects", 1);
          workCount("history.commit.retained-publication-objects.in-commit", 1);
          return retained.address;
        }
        if (
          this.heldHistoryObject(retained.address) &&
          (this.stagedDurableObjects.has(key) || this.committedDurableObject(key))
        ) {
          workCount("history.commit.retained-publication-objects", 1);
          return retained.address;
        }
        // A rolled-back attempt may have issued the carrier, and its roots, before its
        // transaction landed.
        roots();
        rows.push(retained.row);
        durableReferences.set(
          retained.address,
          rememberDurable(retained.durable, retained.durable.bytes),
        );
        return retained.address;
      }
      const durable = produce();
      const address = add(kind, durable.bytes, roots(), durable);
      this.retainedPublicationRows.set(carrier, { row: rows[rows.length - 1]!, address, durable });
      if (durableKey !== undefined) this.rememberDurableAddress(durableKey, address);
      return address;
    };
    /**
     * The head's objects below `address`: from `treeBelow`, else read once, registering each
     * object read under its durable id.
     */
    const heldBelow = (address: string | undefined): readonly (string | undefined)[] => {
      if (address === undefined) return [];
      let below = this.treeBelow.get(address);
      if (below === undefined) {
        const read = (id: string): AcceptedHistoryObjectV1 => {
          const object = this.readHistoryObject(id);
          if (object === null) throw new AcceptedProjectHistoryIntegrityError("missing-closure");
          return object;
        };
        const object = read(address);
        const byId = new Map(
          object.roots.map(
            (root) => [this.rememberLoadedDurableAddress(read(root)), root] as const,
          ),
        );
        below =
          object.kind === "part-tree-node"
            ? decodePartTreeNodeV1(payloadOf(object)).children.map((ref) =>
                byId.get(typeof ref === "string" ? ref : ref!.partId),
              )
            : object.roots;
        this.rememberTreeBelow(address, below);
      }
      return below;
    };
    /** The root of the head's tree held by the roster or correspondence `key` names. */
    const headTree = (key: string | undefined) =>
      key === undefined ? undefined : () => heldBelow(this.durableAddresses.get(key))[0];
    /**
     * A part tree's root object, each part of `family` added as a `kind` object; `[]` for an empty
     * tree. `held` gives the head's object at the same position: on a miss it and its children are
     * read, so an unchanged subtree is found as that object or, where a key left, as its child.
     */
    const addPartTree = <P extends { readonly partId: string }>(
      tree: PartTreeV1<P>,
      kind: "authored-site-roster-part" | "correspondence-part",
      family: DurableObjectFamily,
      produce: (part: P) => DurableCanonicalObjectV1,
      held: (() => string | undefined) | undefined,
    ): readonly string[] => {
      const walk = (item: P | PartTreeNodeV1<P>, held?: () => string | undefined): string => {
        const findHeld = held && (() => void heldBelow(held()));
        if (!isPartTreeNodeV1(item)) {
          workCount("history.commit.authored-site-parts", 1);
          const key = `${family}\0${item.partId}`;
          return addRetained(item, kind, () => produce(item), undefined, key, findHeld);
        }
        workCount("history.commit.part-tree-nodes", 1);
        let children: readonly string[] | undefined;
        const address = addRetained(
          item,
          "part-tree-node",
          () => encodeDurableProgramObject({ family: "part-tree-node", value: item }),
          () =>
            (children = item.children.map((child, index) =>
              walk(child, held && (() => heldBelow(held())[index])),
            )),
          `part-tree-node\0${item.id}`,
          findHeld,
        );
        if (children !== undefined) this.rememberTreeBelow(address, children);
        return address;
      };
      return tree === null ? [] : [walk(tree, held)];
    };
    const head = this.current?.authoredSites;
    const addRoster = (roster: AuthoredSiteRoster): string => {
      let root: readonly string[] | undefined;
      const address = addRetained(
        roster,
        "authored-site-roster",
        () => encodeDurableProgramObject({ family: "authored-site-roster", value: roster }),
        () =>
          (root = addPartTree(
            authoredSiteRosterTreeV1(roster),
            "authored-site-roster-part",
            "authored-site-roster-part",
            (part) =>
              encodeDurableProgramObject({ family: "authored-site-roster-part", value: part }),
            headTree(head && `authored-site-roster\0${head.rosterId}`),
          )),
        `authored-site-roster\0${roster.rosterId}`,
      );
      if (root !== undefined) this.rememberTreeBelow(address, root);
      return address;
    };
    // Staged here, they enter the head's maps only when the COMMIT lands.
    const stagedMaterial = new Map<
      string,
      { item: NormalizedProjectMaterialV2; address: string }
    >();
    const stagedNodes = new Map<string, { node: NormalizedTreeNode; address: string }>();
    const addNormalizedMaterial = (id: string): string => {
      const item = input.normalized.material.get(id) ?? this.normalizedMaterial.get(id);
      if (item === undefined) throw new TypeError("normalized material is absent");
      const staged = stagedMaterial.get(id);
      if (staged !== undefined) return staged.address;
      const prior = this.normalizedMaterialAddresses.get(id);
      if (prior !== undefined && this.heldHistoryObject(prior)) return prior;
      // Material is an `artifact` piece under the `b3:` content id of its bytes, so bytes equal
      // to a delivery artifact (the server artifact's `nfProto` of a carrier module) are one object.
      const bytes = item.bytes;
      const address = add("artifact", bytes, [], {
        family: "artifact-piece",
        id: hashCanonicalId("b3:", bytes),
      });
      stagedMaterial.set(id, { item, address });
      return address;
    };
    const addNormalized = (
      nodeId: NormalizedProjectTreeLeafV2["id"] | NormalizedProjectTreeBranchV2["id"],
    ): string => {
      const local = stagedNodes.get(nodeId);
      if (local !== undefined) return local.address;
      const prior = this.normalizedNodeAddresses.get(nodeId);
      if (prior !== undefined && this.heldHistoryObject(prior)) return prior;
      const node = input.normalized.nodes.get(nodeId) ?? this.normalizedNodes.get(nodeId);
      if (node === undefined) throw new TypeError("normalized node is absent");
      const address = add(
        "normalized-root",
        node.kind === "leaf"
          ? encodeNormalizedProjectTreeLeafV2(node)
          : encodeNormalizedProjectTreeBranchV2(node),
        node.kind === "leaf"
          ? node.value.kind === "asset"
            ? []
            : [
                addNormalizedMaterial(
                  node.value.kind === "module" ? node.value.nfId : node.value.normalizedId,
                ),
              ]
          : node.children.map((child) => addNormalized(child.nodeId)),
      );
      stagedNodes.set(node.id, { node, address });
      return address;
    };
    const normalizedRoot =
      input.normalized.root === null ? undefined : addNormalized(input.normalized.root.id);
    const normalizedRevision = add(
      "normalized-root",
      encodeNormalizedProjectRevisionV2(input.normalized.revision),
      normalizedRoot === undefined ? [] : [normalizedRoot],
    );
    const derived = add(
      "derived-manifest",
      encodeDerivedProjectManifestV2(input.normalized.manifest),
      [normalizedRevision],
    );
    // The request and the prepared revision that embeds it name each asset by content id; its
    // bytes are this record's `asset` object.
    const request = add("sidecar", encodeProspectiveAcceptedOccurrenceRequestV2(input.request));
    const prepared = add("prepared-revision", encodePreparedRevisionV3(input.prepared), [
      request,
      normalizedRevision,
      derived,
    ]);
    const assessment = add("assessment", encodeAdmissionAssessmentV2(input.assessment), [prepared]);
    const admission = add("admission-proof", encodeAcceptedAdmissionProofV3(input.admission), [
      assessment,
    ]);
    const style =
      input.style?.objects.map((object) =>
        add("style-object", object.bytes, [], { family: "style-object", id: object.id }),
      ) ?? [];
    // The intent object roots its id-list chunks; an unchanged chunk is the same object.
    const committed = this.committedPublication;
    const assertReuse = committed !== undefined && reuseAssertEnabled();
    let heldCount = 0;
    /** An object the last commit named: stored for good, so this commit stages nothing for it. */
    const held = (
      address: string,
      kind: AcceptedHistoryObjectInputV1["kind"],
      bytes: () => Uint8Array,
      roots: readonly string[] = [],
    ) => {
      if (
        assertReuse &&
        (createAcceptedHistoryObject({ kind, bytes: bytes(), roots }).objectId !== address ||
          this.readHistoryObject(address) === null)
      )
        throw new Error(`committed ${kind} names another or no stored object (KARST_REUSE_ASSERT)`);
      this.verifiedCommittedObjects.add(address);
      heldCount += 1;
      return address;
    };
    const intentChunks = new Map<string, string>();
    const delivery =
      input.delivery === undefined
        ? undefined
        : add(
            "delivery-intent",
            encodeProjectDeliveryIntentV4(input.delivery),
            projectDeliveryIntentChunksV4(input.delivery).map((chunk) => {
              const known = committed?.intentChunks.get(chunk.id);
              const address =
                known === undefined
                  ? add("delivery-intent-chunk", chunk.bytes)
                  : held(known, "delivery-intent-chunk", () => chunk.bytes);
              intentChunks.set(chunk.id, address);
              return address;
            }),
          );
    const artifactSchemes = requiredArtifactIdsOf(input.prepared.ecosystem, input.delivery);
    // Each sidecar's bytes bind its id (`canonicalSidecars`), so its piece id follows from the id.
    // Content identities already hash these admitted bytes. Interpreted ids include a domain, so
    // their physical piece id is computed once per id, or read at the load.
    const pieceId = (sidecar: AcceptedHistorySidecarV2): string => {
      if (artifactSchemes.get(sidecar.id) === "content")
        return `b3:${sidecar.id.slice(sidecar.id.lastIndexOf(":") + 1)}`;
      let id = this.artifactPieceIds.get(sidecar.id);
      if (id === undefined) {
        id = hashCanonicalId("b3:", sidecar.bytes);
        this.rememberArtifactPieceId(sidecar.id, id);
      }
      return id;
    };
    // An artifact this process never added (the head's, after a restart) is found by its piece id
    // among the rows the head load read.
    const heldBeforeArtifacts = heldCount;
    const sidecars = input.sidecars.map((sidecar) => {
      const known = committed?.artifacts.get(sidecar.id);
      if (known?.sidecar === sidecar) return held(known.address, "artifact", () => sidecar.bytes);
      const id = pieceId(sidecar);
      return addRetained(
        sidecar.bytes,
        "artifact",
        () => ({ family: "artifact-piece", id, bytes: sidecar.bytes }),
        undefined,
        `artifact-piece\0${id}`,
      );
    });
    const correspondence = input.authoredSites.correspondence;
    const addCorrespondence = (value: DirectProjectCorrespondenceV3): string => {
      const durable = encodeDurableProgramObject({ family: "project-correspondence", value });
      const root = addPartTree(
        projectCorrespondenceTreeV1(value),
        "correspondence-part",
        "project-correspondence-part",
        (part) =>
          encodeDurableProgramObject({ family: "project-correspondence-part", value: part }),
        headTree(head?.correspondenceId && `project-correspondence\0${head.correspondenceId}`),
      );
      const address = add("correspondence", durable.bytes, root, durable);
      this.rememberTreeBelow(address, root);
      return address;
    };
    const transition = add(
      "accepted-transition",
      encodeSourceCompleteAcceptedTransitionV3(input.transition),
    );
    const authoredSiteObjects = [
      transition,
      addRoster(input.authoredSites.roster),
      ...(input.authoredSites.previousRoster === undefined
        ? []
        : [addRoster(input.authoredSites.previousRoster)]),
      ...(correspondence === undefined ? [] : [addCorrespondence(correspondence)]),
      ...input.authoredSites.retainedEvidence.map((item) =>
        add("authored-site-lineage-witness", encodeAuthoredSiteLineageWitness(item.witness), [], {
          family: "authored-site-lineage-witness",
          id: item.witness.witnessId,
        }),
      ),
    ];
    if (heldCount > heldBeforeArtifacts)
      workCount("history.commit.committed-artifacts", heldCount - heldBeforeArtifacts);
    const artifacts = new Map(
      input.sidecars.map((sidecar, index) => {
        const known = committed?.artifacts.get(sidecar.id);
        return [
          sidecar.id,
          known?.sidecar === sidecar ? known : { sidecar, address: sidecars[index]! },
        ] as const;
      }),
    );
    if (input.prepared.ecosystem !== undefined)
      sidecars.push(add("sidecar", encodeEcosystemCandidateIdentityV1(input.prepared.ecosystem)));
    const sourceManifest = this.addressObject(input.material.sourcePublications.at(-1)!);
    const assetManifest = this.addressObject(input.material.assetPublications.at(-1)!);
    const rootIds = [
      sourceManifest,
      assetManifest,
      normalizedRevision,
      derived,
      request,
      prepared,
      assessment,
      admission,
      ...style,
      ...sidecars,
      ...authoredSiteObjects,
      ...(delivery === undefined ? [] : [delivery]),
    ];
    // The retention tree: each layer cut into content-defined chunks, so an unchanged chunk keeps
    // its object and one changed root rewrites one or two chunks per layer. A layer the rule does
    // not shrink (every id ends a chunk) is cut every `ID_CHUNK_MAX` ids, so each layer is shorter
    // than the last and no chunk exceeds an object's root limit.
    // A chunk with the roots of one the last commit named is that object.
    const retention = new Map<string, Readonly<{ roots: readonly string[]; address: string }>>();
    let layer: readonly string[] = [...new Set(rootIds)];
    do {
      const content = contentDefinedIdChunks(layer);
      const chunks =
        content.length < layer.length
          ? content
          : Array.from({ length: Math.ceil(layer.length / ID_CHUNK_MAX) }, (_, index) =>
              layer.slice(index * ID_CHUNK_MAX, (index + 1) * ID_CHUNK_MAX),
            );
      layer = chunks.map((chunk) => {
        const known = committed?.retention.get(chunk[0]!);
        let entry: Readonly<{ roots: readonly string[]; address: string }>;
        if (
          known !== undefined &&
          known.roots.length === chunk.length &&
          known.roots.every((root, index) => root === chunk[index])
        ) {
          held(known.address, "retention-root", () => RETENTION_CHUNK_PAYLOAD, chunk);
          entry = known;
        } else {
          entry = { roots: chunk, address: add("retention-root", RETENTION_CHUNK_PAYLOAD, chunk) };
        }
        retention.set(chunk[0]!, entry);
        return entry.address;
      });
    } while (layer.length > 1);
    const record = add("accepted-record", encodeAcceptedProjectRevisionV3(input.accepted), layer);
    if (heldCount > 0) workCount("history.commit.committed-publication-objects", heldCount);
    return {
      rows: Object.freeze(rows),
      durableReferences,
      durableObjects: Object.freeze([...durableObjects.values()]),
      normalized: { nodes: stagedNodes, material: stagedMaterial },
      committed: Object.freeze({ artifacts, intentChunks, retention }),
      named: Object.freeze({
        recordObjectId: record,
        transitionObjectId: transition,
        assessmentObjectId: assessment,
        ...(delivery === undefined ? {} : { deliveryIntentObjectId: delivery }),
      }),
    };
  }
  private installDurable(object: DurableCanonicalObjectV1, report: MutableWork): void {
    const result = this.installDurableObject(object);
    mergeDurableWork(report, result);
  }
  /**
   * Selects the current head from its SQLite row and nothing else: no head-closure,
   * earlier-entry or material read. Loads read the closure later, trusting stored history.
   */
  private async recoverNow(report: MutableWork): Promise<void> {
    this.poisoned = integrityDiagnostic("corrupt-closure");
    try {
      const snapshot = this.sqliteStore.readCurrentSnapshot();
      this.identity = this.sqliteStore.identity;
      this.serving = this.sqliteStore.mode === "serving";
      this.current = snapshot?.entry.acceptedRevision ?? null;
      this.currentEntry = snapshot?.entry ?? null;
      this.openingContent = undefined;
      this.deliveredRecordId =
        snapshot?.deliveryAcknowledgement === null || snapshot === null
          ? null
          : snapshot.entry.acceptedRevision.acceptedRecordId;
      this.sourceTrees.clear();
      this.assetStates.clear();
      this.headSourceHashes.clear();
      this.sourceHashHead = undefined;
      // The head's normalized state stays only when it is the selected head's.
      if (this.normalizedHead?.revisionId !== this.current?.normalizedProjectRevisionId)
        this.clearNormalizedHead();
      this.projections.clear();
      this.recoveredHeadUnloaded = snapshot !== null;
      this.recovered = true;
      this.poisoned = null;
    } catch (error) {
      this.current = null;
      this.currentEntry = null;
      this.recovered = false;
      this.poisoned = integrityDiagnosticOf(error);
      if (error instanceof DurableOperationError) mergeDurableWork(report, error.work);
      throw new AcceptedProjectHistoryIntegrityError(reasonOf(error));
    }
  }
  /**
   * A successor commit reads its predecessor's normalized tree and accepted root. Recovery no
   * longer installs them, so the first commit after it loads the head's material through the
   * trusting load, which installs them.
   */
  private async loadRecoveredHeadState(report: MutableWork): Promise<void> {
    const head = this.currentEntry;
    if (!this.recoveredHeadUnloaded || head === null) return;
    await this.loadRetainedAcceptedMaterial(
      {
        acceptedRevisionId: head.acceptedRevision.acceptedRevisionId,
        acceptedRecordId: head.acceptedRevision.acceptedRecordId,
      },
      report,
      head,
    );
    // Material retained from before this was the head installed nothing; its closure does.
    if (this.normalizedHead?.revisionId !== head.acceptedRevision.normalizedProjectRevisionId) {
      const closure = this.readRowClosure(head, report);
      await this.loadRecordMaterial(head, closure.objectIds, report, closure.read);
    }
    this.recoveredHeadUnloaded = false;
  }
  private findRequest(
    row: FinalAcceptedHistoryWalEntryV3,
    objectIds: readonly string[],
    report: MutableWork,
    read: (objectId: string) => AcceptedHistoryObjectV1 | null = (objectId) =>
      this.readHistoryObject(objectId),
  ): ProspectiveAcceptedOccurrenceRequestV2 {
    for (const objectId of objectIds) {
      const object = read(objectId);
      if (object === null) throw new AcceptedProjectHistoryIntegrityError("missing-closure");
      report.nodesRead += 1;
      const bytes = payloadOf(object);
      report.bytesRead += bytes.byteLength;
      if (object.kind !== "sidecar") continue;
      try {
        const request = decodeProspectiveAcceptedOccurrenceRequestV2(bytes);
        if (request.requestId === row.assessment.occurrence.requestId) return request;
      } catch {
        /* another sidecar */
      }
    }
    throw new AcceptedProjectHistoryIntegrityError("missing-closure");
  }

  /**
   * Build the record's prepared revision, normalized publication, sidecars and style publication
   * from its read closure. An object the material needs that is absent holds `missing-closure`;
   * a decode failure throws. Ordinary loads trust what the writer established at commit;
   * the checks under `verify` run only for the evidence verifier.
   */
  private async loadRecordMaterial(
    row: FinalAcceptedHistoryWalEntryV3,
    objectIds: readonly string[],
    report: MutableWork,
    read: (objectId: string) => AcceptedHistoryObjectV1 | null = (objectId) =>
      this.readHistoryObject(objectId),
  ): Promise<{
    prepared: PreparedRevisionV3;
    normalized: NormalizedProjectPublicationV2;
    sidecars: readonly AcceptedHistorySidecarV2[];
    correspondence?: LoadedAcceptedCorrespondenceV1;
    stylePublication?: AcceptedStyleStatePublication;
    deliveryIntent?: ProjectDeliveryIntentV4;
  }> {
    const verify = this.verifyLoadedMaterial;
    // Each payload is taken once, as a view; the decoders below copy what they keep, and the
    // sidecar and style records copy or detach their bytes (`immutableLoadedAcceptedProjectMaterial`).
    const payloads = new Map<AcceptedHistoryObjectV1, Uint8Array>();
    const objects = objectIds.map((objectId) => {
      const object = read(objectId);
      if (object === null) throw new AcceptedProjectHistoryIntegrityError("missing-closure");
      const bytes = payloadOf(object);
      payloads.set(object, bytes);
      report.nodesRead += 1;
      report.bytesRead += bytes.byteLength;
      return object;
    });
    const bytesOf = (object: AcceptedHistoryObjectV1): Uint8Array => payloads.get(object)!;
    const deliveryIntent =
      row.deliveryIntent === undefined
        ? undefined
        : expandedDeliveryIntent(
            row.deliveryIntent,
            objects.filter((object) => object.kind === "delivery-intent-chunk").map(bytesOf),
          );
    if (verify && deliveryIntent !== undefined) {
      validateCertifiedSourceTargetV1(deliveryIntent.sourceTarget, row.transition);
      if (deliveryIntent.sourceTarget.rosterId !== row.acceptedRevision.authoredSites.rosterId) {
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      }
    }
    // This revision's tree, kept apart: only the head's enters the head's maps.
    const normalizedNodes = new Map<string, NormalizedTreeNode>();
    const nodeAddresses = new Map<string, string>();
    const normalizedMaterial = new Map<string, NormalizedProjectMaterialV2>();
    const materialAddresses = new Map<string, string>();
    for (const object of objects.filter((value) => value.kind === "normalized-root")) {
      for (const decode of [
        decodeNormalizedProjectTreeLeafV2,
        decodeNormalizedProjectTreeBranchV2,
      ]) {
        try {
          const node = decode(bytesOf(object));
          nodeAddresses.set(node.id, object.objectId);
          normalizedNodes.set(node.id, node);
          break;
        } catch {
          // The normalized revision object is not a tree-node variant.
        }
      }
    }
    const objectsById = new Map<string, AcceptedHistoryObjectV1>(
      objects.map((object) => [object.objectId, object]),
    );
    // Normalized material is stored as `artifact` pieces; one may also be a delivery artifact.
    const materialObjectIds = new Set<string>();
    for (const node of normalizedNodes.values()) {
      const wrapper = objectsById.get(nodeAddresses.get(node.id)!)!;
      if (node.kind === "branch") {
        const children = node.children.map((child) => normalizedNodes.get(child.nodeId));
        if (children.some((child) => child === undefined))
          throw new AcceptedProjectHistoryIntegrityError("missing-closure");
        if (!verify) continue;
        validateNormalizedProjectTreeBranchV2(node, children[0]!, children[1]!);
        const expected = children.map((child) => nodeAddresses.get(child!.id)!).sort();
        if (!isDeepStrictEqual([...wrapper.roots].sort(), expected))
          throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      } else if (node.value.kind === "asset") {
        if (verify && wrapper.roots.length !== 0)
          throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      } else {
        if (wrapper.roots.length !== 1)
          throw new AcceptedProjectHistoryIntegrityError("missing-closure");
        const object = objectsById.get(wrapper.roots[0]!);
        if (object === undefined || object.kind !== "artifact")
          throw new AcceptedProjectHistoryIntegrityError("missing-closure");
        materialObjectIds.add(object.objectId);
        const id = node.value.kind === "module" ? node.value.nfId : node.value.normalizedId;
        const material = immutableNormalizedMaterial({
          kind: node.value.kind,
          id,
          bytes: bytesOf(object),
        });
        if (verify) this.verifyNormalizedMaterial(material);
        normalizedMaterial.set(id, material);
        materialAddresses.set(id, object.objectId);
      }
    }
    const requireBytes = (kind: AcceptedHistoryObjectV1["kind"], bytes: Uint8Array): void => {
      if (
        verify &&
        !objects.some((object) => object.kind === kind && sameBytes(bytesOf(object), bytes))
      ) {
        throw new AcceptedProjectHistoryIntegrityError("missing-closure");
      }
    };
    if (verify) {
      // The entry's record, transition, assessment and intent come from the objects it names,
      // which the record's retention tree must reach.
      for (const id of [
        row.transitionObjectId,
        row.assessmentObjectId,
        ...(row.deliveryIntentObjectId === undefined ? [] : [row.deliveryIntentObjectId]),
      ])
        if (!objectsById.has(id)) throw new AcceptedProjectHistoryIntegrityError("missing-closure");
      requireBytes(
        "admission-proof",
        encodeAcceptedAdmissionProofV3(row.acceptedRevision.admission),
      );
    }
    const prepared = objects
      .filter((object) => object.kind === "prepared-revision")
      .map((object) => {
        try {
          return decodePreparedRevisionV3(bytesOf(object));
        } catch {
          return null;
        }
      })
      .find((value) => value?.preparedId === row.assessment.preparedId);
    if (prepared === undefined || prepared === null) {
      throw new AcceptedProjectHistoryIntegrityError("missing-closure");
    }
    const root =
      prepared.normalizedProject.root === null
        ? undefined
        : [...normalizedNodes.values()].find(
            (node) => normalizedProjectRootIdV2(node) === prepared.normalizedProject.root,
          );
    if ((root === undefined) !== (prepared.normalizedProject.root === null))
      throw new AcceptedProjectHistoryIntegrityError("missing-closure");
    if (verify) {
      requireBytes(
        "normalized-root",
        encodeNormalizedProjectRevisionV2(prepared.normalizedProject),
      );
      requireBytes("derived-manifest", encodeDerivedProjectManifestV2(prepared.derivedManifest));
      const revisionObject = objects.find(
        (object) =>
          object.kind === "normalized-root" &&
          sameBytes(bytesOf(object), encodeNormalizedProjectRevisionV2(prepared.normalizedProject)),
      )!;
      const expectedRoots = root === undefined ? [] : [nodeAddresses.get(root.id)!];
      if (!isDeepStrictEqual([...revisionObject.roots], expectedRoots))
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
    }
    // The head's successors compare against its tree.
    if (
      row.acceptedRevision.acceptedRecordId === this.current?.acceptedRecordId &&
      this.normalizedHead?.revisionId !== prepared.normalizedProject.normalizedProjectRevisionId
    ) {
      this.clearNormalizedHead();
      this.normalizedHead = {
        revisionId: prepared.normalizedProject.normalizedProjectRevisionId,
        root: root ?? null,
      };
      for (const [id, node] of normalizedNodes) {
        this.normalizedNodes.set(id, node);
        this.normalizedNodeAddresses.set(id, nodeAddresses.get(id)!);
        if (node.kind === "branch")
          this.normalizedLinks.set(node, [
            normalizedNodes.get(node.children[0]!.nodeId)!,
            normalizedNodes.get(node.children[1]!.nodeId)!,
          ]);
        const materialId = normalizedMaterialIdOf(node);
        if (materialId === undefined) continue;
        this.normalizedLinks.set(node, normalizedMaterial.get(materialId)!);
        this.normalizedMaterialRefs.set(
          materialId,
          (this.normalizedMaterialRefs.get(materialId) ?? 0) + 1,
        );
        this.normalizedMaterial.set(materialId, normalizedMaterial.get(materialId)!);
        this.normalizedMaterialAddresses.set(materialId, materialAddresses.get(materialId)!);
      }
      for (const item of this.normalizedMaterial.values())
        this.normalizedMaterialBytes += NORMALIZED_MATERIAL_BYTE_LENGTHS.get(item)!;
    }
    const artifactIds = this.requiredArtifactIds(prepared, deliveryIntent);
    const artifactObjects = objects.filter((object) => object.kind === "artifact");
    const artifactById = verify
      ? (() => {
          const artifactsByPrefix = new Map<
            string,
            ReadonlyMap<string, AcceptedHistoryObjectV1 | null>
          >();
          // One digest per object serves every content prefix.
          const idsOf = new Map(
            artifactObjects.map((object) => [object, artifactIdsOfBytes(bytesOf(object))]),
          );
          const artifactForId = (id: string, scheme: ArtifactIdScheme): AcceptedHistoryObjectV1 => {
            const prefix = id.slice(0, id.lastIndexOf(":") + 1);
            if (!isCanonicalId(prefix, id))
              throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
            const key = scheme === "content" ? prefix : scheme;
            let byContentId = artifactsByPrefix.get(key);
            if (byContentId === undefined) {
              const indexed = new Map<string, AcceptedHistoryObjectV1 | null>();
              for (const object of artifactObjects) {
                const contentId = idsOf.get(object)!(id, scheme);
                indexed.set(contentId, indexed.has(contentId) ? null : object);
              }
              byContentId = indexed;
              artifactsByPrefix.set(key, byContentId);
            }
            const selected = byContentId.get(id);
            if (selected === null)
              throw new AcceptedProjectHistoryIntegrityError("corrupt-closure");
            if (selected === undefined)
              throw new AcceptedProjectHistoryIntegrityError("missing-closure", id);
            return selected;
          };
          return new Map(
            [...artifactIds].map(([id, scheme]) => [id, artifactForId(id, scheme)] as const),
          );
        })()
      : (() => {
          const { paired, missing } = pairRetainedArtifacts(artifactIds, artifactObjects, bytesOf);
          if (missing.length > 0) {
            throw new AcceptedProjectHistoryIntegrityError(
              "missing-closure",
              namedMissingArtifact(artifactIds, missing),
            );
          }
          return paired;
        })();
    const selectedArtifactObjectIds = new Set(
      [...artifactById.values()].map((object) => object.objectId),
    );
    if (
      verify &&
      artifactObjects.some(
        (object) =>
          !selectedArtifactObjectIds.has(object.objectId) &&
          !materialObjectIds.has(object.objectId),
      )
    )
      throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
    const correspondenceObjects = objects.filter((object) => object.kind === "correspondence");
    if (correspondenceObjects.length > 1)
      throw new TypeError("accepted correspondence closure is incomplete");
    // The index, its part tree and each part are read by durable id and decoded (and hashed) once
    // here: the rebuilt tree binds each node to the index's root, and each part's hash to the
    // entry naming it. The material hands the decoded values to every reader.
    const correspondence =
      correspondenceObjects.length === 0
        ? undefined
        : decodeRetainedAcceptedProjectCorrespondence(bytesOf(correspondenceObjects[0]!), (id) =>
            this.storedDurableBytes("part-tree-node", id, report),
          );
    const correspondenceParts =
      correspondence?.entries.map((entry) => {
        const part = decodeProjectCorrespondencePartV1(
          this.storedDurableBytes("project-correspondence-part", entry.partId, report),
        );
        if (part.partId !== entry.partId)
          throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
        return part;
      }) ?? [];
    const sidecars: AcceptedHistorySidecarV2[] = [];
    for (const id of artifactIds.keys()) {
      const object = artifactById.get(id)!;
      sidecars.push({ kind: "artifact", id, bytes: bytesOf(object) });
    }
    if (verify) {
      this.canonicalSidecars(
        sidecars,
        correspondence,
        prepared,
        row.assessment.occurrence,
        deliveryIntent,
      );
    } else {
      // Each artifact was paired with its id above by its hash; the next commit reuses those
      // pairs instead of hashing unchanged artifacts, and finds each one's row by the piece id its
      // stored reference row names.
      this.verifiedArtifactSidecars.remember(sidecars);
      for (const [id, object] of artifactById) {
        const piece = storedAcceptedHistoryDurableReference(object);
        if (piece === undefined) continue;
        this.rememberDurableAddress(`artifact-piece\0${piece.id}`, object.objectId);
        if (artifactIds.get(id) !== "content") this.rememberArtifactPieceId(id, piece.id);
      }
    }
    const styleObjects = objects
      .filter((value) => value.kind === "style-object")
      .map((object) => ({
        id: decodeAcceptedHistoryStyleObject(bytesOf(object)).id,
        bytes: bytesOf(object),
      }));
    if ((row.acceptedRevision.styleRoot === undefined) !== (styleObjects.length === 0)) {
      throw new AcceptedProjectHistoryIntegrityError("missing-closure");
    }
    if (verify && row.acceptedRevision.styleRoot !== undefined) {
      this.canonicalStyle(
        {
          acceptedStyleStateId: row.acceptedRevision.styleRoot.acceptedStyleStateId,
          objects: styleObjects,
        },
        prepared,
        row.assessment.occurrence,
      );
    }
    for (const object of verify ? styleObjects : []) {
      const id = object.id;
      const durable = this.loadDurableObject("style-object", id);
      mergeDurableWork(report, durable.work);
      if (!sameBytes(durable.object.bytes, object.bytes)) {
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      }
    }
    return {
      prepared,
      ...(deliveryIntent === undefined ? {} : { deliveryIntent }),
      sidecars: Object.freeze(sidecars),
      ...(correspondence === undefined
        ? {}
        : {
            correspondence: Object.freeze({
              index: correspondence,
              parts: Object.freeze(correspondenceParts),
            }),
          }),
      ...(row.acceptedRevision.styleRoot === undefined
        ? {}
        : {
            stylePublication: Object.freeze({
              acceptedStyleStateId: row.acceptedRevision.styleRoot.acceptedStyleStateId,
              objects: Object.freeze(styleObjects),
            }),
          }),
      normalized: registerNormalizedPublicationTreeV1(
        Object.freeze({
          revision: prepared.normalizedProject,
          manifest: prepared.derivedManifest,
          nodes: Object.freeze([...normalizedNodes.values()]),
          material: Object.freeze([...normalizedMaterial.values()]),
        }),
        {
          root: root ?? null,
          resolve: indexedNormalizedTreeResolverV1(normalizedNodes),
          material: (kind, id) => {
            const item = normalizedMaterial.get(id);
            return item?.kind === kind ? item : undefined;
          },
        },
      ),
    };
  }
  private verifyProjectionRoots(
    material: RetainedProjectionMaterial,
    objectIds: readonly string[],
  ): void {
    const retained = new Set(objectIds);
    for (const manifest of [
      material.sourcePublications.at(-1)!,
      material.assetPublications.at(-1)!,
    ]) {
      if (!retained.has(this.addressObject(manifest)))
        throw new AcceptedProjectHistoryIntegrityError("missing-closure");
    }
  }

  /**
   * Rebuild one requested semantic view from its accepted closure, never from request replay. The
   * sidecar's request is not decoded here: only the verifying load reads it ({@link findRequest}).
   */
  private async projectionFromRetainedClosure(
    row: FinalAcceptedHistoryWalEntryV3,
    objectIds: readonly string[],
    report: MutableWork,
    read: (objectId: string) => AcceptedHistoryObjectV1 | null = (objectId) =>
      this.readHistoryObject(objectId),
  ): Promise<RetainedProjectionMaterial> {
    const objects = objectIds.map((objectId) => {
      const object = read(objectId);
      if (object === null) {
        throw new AcceptedProjectHistoryIntegrityError("missing-closure");
      }
      return object;
    });
    const sourceWrappers = objects.filter((object) => object.kind === "source-manifest");
    const sourceFiles: CompleteCanonicalProjectSourceV1["files"][number][] = [];
    const dependencyFiles: ProjectDependencyFileV1[] = [];
    const authored: {
      readonly path: string;
      readonly contentId: string;
      readonly bytes: Uint8Array;
    }[] = [];
    for (const wrapper of sourceWrappers) {
      let leaf: ReturnType<typeof decodeProjectSourceTreeLeaf>;
      try {
        leaf = decodeProjectSourceTreeLeaf(wrapper.bytes);
      } catch {
        continue;
      }
      if (wrapper.roots.length !== 1) {
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      }
      const blob = objects.find((object) => object.objectId === wrapper.roots[0]);
      if (blob === undefined || blob.kind !== "source") {
        throw new AcceptedProjectHistoryIntegrityError("missing-closure");
      }
      const bytes = decodeProjectSourceBlob(blob.bytes);
      if (
        this.verifyLoadedMaterial &&
        ((await projectSourceContentId(bytes)) !== leaf.contentId ||
          bytes.byteLength !== leaf.byteLength)
      ) {
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      }
      if (leaf.kind === "dependency")
        dependencyFiles.push(Object.freeze({ path: leaf.path, kind: leaf.kind, bytes }));
      else
        sourceFiles.push(
          Object.freeze({
            path: leaf.path,
            kind: leaf.kind,
            bytes,
          }),
        );
      // Acknowledgements cover authored files only; a dependency path read hashes on demand.
      if (leaf.kind !== "dependency")
        authored.push({ path: leaf.path, contentId: leaf.contentId, bytes });
    }
    sourceFiles.sort((left, right) => canonicalBytewiseCompare(left.path, right.path));
    dependencyFiles.sort((left, right) => canonicalBytewiseCompare(left.path, right.path));
    const sourceTree = await buildCanonicalProjectSource({
      revision: 1,
      files: sourceFiles,
      dependencies: dependencyFiles,
    });
    if (
      this.verifyLoadedMaterial &&
      sourceTree.manifest.manifestId !== row.acceptedRevision.sourceManifestId
    ) {
      throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
    }
    // The head's files are hashed once, when its first load installs them; another revision's
    // hashes are computed where they are read (`sourceHashOf`).
    if (
      row.acceptedRevision.acceptedRecordId === this.current?.acceptedRecordId &&
      this.sourceHashHead !== row.acceptedRevision.sourceManifestId
    ) {
      const hashes = new Map<string, SourceHash>();
      for (const { path, contentId, bytes } of authored)
        hashes.set(path, Object.freeze({ contentId, hash: await sourceContentHash(bytes) }));
      this.headSourceHashes = hashes;
      this.sourceHashHead = row.acceptedRevision.sourceManifestId;
    }
    const sourceManifestWrapper = sourceWrappers.find((wrapper) => {
      try {
        return sameBytes(wrapper.bytes, encodeProjectSourceManifest(sourceTree.manifest));
      } catch {
        return false;
      }
    });
    if (sourceManifestWrapper === undefined) {
      throw new AcceptedProjectHistoryIntegrityError("missing-closure");
    }
    const sourceAddresses: SourceAddresses = {
      source: new Map(),
      nodes: new Map(),
    };
    for (const node of sourceTree.nodes) {
      const encoded =
        node.nodeKind === "leaf"
          ? encodeProjectSourceTreeLeaf(node)
          : node.isRoot
            ? encodeProjectSourceTreeRoot(node)
            : encodeProjectSourceTreeBranch(node);
      const wrapper = sourceWrappers.find((candidate) => sameBytes(candidate.bytes, encoded));
      if (wrapper === undefined) {
        throw new AcceptedProjectHistoryIntegrityError("missing-closure");
      }
      sourceAddresses.nodes.set(node.id, wrapper.objectId);
      if (node.nodeKind === "leaf") {
        sourceAddresses.source.set(node.contentId, wrapper.roots[0]!);
      }
    }
    this.sourceTrees.set(sourceTree.manifest.manifestId, {
      tree: sourceTree,
      addresses: sourceAddresses,
    });

    const assetWrappers = objects.filter((object) => object.kind === "asset-manifest");
    const assetRows: AssetRow[] = [];
    for (const wrapper of assetWrappers) {
      let leaf: ProjectAssetTreeLeafV1;
      try {
        leaf = decodeProjectAssetTreeLeafV1(wrapper.bytes);
      } catch {
        continue;
      }
      if (wrapper.roots.length !== 1) {
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      }
      const blob = objects.find((object) => object.objectId === wrapper.roots[0]);
      if (blob === undefined || blob.kind !== "asset") {
        throw new AcceptedProjectHistoryIntegrityError("missing-closure");
      }
      const saved = savedProjectAssetV1(leaf.path, blob.bytes);
      if (
        this.verifyLoadedMaterial &&
        (saved.contentId !== leaf.contentId ||
          saved.byteLength !== leaf.byteLength ||
          saved.mimeType !== leaf.mimeType)
      ) {
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      }
      assetRows.push(saved);
    }
    assetRows.sort((left, right) => canonicalBytewiseCompare(left.path, right.path));
    const builtAssets = buildProjectAssetTreeV1(assetRows);
    const manifest = projectAssetManifestV1({
      revision: 1,
      assetCount: assetRows.length,
      totalByteLength: assetRows.reduce((total, asset) => total + asset.byteLength, 0),
      root: builtAssets.root === null ? null : projectAssetRootIdV1(builtAssets.root),
    });
    if (
      this.verifyLoadedMaterial &&
      manifest.manifestId !== row.acceptedRevision.projectAssetManifestId
    ) {
      throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
    }
    const assetManifestWrapper = assetWrappers.find((wrapper) =>
      sameBytes(wrapper.bytes, encodeProjectAssetManifestV1(manifest)),
    );
    if (assetManifestWrapper === undefined) {
      throw new AcceptedProjectHistoryIntegrityError("missing-closure");
    }
    const assetSourceAddresses = new Map<string, string>();
    const assetNodeAddresses = new Map<string, string>();
    for (const node of builtAssets.nodes) {
      const encoded =
        node.kind === "leaf"
          ? encodeProjectAssetTreeLeafV1(node)
          : encodeProjectAssetTreeBranchV1(node);
      const wrapper = assetWrappers.find((candidate) => sameBytes(candidate.bytes, encoded));
      if (wrapper === undefined) {
        throw new AcceptedProjectHistoryIntegrityError("missing-closure");
      }
      assetNodeAddresses.set(node.id, wrapper.objectId);
      if (node.kind === "leaf") {
        assetSourceAddresses.set(node.contentId, wrapper.roots[0]!);
      }
    }
    const assetState: AssetState = Object.freeze({
      rows: Object.freeze(assetRows),
      rowsByPath: new Map(assetRows.map((asset) => [asset.path, asset])),
      manifest,
      root: builtAssets.root,
      nodesById: new Map(builtAssets.nodes.map((node) => [node.id, node])),
      sourceAddresses: assetSourceAddresses,
      nodeAddresses: assetNodeAddresses,
    });
    this.assetStates.set(manifest.manifestId, assetState);
    return Object.freeze({
      occurrence: row.assessment.occurrence,
      sourceTree,
      sourcePublications: Object.freeze([
        {
          kind: "source-manifest" as const,
          roots: sourceManifestWrapper.roots,
          bytes: sourceManifestWrapper.bytes,
        },
      ]),
      assetState,
      assetPublications: Object.freeze([
        {
          kind: "asset-manifest" as const,
          roots: assetManifestWrapper.roots,
          bytes: assetManifestWrapper.bytes,
        },
      ]),
    });
  }

  private async loadRetainedAcceptedMaterial(
    selector: AcceptedProjectRevisionSelectorV2,
    report: MutableWork,
    selectedEntry?: FinalAcceptedHistoryWalEntryV3,
  ): Promise<LoadedAcceptedProjectMaterialV2> {
    const cacheKey = this.acceptedMaterialCacheKey(selector);
    const cached = this.loadedAcceptedMaterials.get(cacheKey);
    if (cached !== undefined) {
      this.sqliteStore.touchVerifiedDecodedView(cacheKey);
      return cached.material;
    }
    const row = selectedEntry ?? this.sqliteStore.readEntryBySelector(selector)?.entry;
    if (row === undefined || !selectorMatches(selector, row.acceptedRevision)) {
      throw new AcceptedProjectHistoryIntegrityError("history-gap");
    }
    const closure = this.readRowClosure(row, report);
    const read = closure.read;
    const verifiedMaterial = await this.loadRecordMaterial(row, closure.objectIds, report, read);
    const material = await this.projectionFromRetainedClosure(row, closure.objectIds, report, read);
    if (this.verifyLoadedMaterial) {
      this.verifyProjectionRoots(material, closure.objectIds);
      await this.validateNormalized(
        verifiedMaterial.normalized,
        verifiedMaterial.prepared,
        { ...material, request: this.findRequest(row, closure.objectIds, report, read) },
        report,
        true,
      );
      await this.verifyRetainedAuthoredSites(
        row,
        closure.objectIds,
        verifiedMaterial.correspondence?.index,
        report,
        read,
      );
    }
    const loaded: LoadedAcceptedProjectMaterialV2 = Object.freeze({
      source: material.sourceTree.source,
      assets: Object.freeze({ revision: 1, assets: material.assetState.rows }),
      assetRefs: assetRefsOf(material.assetState.rows),
      normalized: verifiedMaterial.normalized,
      ...(verifiedMaterial.deliveryIntent === undefined
        ? {}
        : { deliveryIntent: verifiedMaterial.deliveryIntent }),
      ...(verifiedMaterial.deliveryIntent === undefined
        ? {}
        : {
            nativeInstallation: issueAcceptedNativeInstallationMaterialV1({
              accepted: row.acceptedRevision,
              deliveryIntent: verifiedMaterial.deliveryIntent,
              sourceTree: material.sourceTree,
              sourceHash: this.sourceHashOf(material.sourceTree),
              assetManifestId: material.assetState.manifest.manifestId,
              assets: material.assetState.rows,
            }),
          }),
      sidecars: verifiedMaterial.sidecars,
      ...(verifiedMaterial.correspondence === undefined
        ? {}
        : { correspondence: verifiedMaterial.correspondence }),
      ...(verifiedMaterial.stylePublication === undefined
        ? {}
        : { stylePublication: verifiedMaterial.stylePublication }),
    });
    const owned = immutableLoadedAcceptedProjectMaterial(
      loaded,
      verifiedMaterial.normalized.material.reduce(
        (total, item) => total + NORMALIZED_MATERIAL_BYTE_LENGTHS.get(item)!,
        material.sourceTree.manifest.totalByteLength,
      ),
    );
    this.rememberLoadedAcceptedMaterial(row.acceptedRevision, owned.material, owned.byteLength);
    return owned.material;
  }

  /**
   * Evidence verification only: authenticates retained authored-site bytes and their
   * exact closure links. It does not parse accepted source or mint matcher authority.
   */
  private async verifyRetainedAuthoredSites(
    row: FinalAcceptedHistoryWalEntryV3,
    objectIds: readonly string[],
    /** The closure's correspondence index, as the record material load decoded it. */
    loadedCorrespondence: ProjectCorrespondenceIndexV1 | undefined,
    report: MutableWork,
    read: (objectId: string) => AcceptedHistoryObjectV1 | null = (objectId) =>
      this.readHistoryObject(objectId),
  ): Promise<void> {
    const objects = objectIds
      .map((id) => read(id))
      .filter((value): value is AcceptedHistoryObjectV1 => value !== null);
    const transitions = objects
      .filter((object) => object.kind === "accepted-transition")
      .map((object) => decodeSourceCompleteAcceptedTransitionV3(object.bytes));
    if (transitions.length !== 1 || !isDeepStrictEqual(transitions[0], row.transition))
      throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
    const rosterObjects = objects.filter((object) => object.kind === "authored-site-roster");
    // Each part tree node and part in the closure once, by its id, equal to its durable object.
    const treeObjects = new Map<string, AcceptedHistoryObjectV1>();
    for (const object of objects) {
      if (
        object.kind !== "part-tree-node" &&
        object.kind !== "authored-site-roster-part" &&
        object.kind !== "correspondence-part"
      )
        continue;
      const reference = acceptedHistoryDurableReference(object)!;
      if (treeObjects.has(reference.id))
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      const durable = this.loadDurableObject(reference.family, reference.id);
      mergeDurableWork(report, durable.work);
      if (!sameBytes(durable.object.bytes, object.bytes))
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      treeObjects.set(reference.id, object);
    }
    // An object's roots are exactly the objects of the tree it roots, or a node's children.
    const requireTreeRoots = (object: AcceptedHistoryObjectV1, refs: readonly PartTreeRefV1[]) => {
      const roots = refs.flatMap((ref) => {
        if (ref === null) return [];
        const child = treeObjects.get(typeof ref === "string" ? ref : ref.partId);
        if (child === undefined) throw new AcceptedProjectHistoryIntegrityError("missing-closure");
        return [child.objectId];
      });
      if (!isDeepStrictEqual(object.roots, roots.sort()))
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
    };
    // Reads a tree object for a roster or correspondence decode, which checks each part against
    // the entry naming it; every tree object must be read by one.
    const readTreeIds = new Set<string>();
    const readTreeObject = (id: string): Uint8Array | undefined => {
      const object = treeObjects.get(id);
      if (object === undefined) return undefined;
      if (!readTreeIds.has(id) && object.kind === "part-tree-node")
        requireTreeRoots(object, decodePartTreeNodeV1(object.bytes).children);
      readTreeIds.add(id);
      return object.bytes;
    };
    const requireTreeObjectsRead = (): void => {
      if (readTreeIds.size !== treeObjects.size)
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
    };
    const rosterIndexRows = rosterObjects.map((object) => {
      const index = decodeAuthoredSiteRosterIndexV1(object.bytes);
      requireTreeRoots(object, [index.root]);
      return { object, index };
    });
    const rosters = rosterIndexRows.map(({ object }) =>
      decodeRetainedAuthoredSiteRoster(object.bytes, readTreeObject),
    );
    const rosterBytesById = new Map(
      rosterIndexRows.map(({ index, object }) => [index.rosterId, object.bytes]),
    );
    const verifyRosterDurableIndex = (roster: AuthoredSiteRoster): void => {
      const durable = this.loadDurableObject("authored-site-roster", roster.rosterId);
      mergeDurableWork(report, durable.work);
      const retained = rosterBytesById.get(roster.rosterId);
      if (retained === undefined || !sameBytes(durable.object.bytes, retained)) {
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      }
    };
    const nextRoster = rosters.find(
      (roster) => roster.rosterId === row.acceptedRevision.authoredSites.rosterId,
    );
    if (
      nextRoster === undefined ||
      !isDeepStrictEqual(nextRoster.head, row.acceptedRevision.head)
    ) {
      throw new AcceptedProjectHistoryIntegrityError("missing-closure");
    }
    verifyRosterDurableIndex(nextRoster);
    if (row.transition.kind === "opening") {
      if (
        objects.some(
          (object) =>
            object.kind === "correspondence" || object.kind === "authored-site-lineage-witness",
        )
      )
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      requireTreeObjectsRead();
      return;
    }
    const correspondenceId = row.transition.correspondenceId;
    const correspondence =
      loadedCorrespondence?.correspondenceId === correspondenceId
        ? loadedCorrespondence
        : undefined;
    if (correspondence === undefined) {
      throw new AcceptedProjectHistoryIntegrityError("missing-closure");
    }
    if (correspondence.kind !== "direct") {
      throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
    }
    const previousRoster = rosters.find(
      (roster) => roster.rosterId === correspondence.previousRosterId,
    );
    if (
      previousRoster === undefined ||
      !isDeepStrictEqual(previousRoster.head, row.transition.from.head) ||
      correspondence.nextRosterId !== nextRoster.rosterId
    )
      throw new AcceptedProjectHistoryIntegrityError("missing-closure");
    verifyRosterDurableIndex(previousRoster);
    const correspondenceDurable = this.loadDurableObject(
      "project-correspondence",
      correspondence.correspondenceId,
    );
    mergeDurableWork(report, correspondenceDurable.work);
    const correspondenceObject = objects.find((object) => object.kind === "correspondence")!;
    if (!sameBytes(correspondenceDurable.object.bytes, correspondenceObject.bytes))
      throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
    requireTreeRoots(correspondenceObject, [correspondence.root]);
    readPartTreeV1(correspondence.root, readTreeObject);
    const previousEntry = this.sqliteStore.readEntryBySequence(
      row.acceptedRevision.head.seq - 1,
    )?.entry;
    if (
      previousEntry === undefined ||
      previousEntry.acceptedRevision.authoredSites.rosterId !== previousRoster.rosterId ||
      !sameAcceptedEndpoint(previousEntry.acceptedRevision, row.transition.from)
    ) {
      throw new AcceptedProjectHistoryIntegrityError("history-gap");
    }
    const lineage = objects
      .filter((object) => object.kind === "authored-site-lineage-witness")
      .map((object) => decodeAuthoredSiteLineageWitness(object.bytes));
    const lineageIds = [...lineage.map((witness) => witness.witnessId)].sort(
      canonicalBytewiseCompare,
    );
    if (!isDeepStrictEqual(lineageIds, row.acceptedRevision.authoredSites.lineageWitnessIds))
      throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
    const resolveRetainedAddress = (
      roster: AuthoredSiteRoster,
      address: { readonly rosterId: `b3:${string}`; readonly ref: AuthoredSiteRef },
    ) => {
      try {
        return resolveAuthoredSiteAddress(roster, address);
      } catch {
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      }
    };
    for (const witness of lineage) {
      const durable = this.loadDurableObject("authored-site-lineage-witness", witness.witnessId);
      mergeDurableWork(report, durable.work);
      if (!sameBytes(durable.object.bytes, encodeAuthoredSiteLineageWitness(witness)))
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      if (
        !isDeepStrictEqual(witness.fromHead, previousEntry.acceptedRevision.head) ||
        !isDeepStrictEqual(witness.toHead, row.acceptedRevision.head) ||
        witness.previousSourceManifestId !== previousEntry.acceptedRevision.sourceManifestId ||
        witness.nextSourceManifestId !== row.acceptedRevision.sourceManifestId
      )
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      resolveRetainedAddress(previousRoster, witness.previous);
      resolveRetainedAddress(nextRoster, witness.next);
    }
    const lineageIdSet = new Set(lineageIds);
    const resolveRetainedRef = (roster: AuthoredSiteRoster, ref: AuthoredSiteRef): void => {
      resolveRetainedAddress(roster, { rosterId: roster.rosterId, ref });
    };
    for (const site of readProjectCorrespondenceRowsV1(correspondence, readTreeObject)) {
      if (site.kind !== "add") resolveRetainedRef(previousRoster, site.previous);
      if (site.kind !== "remove") resolveRetainedRef(nextRoster, site.next);
      if (site.kind !== "preserve" && site.kind !== "break") continue;
      if (site.evidence.kind === "lineage" && !lineageIdSet.has(site.evidence.witnessId)) {
        throw new AcceptedProjectHistoryIntegrityError("missing-closure");
      }
    }
    requireTreeObjectsRead();
  }
  private acceptedMaterialCacheKey(selector: AcceptedProjectRevisionSelectorV2): string {
    return `accepted-material\0${selector.acceptedRevisionId}\0${selector.acceptedRecordId}`;
  }
  private rememberLoadedAcceptedMaterial(
    value: AcceptedProjectRevisionV3,
    material: LoadedAcceptedProjectMaterialV2,
    bytes: number,
  ): void {
    const key = this.acceptedMaterialCacheKey(value);
    this.loadedAcceptedMaterials.set(key, Object.freeze({ value, material }));
    const retained = this.sqliteStore.retainVerifiedDecodedView({
      key,
      bytes,
      evict: () => {
        if (this.loadedAcceptedMaterials.get(key)?.material === material) {
          this.loadedAcceptedMaterials.delete(key);
        }
      },
    });
    if (!retained && this.loadedAcceptedMaterials.get(key)?.material === material) {
      this.loadedAcceptedMaterials.delete(key);
    }
  }
  /**
   * A retained full load of `selector`, without reading its row: the cache key is the selector's
   * two ids, which are all `selectorMatches` compares, and an accepted row never changes.
   */
  private retainedAcceptedLoad(
    selector: AcceptedProjectRevisionSelectorV2,
  ):
    | Readonly<{ value: AcceptedProjectRevisionV3; material: LoadedAcceptedProjectMaterialV2 }>
    | undefined {
    if (this.poisoned !== null || !this.recovered) return undefined;
    const key = this.acceptedMaterialCacheKey(selector);
    const cached = this.loadedAcceptedMaterials.get(key);
    if (cached !== undefined) this.sqliteStore.touchVerifiedDecodedView(key);
    return cached;
  }
  private async loadAcceptedEntryNow(
    selector: AcceptedProjectRevisionSelectorV2,
    report: MutableWork,
  ): Promise<FinalAcceptedHistoryWalEntryV3> {
    if (this.poisoned !== null) throw new AcceptedProjectHistoryIntegrityError("corrupt-closure");
    if (!this.recovered) await this.recoverNow(report);
    const row = this.sqliteStore.readEntryBySelector(selector)?.entry;
    if (row === undefined || !selectorMatches(selector, row.acceptedRevision))
      throw new AcceptedProjectHistoryIntegrityError("history-gap");
    return row;
  }
  /** @internal One serialized snapshot for native preparation. */
  loadNativeAcceptedBasis(
    selector: NativeAcceptedBasisSelectorV2,
  ): Promise<NativeAcceptedBasisLoadAttemptV2> {
    return this.serialized(async () => {
      const report = this.newWork();
      try {
        const acknowledgement = canonicalProjectContentAcknowledgement(selector.acknowledgement);
        const target = await this.loadAcceptedEntryNow(selector.accepted, report);
        const accepted = target.acceptedRevision;
        const acknowledgedEntry = this.sqliteStore.readEntryByHead(acknowledgement.head)?.entry;
        if (
          acknowledgedEntry === undefined ||
          acknowledgedEntry.acceptedRevision.head.sessionId !==
            target.acceptedRevision.head.sessionId ||
          acknowledgedEntry.acceptedRevision.head.walEpoch !==
            target.acceptedRevision.head.walEpoch ||
          acknowledgedEntry.transition.to.head.seq > target.transition.to.head.seq
        )
          throw new AcceptedProjectHistoryIntegrityError("history-gap");
        await this.verifyAcknowledgedContent(
          acknowledgedEntry.acceptedRevision,
          acknowledgement,
          report,
          acknowledgedEntry,
        );
        const interval: FinalAcceptedHistoryWalEntryV3[] = this.sqliteStore
          .readTransitionInterval({
            sessionId: target.acceptedRevision.head.sessionId,
            walEpoch: target.acceptedRevision.head.walEpoch,
            afterSequence: acknowledgedEntry.acceptedRevision.head.seq,
            throughSequence: target.acceptedRevision.head.seq,
          })
          .map((snapshot) => snapshot.entry);
        const transitions = interval.map((row) => row.transition);
        const authority = {
          revision: 3 as const,
          cursor: {
            revision: 2 as const,
            attachmentId: acknowledgement.attachmentId,
            floor: acknowledgedEntry.transition.to,
            tail: target.transition.to,
            generation: acknowledgement.workspace.generation,
          },
          transitions: transitions as Extract<
            SourceCompleteAcceptedTransitionV3,
            { kind: "successor" }
          >[],
        };
        const canonical = decodeAcceptedWorkspaceAuthorityV3(
          encodeAcceptedWorkspaceAuthorityV3(authority),
        );
        return {
          kind: "loaded" as const,
          value: Object.freeze({
            acceptedRevision: accepted,
            acceptedAuthority: canonical,
          }),
          work: this.finishWork(report),
        };
      } catch (error) {
        return {
          kind: "held" as const,
          diagnostics: [integrityDiagnosticOf(error)] as const,
          work: this.finishWork(report),
        };
      }
    });
  }

  /**
   * The normalized publication a commit retains: a frozen view whose `nodes` and `material` are
   * read on first use from `walked`'s root over history's own links (`normalizedLinks`), each
   * sorted by id. Every node it reaches is a walked node or one the head held, and every
   * material history's copy.
   */
  private normalizedView(walked: WalkedNormalized): NormalizedProjectPublicationV2 {
    const { root } = walked;
    const links = this.normalizedLinks;
    let closure:
      | {
          readonly nodes: readonly NormalizedTreeNode[];
          readonly material: readonly NormalizedProjectMaterialV2[];
        }
      | undefined;
    const read = () => {
      if (closure !== undefined) return closure;
      const nodes: NormalizedTreeNode[] = [];
      const material = new Map<string, NormalizedProjectMaterialV2>();
      const pending = root === null ? [] : [root];
      for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
        nodes.push(node);
        if (node.kind === "leaf" && node.value.kind === "asset") continue;
        const linked = links.get(node);
        if (linked === undefined) throw new AcceptedProjectHistoryIntegrityError("missing-closure");
        if (Array.isArray(linked)) pending.push(...(linked as readonly NormalizedTreeNode[]));
        else {
          const item = linked as NormalizedProjectMaterialV2;
          if (!material.has(item.id)) material.set(item.id, item);
        }
      }
      const byId = (left: { readonly id: string }, right: { readonly id: string }) =>
        canonicalBytewiseCompare(left.id, right.id);
      closure = {
        nodes: Object.freeze(nodes.sort(byId)),
        material: Object.freeze([...material.values()].sort(byId)),
      };
      return closure;
    };
    return Object.freeze({
      revision: walked.revision,
      manifest: walked.manifest,
      get nodes() {
        return read().nodes;
      },
      get material() {
        return read().material;
      },
    });
  }

  /**
   * What installing `head` changes in the head's state, read before the COMMIT so that the
   * install after it only assigns. It touches only what the commit changed, however complete its
   * publication (`history.commit.install-visits`). A node id binds its whole subtree, so the nodes
   * the two trees share are whole subtrees, and the topmost shared ones are the same in both
   * trees: the walk down the head tree passes the nodes the predecessor's maps lack (added) and
   * stops at shared ones, and the walk down the predecessor tree passes the nodes it replaced
   * (removed) and stops at those same shared ones. Material is counted per head leaf naming it,
   * since equal content shares one id across paths, and goes at zero.
   */
  private planHeadInstall(
    predecessor: AcceptedProjectRevisionV3 | null,
    head: AcceptedProjectRevisionV3,
    walked: WalkedNormalized,
    staged: StagedNormalized,
    material: ProjectionMaterial,
  ): HeadInstall {
    let priorRoot: NormalizedTreeNode | null = null;
    if (predecessor !== null) {
      if (this.normalizedHead?.revisionId !== predecessor.normalizedProjectRevisionId)
        throw new AcceptedProjectHistoryIntegrityError("history-gap");
      priorRoot = this.normalizedHead.root;
    }
    const { shared } = walked;
    const refs = new Map<string, number>();
    const count = (node: NormalizedTreeNode, change: number): void => {
      const id = normalizedMaterialIdOf(node);
      if (id !== undefined)
        refs.set(id, (refs.get(id) ?? this.normalizedMaterialRefs.get(id) ?? 0) + change);
    };
    // The walk passed the nodes the predecessor's maps lack (added) and stopped at shared ones.
    let visits = walked.nodes.size + shared.size;
    const added: HeadInstall["added"][number][] = [];
    for (const id of walked.nodes.keys()) {
      const entry = staged.nodes.get(id);
      if (entry === undefined) throw new AcceptedProjectHistoryIntegrityError("missing-closure");
      added.push(entry);
      count(entry.node, 1);
    }
    const removed: string[] = [];
    const pendingRemoved = priorRoot === null ? [] : [priorRoot];
    for (let node = pendingRemoved.pop(); node !== undefined; node = pendingRemoved.pop()) {
      if (shared.has(node.id)) continue;
      visits += 1;
      removed.push(node.id);
      count(node, -1);
      if (node.kind === "branch")
        for (const child of node.children) {
          const found = this.normalizedNodes.get(child.nodeId);
          if (found === undefined)
            throw new AcceptedProjectHistoryIntegrityError("missing-closure");
          pendingRemoved.push(found);
        }
    }
    // Material the head lacks enters it, and material whose count drops to zero goes.
    let normalizedMaterialBytes = this.normalizedMaterialBytes;
    const materialCounts: HeadInstall["material"][number][] = [];
    for (const [id, after] of refs) {
      const held = this.normalizedMaterial.get(id);
      const entry = staged.material.get(id);
      if (held === undefined) {
        if (entry === undefined) throw new AcceptedProjectHistoryIntegrityError("missing-closure");
        normalizedMaterialBytes += NORMALIZED_MATERIAL_BYTE_LENGTHS.get(entry.item)!;
      } else if (after === 0)
        normalizedMaterialBytes -= NORMALIZED_MATERIAL_BYTE_LENGTHS.get(held)!;
      materialCounts.push({ id, refs: after, staged: entry });
    }
    const request = material.request;
    const removedPaths =
      request.kind === "successor" ? request.sourceDelta.mutations.map((row) => row.path) : [];
    visits += removedPaths.length + material.sourceHashes.size;
    return {
      normalizedHead: { revisionId: head.normalizedProjectRevisionId, root: walked.root },
      normalizedMaterialBytes,
      added,
      removed,
      material: materialCounts,
      removedPaths,
      sourceHashes: material.sourceHashes,
      // The head's hashes stay complete only when the predecessor's were.
      sourceHashHead:
        predecessor === null || this.sourceHashHead === predecessor.sourceManifestId
          ? head.sourceManifestId
          : undefined,
      visits,
    };
  }

  /** Installs a planned head: assignments only. */
  private installHead(plan: HeadInstall): void {
    for (const id of plan.removed) {
      this.normalizedNodes.delete(id);
      this.normalizedNodeAddresses.delete(id);
    }
    for (const { node, address } of plan.added) {
      this.normalizedNodes.set(node.id, node);
      this.normalizedNodeAddresses.set(node.id, address);
    }
    for (const { id, refs, staged } of plan.material) {
      if (refs === 0) {
        this.normalizedMaterialRefs.delete(id);
        this.normalizedMaterial.delete(id);
        this.normalizedMaterialAddresses.delete(id);
        continue;
      }
      this.normalizedMaterialRefs.set(id, refs);
      if (staged === undefined) continue;
      this.normalizedMaterial.set(id, staged.item);
      this.normalizedMaterialAddresses.set(id, staged.address);
    }
    this.normalizedHead = plan.normalizedHead;
    this.normalizedMaterialBytes = plan.normalizedMaterialBytes;
    for (const path of plan.removedPaths) this.headSourceHashes.delete(path);
    for (const [path, hash] of plan.sourceHashes) this.headSourceHashes.set(path, hash);
    this.sourceHashHead = plan.sourceHashHead;
    workCount("history.commit.install-visits", plan.visits);
  }

  /** Empties the head's normalized state: no tree is installed. */
  private clearNormalizedHead(): void {
    this.normalizedNodes.clear();
    this.normalizedNodeAddresses.clear();
    this.normalizedMaterial.clear();
    this.normalizedMaterialAddresses.clear();
    this.normalizedMaterialRefs.clear();
    this.normalizedHead = null;
    this.normalizedMaterialBytes = 0;
  }

  /**
   * The content hash of a leaf of `tree`: the one `known` or the head holds for its path and
   * content, or else the hash of the leaf's bytes in `tree`, which are that content. A computed
   * hash is kept for this function's calls only. The tree's files are indexed by path once, on
   * the first hash computed.
   */
  private sourceHashOf(
    tree: ProjectSourceTreeV1,
    known?: ReadonlyMap<string, SourceHash>,
  ): (leaf: { readonly path: string; readonly contentId: string }) => `b3:${string}` {
    let bytesByPath: Map<string, Uint8Array> | undefined;
    const computed = new Map<string, `b3:${string}`>();
    return (leaf) => {
      for (const held of [known?.get(leaf.path), this.headSourceHashes.get(leaf.path)])
        if (held?.contentId === leaf.contentId) return held.hash;
      const done = computed.get(leaf.contentId);
      if (done !== undefined) return done;
      bytesByPath ??= new Map(
        [...tree.source.files, ...(tree.source.dependencies ?? [])].map((file) => [
          file.path,
          file.bytes,
        ]),
      );
      const bytes = bytesByPath.get(leaf.path);
      if (bytes === undefined) throw new AcceptedProjectHistoryIntegrityError("missing-closure");
      workCount("history.source-hash-recomputed");
      const hash = sourceContentHashSync(bytes);
      computed.set(leaf.contentId, hash);
      return hash;
    };
  }

  private async verifyAcknowledgedContent(
    accepted: AcceptedProjectRevisionV3,
    acknowledgement: ProjectContentAcknowledgementV2,
    report: MutableWork,
    row: FinalAcceptedHistoryWalEntryV3,
  ): Promise<void> {
    const source = await this.sourceState(accepted.sourceManifestId, report, row);
    const assets = await this.assetState(accepted.projectAssetManifestId, report, row);
    await this.verifyAcknowledgedContentStates(source.tree, assets, acknowledgement, report);
  }
  private async verifyAcknowledgedContentStates(
    sourceTree: ProjectSourceTreeV1,
    assets: AssetState,
    acknowledgement: ProjectContentAcknowledgementV2,
    report: MutableWork,
    known?: ReadonlyMap<string, SourceHash>,
  ): Promise<void> {
    // The acknowledgement covers the authored workspace files; dependency files are not among them.
    if (
      acknowledgement.sources.length !== sourceTree.source.files.length ||
      acknowledgement.assets.length !== assets.manifest.assetCount
    ) {
      throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
    }
    const hashOf = this.sourceHashOf(sourceTree, known);
    for (const acknowledged of acknowledgement.sources) {
      const durable = lookupProjectSource(
        sourceTree,
        acknowledged.canonicalPath,
        this.sourceObserver(report),
      );
      if (durable === null) throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      if (
        acknowledged.canonicalPath !== durable.path ||
        acknowledged.contentHash !== hashOf(durable)
      ) {
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      }
    }
    for (const acknowledged of acknowledgement.assets) {
      const durable = assets.rowsByPath.get(acknowledged.path);
      if (durable === undefined)
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      report.assetManifestNodesRead += 1;
      if (
        acknowledged.path !== durable.path ||
        acknowledged.contentId !== durable.contentId ||
        acknowledged.byteLength !== durable.byteLength ||
        acknowledged.mimeType !== durable.mimeType
      ) {
        throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
      }
    }
  }
  private async verifyProjectedAcknowledgedContent(
    material: ProjectionMaterial,
    acknowledgement: ProjectContentAcknowledgementV2,
    report: MutableWork,
  ): Promise<void> {
    await this.verifyAcknowledgedContentStates(
      material.sourceTree,
      material.assetState,
      acknowledgement,
      report,
      material.sourceHashes,
    );
  }
  private requestMatchesCurrent(request: ProspectiveAcceptedOccurrenceRequestV2): boolean {
    if (request.kind === "opening") return this.current === null;
    return (
      this.current !== null &&
      request.from.acceptedRevisionId === this.current.acceptedRevisionId &&
      request.from.head.sessionId === this.current.head.sessionId &&
      request.from.head.walEpoch === this.current.head.walEpoch &&
      request.from.head.seq === this.current.head.seq &&
      request.from.head.projectId === this.current.head.projectId &&
      request.sourceDelta.fromSourceManifestId === this.current.sourceManifestId &&
      request.assetDelta.fromAssetManifestId === this.current.projectAssetManifestId
    );
  }

  private requireCurrentEndpoint(
    occurrence: Extract<ProspectiveAcceptedOccurrenceProjectionV2, { kind: "successor" }>,
  ): AcceptedProjectTransitionEndpointV2 {
    if (
      this.current === null ||
      occurrence.from.acceptedRevisionId !== this.current.acceptedRevisionId
    )
      throw new AcceptedProjectHistoryIntegrityError("history-gap");
    return {
      head: this.current.head,
      sourceManifestId: this.current.sourceManifestId,
      projectAssetManifestId: this.current.projectAssetManifestId,
      normalizedProjectRevisionId: this.current.normalizedProjectRevisionId,
      acceptedRevisionId: this.current.acceptedRevisionId,
    };
  }
  private async sourceState(
    manifestId: string,
    report: MutableWork,
    selectedEntry: FinalAcceptedHistoryWalEntryV3 | null = this.currentEntry,
  ): Promise<{
    readonly tree: ProjectSourceTreeV1;
    readonly addresses: SourceAddresses;
  }> {
    const found = this.sourceTrees.get(manifestId);
    if (found !== undefined) return found;
    await this.loadProjectionBasis(selectedEntry, report);
    const recovered = this.sourceTrees.get(manifestId);
    if (recovered !== undefined) return recovered;
    throw new AcceptedProjectHistoryIntegrityError("history-gap");
  }
  private async assetState(
    manifestId: string,
    report: MutableWork,
    selectedEntry: FinalAcceptedHistoryWalEntryV3 | null = this.currentEntry,
  ): Promise<AssetState> {
    const found = this.assetStates.get(manifestId);
    if (found !== undefined) return found;
    await this.loadProjectionBasis(selectedEntry, report);
    const recovered = this.assetStates.get(manifestId);
    if (recovered !== undefined) return recovered;
    throw new AcceptedProjectHistoryIntegrityError("history-gap");
  }
  private async loadProjectionBasis(
    row: FinalAcceptedHistoryWalEntryV3 | null,
    report: MutableWork,
  ): Promise<void> {
    if (row === null) {
      throw new AcceptedProjectHistoryIntegrityError("history-gap");
    }
    const closure = this.readRowClosure(row, report);
    await this.projectionFromRetainedClosure(row, closure.objectIds, report, closure.read);
  }
  /** The retained closure of `row`, read once: its object ids and a reader over them. */
  private readRowClosure(
    row: FinalAcceptedHistoryWalEntryV3,
    report: MutableWork,
  ): {
    readonly objectIds: readonly string[];
    readonly read: (objectId: string) => AcceptedHistoryObjectV1 | null;
  } {
    const closure = this.readClosure([row.recordObjectId]);
    mergeDurableWork(report, closure.work);
    if (closure.kind === "missing") {
      throw new AcceptedProjectHistoryIntegrityError(
        "missing-closure",
        this.missingDeliveryArtifact(row, closure.objects),
      );
    }
    return {
      objectIds: closure.objectIds,
      read: (objectId) => closure.objects.get(objectId) ?? this.readHistoryObject(objectId),
    };
  }
  private sourceObserver(report: MutableWork): ProjectSourceOperationObserverV1 {
    return (event) => {
      if (event.kind === "source-blob-hash") report.sourceBlobsHashed += 1;
      else if (event.kind === "source-blob-read") report.sourceBlobsRead += 1;
      else if (event.kind === "source-manifest-node-read") report.sourceManifestNodesRead += 1;
    };
  }
  private newWork(): MutableWork {
    const report = work();
    this.workBaselines.set(report, this.sqliteStore.workSnapshot());
    return report;
  }
  private finishWork(report: MutableWork): AcceptedProjectHistoryWorkReport {
    const initial = this.workBaselines.get(report)!;
    const current = this.sqliteStore.workSnapshot();
    const result = { ...report };
    result.nodesRead =
      current.objectsRead - initial.objectsRead + current.entriesRead - initial.entriesRead;
    result.nodesReused = current.objectsReused - initial.objectsReused;
    result.nodesWritten =
      current.objectsWritten -
      initial.objectsWritten +
      current.entriesWritten -
      initial.entriesWritten;
    result.bytesRead = current.bytesRead - initial.bytesRead;
    result.bytesWritten = current.bytesWritten - initial.bytesWritten;
    result.analysisPagesRead = current.analysisPagesRead - initial.analysisPagesRead;
    result.analysisPagesReused = current.analysisPagesReused - initial.analysisPagesReused;
    result.analysisPagesWritten = current.analysisPagesWritten - initial.analysisPagesWritten;
    return Object.freeze(result);
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private addressObject(input: AcceptedHistoryObjectInputV1): `aho1_b3:${string}` {
    return this.ownObject(input).objectId;
  }

  private ownObject(
    input: AcceptedHistoryObjectInputV1,
  ): ReturnType<typeof sqliteAcceptedHistoryObject> {
    const retained = this.ownedObjects.get(input);
    if (retained !== undefined) return retained;
    const reused = this.largeObjects.get(input);
    if (reused !== undefined) {
      this.ownedObjects.set(input, reused);
      return reused;
    }
    const object = sqliteAcceptedHistoryObject(input, this.objectDurableReferences.get(input));
    this.ownedObjects.set(input, object);
    this.largeObjects.remember(input, object, retainedSqliteAcceptedHistoryObjectPayload(object)!);
    return object;
  }

  private stageObject(input: AcceptedHistoryObjectInputV1): AcceptedHistoryObjectV1 {
    const sqlite = this.ownObject(input);
    const decoded = ownedSqliteAcceptedHistoryObjectValue(sqlite);
    if (decoded === undefined) {
      throw new AcceptedProjectHistoryIntegrityError("corrupt-closure");
    }
    const existing = this.stagedObjects.get(sqlite.objectId);
    if (existing !== undefined && existing !== sqlite && !sameBytes(existing.bytes, sqlite.bytes)) {
      throw new AcceptedProjectHistoryIntegrityError("divergent-closure");
    }
    this.stagedObjects.set(sqlite.objectId, sqlite);
    return decoded;
  }

  private installDurableObject(object: DurableCanonicalObjectV1): DurableAdapterWorkV1 {
    const residentKey = `${object.family}\0${object.id}`;
    // A recent commit wrote it or a load verified it: storage holds it, so the COMMIT neither
    // inserts nor compares it. A key that fell out of the generations is compared again.
    if (this.verifiedCommittedDurableObjects.has(residentKey)) {
      workCount("history.committed-ids.durable.skipped");
      return durableInstallWork(object, "reused", 0);
    }
    if (!this.stagedDurableObjects.has(residentKey)) {
      // The store verified its resident copy of this id when it entered; the same bytes are that
      // object, so they need no second admission.
      const resident = this.sqliteStore.compareResidentDurableObject(object);
      if (resident === "different") {
        throw new DurableObjectIntegrityError("divergent", object.family, object.id);
      }
      if (resident === "equal") {
        this.verifiedCommittedDurableObjects.add(residentKey);
        return durableInstallWork(object, "reused", object.bytes.byteLength);
      }
    }
    const canonical =
      object.family === "artifact-piece"
        ? stageVerifiedArtifactPiece({ ...object, family: "artifact-piece" })
        : admitDurableCanonicalObjectForStaging(object);
    const key = `${canonical.family}\0${canonical.id}`;
    const staged = this.stagedDurableObjects.get(key);
    if (staged !== undefined) {
      if (!sameBytes(staged.bytes, canonical.bytes)) {
        throw new DurableObjectIntegrityError("divergent", canonical.family, canonical.id);
      }
      return durableInstallWork(canonical, "reused", 0);
    }
    // An id the store holds no resident copy of is not read here: the acceptance transaction
    // inserts it when absent and otherwise requires the stored codec and bytes to equal it, so a
    // stored copy under other bytes refuses that commit.
    this.stagedDurableObjects.set(key, canonical);
    return durableInstallWork(canonical, "written", 0);
  }

  private loadDurableObject(
    family: DurableObjectFamily,
    id: string,
  ): { readonly object: DurableCanonicalObjectV1; readonly work: DurableAdapterWorkV1 } {
    const staged = this.stagedDurableObjects.get(`${family}\0${id}`);
    if (staged !== undefined) {
      return { object: staged, work: durableLoadWork(staged) };
    }
    const stored = this.readVerifiedDurable(family, id);
    if (stored === null) throw new DurableObjectIntegrityError("missing", family, id);
    if (stored.kind !== "durable-object") {
      throw new DurableObjectIntegrityError("corrupt", family, id);
    }
    this.verifiedCommittedDurableObjects.add(`${family}\0${id}`);
    return { object: stored.object, work: durableLoadWork(stored.object) };
  }

  /**
   * The stored payload of durable object `family`/`id`, not verified: the caller binds it to `id`
   * by hashing what it decodes.
   */
  private storedDurableBytes(family: DurableObjectFamily, id: string, report?: MutableWork) {
    const stored = this.sqliteStore.readObject({ namespace: family, objectId: id });
    if (stored === null) throw new DurableObjectIntegrityError("missing", family, id);
    if (stored.codec !== `${family}/1`)
      throw new DurableObjectIntegrityError("corrupt", family, id);
    if (report !== undefined) {
      report.nodesRead += 1;
      report.bytesRead += stored.bytes.byteLength;
    }
    return stored.bytes;
  }

  /**
   * A retained closure's durable copy of a hash-verified history object: present, under
   * its codec, with exactly the history object's bytes. It is not decoded here; ordinary durable
   * reads still admit it on first use.
   */
  private requireRetainedDurableObject(
    family: DurableObjectFamily,
    id: string,
    bytes: Uint8Array,
  ): void {
    const key = `${family}\0${id}`;
    const staged = this.stagedDurableObjects.get(key);
    if (staged !== undefined) {
      if (!sameBytes(staged.bytes, bytes))
        throw new DurableObjectIntegrityError("divergent", family, id);
      return;
    }
    if (!sameBytes(this.storedDurableBytes(family, id), bytes))
      throw new DurableObjectIntegrityError("divergent", family, id);
    this.verifiedCommittedDurableObjects.add(key);
  }

  /** Whether storage holds the history object: a remembered id, or one read back and verified. */
  private committedHistoryObject(id: string): boolean {
    if (this.verifiedCommittedObjects.has(id)) return true;
    if (this.readHistoryObject(id) === null) return false;
    workCount("history.committed-ids.objects.read-back");
    return true;
  }

  /**
   * Index a read object by the durable object it names, returning that id, so a commit whose
   * carriers this process never added (the first ones after a reopen) finds the head's trees. A
   * durable id names one object: its address binds its kind, its payload and, through its roots'
   * addresses, the whole subtree below it.
   */
  private rememberLoadedDurableAddress(object: AcceptedHistoryObjectV1): string | undefined {
    const reference =
      storedAcceptedHistoryDurableReference(object) ?? acceptedHistoryDurableReference(object);
    if (reference === null) return undefined;
    this.rememberDurableAddress(`${reference.family}\0${reference.id}`, object.objectId);
    return reference.id;
  }
  private rememberDurableAddress(key: string, address: string): void {
    if (this.durableAddresses.size >= MAX_DURABLE_ADDRESSES) this.durableAddresses.clear();
    this.durableAddresses.set(key, address);
  }
  private rememberArtifactPieceId(artifactId: string, pieceId: string): void {
    if (this.artifactPieceIds.size >= MAX_DURABLE_ADDRESSES) this.artifactPieceIds.clear();
    this.artifactPieceIds.set(artifactId, pieceId);
  }
  private rememberTreeBelow(address: string, below: readonly (string | undefined)[]): void {
    if (this.treeBelow.size >= MAX_DURABLE_ADDRESSES) this.treeBelow.clear();
    this.treeBelow.set(address, below);
  }

  /** Whether this attempt staged `id` or storage holds it; a retained root needs no other read. */
  private heldHistoryObject(id: string): boolean {
    return this.stagedObjects.has(id) || this.committedHistoryObject(id);
  }

  /**
   * The durable object `family`/`id`, read and decoded. A row that fails to decode or is not a
   * durable object leaves the verified ids for good, so no later commit trusts a row a read refused.
   */
  private readVerifiedDurable(family: DurableObjectFamily, id: string) {
    const key = `${family}\0${id}`;
    const refuse = () => {
      this.verifiedCommittedDurableObjects.delete(key);
      this.refusedDurableObjects.add(key);
      this.committedPublication = undefined;
    };
    try {
      const stored = this.sqliteStore.readVerifiedObject({
        namespace: family,
        objectId: id,
        codec: `${family}/1`,
      });
      if (stored !== null && stored.kind !== "durable-object") refuse();
      return stored;
    } catch (error) {
      refuse();
      throw error;
    }
  }

  /** Whether storage holds the durable object `family\0id`: remembered, or read back and verified. */
  private committedDurableObject(key: string): boolean {
    if (this.verifiedCommittedDurableObjects.has(key)) return true;
    const separator = key.indexOf("\0");
    const stored = this.readVerifiedDurable(
      key.slice(0, separator) as DurableObjectFamily,
      key.slice(separator + 1),
    );
    if (stored?.kind !== "durable-object") return false;
    workCount("history.committed-ids.durable.read-back");
    this.verifiedCommittedDurableObjects.add(key);
    return true;
  }

  /**
   * Check each edge of the staged rows once: every root they name is staged or stored, and each
   * durable copy they reference is. Rows storage held were not staged; their closure was proven
   * when they were committed.
   */
  private verifyProspectiveClosure(
    rows: readonly AcceptedHistoryObjectInputV1[],
    durableReferences: ReadonlyMap<string, string>,
  ):
    | { readonly kind: "verified"; readonly work: DurableAdapterWorkV1 }
    | {
        readonly kind: "missing";
        readonly objectId: string;
        readonly work: DurableAdapterWorkV1;
      } {
    workCount("history.commit.closure-rows", rows.length);
    for (const row of rows) {
      const id = this.addressObject(row);
      for (const root of row.roots) {
        if (!this.stagedObjects.has(root) && !this.committedHistoryObject(root))
          return { kind: "missing", objectId: root, work: durableOperationWork() };
      }
      const durableKey = durableReferences.get(id);
      if (
        durableKey !== undefined &&
        !this.stagedDurableObjects.has(durableKey) &&
        !this.committedDurableObject(durableKey)
      ) {
        return { kind: "missing", objectId: id, work: durableOperationWork() };
      }
    }
    return { kind: "verified", work: durableOperationWork() };
  }

  /**
   * Reads every object reachable from the roots, trusting their stored ids, except below a roster
   * or correspondence object: only the evidence verifier walks their part trees, and checks each
   * durable copy. An absent object is `missing`. The objects are returned so the caller does not
   * read them again.
   */
  /**
   * The delivery artifact an incomplete closure lacks, when the missing object is one: the
   * required ids the reached artifact objects do not pair. An interpreted unit is named first
   * Hashes only on this failure path.
   */
  private missingDeliveryArtifact(
    row: FinalAcceptedHistoryWalEntryV3,
    objects: ReadonlyMap<string, AcceptedHistoryObjectV1>,
  ): string | undefined {
    if (row.deliveryIntent === undefined) return undefined;
    let intent: ProjectDeliveryIntentV4;
    try {
      intent = expandedDeliveryIntent(
        row.deliveryIntent,
        [...objects.values()]
          .filter((object) => object.kind === "delivery-intent-chunk")
          .map(payloadOf),
      );
    } catch (error) {
      // A missing id-list chunk is itself what the closure lacks.
      if (error instanceof AcceptedProjectHistoryIntegrityError) return error.artifactId;
      throw error;
    }
    // The intent's ecosystem equals the prepared revision's (checked at commit).
    const ids = requiredArtifactIdsOf(intent.ecosystem, intent);
    const { missing } = pairRetainedArtifacts(
      ids,
      [...objects.values()].filter((object) => object.kind === "artifact"),
      payloadOf,
    );
    return missing.length === 0 ? undefined : namedMissingArtifact(ids, missing);
  }

  private readClosure(rootIds: readonly string[]):
    | {
        readonly kind: "verified";
        readonly objectIds: readonly string[];
        readonly objects: ReadonlyMap<string, AcceptedHistoryObjectV1>;
        readonly work: DurableAdapterWorkV1;
      }
    | {
        readonly kind: "missing";
        readonly objectId: string;
        /** Every object the walk still reached; a missing object's subtree is unread. */
        readonly objects: ReadonlyMap<string, AcceptedHistoryObjectV1>;
        readonly work: DurableAdapterWorkV1;
      } {
    // One synchronous snapshot avoids a SQLite read transaction per object lookup.
    return this.sqliteStore.readTransaction(() => {
      const pending = [...rootIds];
      const visited = new Map<string, AcceptedHistoryObjectV1>();
      let missing: string | undefined;
      while (pending.length > 0) {
        const id = pending.pop()!;
        if (visited.has(id) || id === missing) continue;
        const object = this.readHistoryObject(id);
        if (object === null) {
          // Keep walking so a failure can name the missing artifact.
          missing ??= id;
          continue;
        }
        visited.set(id, object);
        if (PART_TREE_HOLDERS.has(object.kind)) this.rememberLoadedDurableAddress(object);
        if (this.verifyLoadedMaterial) {
          const durable = acceptedHistoryDurableReference(object);
          if (durable !== null)
            this.requireRetainedDurableObject(durable.family, durable.id, object.bytes);
        } else if (PART_TREE_HOLDERS.has(object.kind)) continue;
        pending.push(...object.roots);
      }
      if (missing !== undefined) {
        return {
          kind: "missing" as const,
          objectId: missing,
          objects: visited,
          work: durableOperationWork(),
        };
      }
      return {
        kind: "verified" as const,
        objectIds: Object.freeze([...visited.keys()].sort()),
        objects: visited,
        work: durableOperationWork(),
      };
    });
  }

  /** Drops the staged objects. Only `commit` stages, so the maps are empty between attempts. */
  private clearStaged(): void {
    this.stagedObjects.clear();
    this.stagedDurableObjects.clear();
  }

  private readHistoryObject(objectId: string) {
    try {
      const staged = this.stagedObjects.get(objectId);
      if (staged !== undefined) {
        const owned = ownedSqliteAcceptedHistoryObjectValue(staged);
        if (owned === undefined) {
          throw new AcceptedProjectHistoryIntegrityError("corrupt-closure");
        }
        return owned;
      }
      // Loads trust stored ids; only the evidence verifier admits reference targets here.
      let loaded: AcceptedHistoryObjectV1 | null;
      if (this.verifyLoadedMaterial) {
        const verified = this.sqliteStore.readVerifiedObject({
          namespace: "accepted-history-object",
          objectId,
          codec: "accepted-history-object/1",
        });
        loaded = verified?.kind === "accepted-history-object" ? verified.object : null;
      } else {
        loaded = this.sqliteStore.readStoredHistoryObject(objectId);
        // The read found the durable row its reference names under its codec and length: storage
        // holds it, so a commit neither reads it back nor stages it again, unless a decoding read
        // refused it.
        const durable = loaded === null ? undefined : storedAcceptedHistoryDurableReference(loaded);
        const key = durable === undefined ? undefined : `${durable.family}\0${durable.id}`;
        if (key !== undefined && !this.refusedDurableObjects.has(key))
          this.verifiedCommittedDurableObjects.add(key);
      }
      if (loaded === null) return null;
      this.verifiedCommittedObjects.add(objectId);
      return loaded;
    } catch (error) {
      if (error instanceof DurableObjectIntegrityError && error.reason === "missing") return null;
      if (error instanceof AcceptedProjectHistoryIntegrityError) throw error;
      throw new AcceptedProjectHistoryIntegrityError(reasonOf(error));
    }
  }

  async loadAnalysisSnapshot(
    selector: AcceptedProjectRevisionSelectorV2,
  ): Promise<AcceptedProjectAnalysisSnapshotLoadV2> {
    // The read is synchronous, so the work report counts only this load.
    const report = this.newWork();
    const stored = this.sqliteStore.readAnalysisSnapshot({
      ...selector,
      namespace: PROJECT_ANALYSIS_ENTRY_NAMESPACE_V2,
    });
    if (stored === null) return Object.freeze({ kind: "missing", work: this.finishWork(report) });
    try {
      if (stored.epoch !== PROJECT_ANALYSIS_SNAPSHOT_EPOCH_V2) {
        throw new TypeError(`analysis snapshot epoch ${stored.epoch} is not current`);
      }
      const snapshot = decodeProjectAnalysisSnapshotV2(stored);
      if (
        snapshot.acceptedRevisionId !== selector.acceptedRevisionId ||
        snapshot.acceptedRecordId !== selector.acceptedRecordId ||
        snapshot.derivationContextId !== stored.derivationContextId
      ) {
        throw new TypeError("analysis snapshot root names another accepted selector");
      }
      return Object.freeze({ kind: "loaded", snapshot, work: this.finishWork(report) });
    } catch (error) {
      return Object.freeze({
        kind: "rejected",
        reason: error instanceof Error ? error.message : "analysis snapshot is unreadable",
        work: this.finishWork(report),
      });
    }
  }

  async writeAnalysisSnapshot(snapshot: ProjectAnalysisSnapshotV2): Promise<"written" | "stale"> {
    const encoded = workTimed("history.analysis-snapshot.encode", () =>
      encodeProjectAnalysisSnapshotV2(snapshot, this.analysisSnapshotPages),
    );
    return this.sqliteStore.writeAnalysisSnapshot({
      acceptedRevisionId: snapshot.acceptedRevisionId,
      acceptedRecordId: snapshot.acceptedRecordId,
      derivationContextId: snapshot.derivationContextId,
      epoch: PROJECT_ANALYSIS_SNAPSHOT_EPOCH_V2,
      rootId: encoded.rootId,
      rootBytes: encoded.rootBytes,
      namespace: PROJECT_ANALYSIS_ENTRY_NAMESPACE_V2,
      codec: PROJECT_ANALYSIS_ENTRY_CODEC_V2,
      entries: encoded.entries,
    });
  }

  readDependencyDerivation(dependencyIdentity: string): AcceptedDependencyDerivationLoadV1 {
    const stored = this.sqliteStore.readDependencyDerivation(dependencyIdentity);
    if (stored === null) return Object.freeze({ kind: "missing" });
    return dependencyDerivationId(dependencyIdentity, stored.bytes) === stored.derivationId
      ? Object.freeze({ kind: "loaded", bytes: stored.bytes })
      : Object.freeze({ kind: "rejected" });
  }

  async writeDependencyDerivation(dependencyIdentity: string, bytes: Uint8Array): Promise<void> {
    this.sqliteStore.writeDependencyDerivation({
      dependencyIdentity,
      derivationId: dependencyDerivationId(dependencyIdentity, bytes),
      bytes,
    });
  }

  async writeCatalogRecords(rows: readonly CatalogRecordRowV1[]): Promise<void> {
    const parsed = new Map<string, CatalogRecordV1>();
    const stored: { readonly digest: string; readonly bytes: Uint8Array }[] = [];
    const encoder = new TextEncoder();
    for (const row of rows) {
      if (this.catalogRecords.has(row.digest) || parsed.has(row.digest)) continue;
      let record: CatalogRecordV1;
      try {
        if (catalogRecordDigestOfTextV1(row.text) !== row.digest) throw new TypeError();
        const valid = catalogRecordOfTextV1(row.text);
        if (valid === undefined) throw new TypeError();
        record = valid;
      } catch {
        throw new AcceptedProjectHistoryRecoveryError([inputDiagnostic()]);
      }
      parsed.set(row.digest, record);
      stored.push({ digest: row.digest, bytes: encoder.encode(row.text) });
    }
    if (stored.length > 0) {
      if (this.sqliteStore.annotations.viewSelection().mode === "historical")
        throw new HistoryMetadataError("historical-mode");
      this.sqliteStore.writeCatalogRecords(stored);
      for (const [digest, record] of parsed) this.catalogRecords.set(digest, record);
    }
  }

  readCatalogRecords(digests: readonly string[]): ReadonlyMap<string, CatalogRecordV1> {
    const records = new Map<string, CatalogRecordV1>();
    const missing: string[] = [];
    for (const digest of digests) {
      const record = this.catalogRecords.get(digest);
      if (record === undefined) missing.push(digest);
      else records.set(digest, record);
    }
    if (missing.length === 0) return records;
    const decoder = new TextDecoder();
    for (const [digest, bytes] of this.sqliteStore.readCatalogRecords(missing)) {
      const text = decoder.decode(bytes);
      if (catalogRecordDigestOfTextV1(text) !== digest)
        throw new AcceptedProjectHistoryRecoveryError([
          integrityDiagnostic("divergent-closure", digest),
        ]);
      let record: CatalogRecordV1;
      try {
        record = JSON.parse(text) as CatalogRecordV1;
      } catch {
        throw new AcceptedProjectHistoryRecoveryError([
          integrityDiagnostic("corrupt-closure", digest),
        ]);
      }
      this.catalogRecords.set(digest, record);
      records.set(digest, record);
    }
    return records;
  }

  retainedDependencyContentIds(
    sourceManifestId: string,
  ): ReadonlyMap<string, ProjectSourceContentId> | null {
    const tree = this.sourceTrees.get(sourceManifestId)?.tree;
    if (tree === undefined) return null;
    const ids = new Map<string, ProjectSourceContentId>();
    for (const node of tree.nodes)
      if (node.nodeKind === "leaf" && node.kind === "dependency")
        ids.set(node.path, node.contentId);
    return ids;
  }

  /**
   * After a delivery completes, or a commit without one: compress the rows its commits stored raw
   * and run a due WAL checkpoint, `WAL_CHECKPOINT_DELAY_MS` later. Past `serving`, so no COMMIT
   * on the visible path checkpoints, and after the browsers' revision fetches, which this thread
   * answers. zstd runs on the libuv pool; only the rows' rewrite and the checkpoint run here.
   * The rewrite is skipped while a commit waits between its phases (its delivery runs on this
   * thread); the checkpoint still runs then, as before. A failed step changes no committed
   * content: a row stays raw, frames stay in the WAL, and the next delivery, the cap, the
   * backstop or `close` takes them.
   */
  private scheduleIdleWrites(): void {
    try {
      if (
        this.checkpointTimer !== undefined ||
        (!this.sqliteStore.hasUncompressedRows() && !this.sqliteStore.walCheckpointDue())
      )
        return;
      const timer = setTimeout(() => {
        void this.sqliteStore
          .compressCommittedRows()
          .catch(() => [] as const)
          .then((rows) =>
            this.serialized(async () => {
              if (this.checkpointTimer !== timer) return;
              try {
                if (this.prospective === null) this.sqliteStore.writeCompressedRows(rows);
              } catch {}
              this.checkpointNow();
            }),
          );
      }, WAL_CHECKPOINT_DELAY_MS);
      (timer as { unref?: () => void }).unref?.();
      this.checkpointTimer = timer;
    } catch {}
  }

  /** The waiting WAL checkpoint, now. */
  private checkpointNow(): void {
    clearTimeout(this.checkpointTimer);
    this.checkpointTimer = undefined;
    try {
      this.sqliteStore.checkpointWal();
    } catch {}
  }

  syncCommitted(): Promise<void> {
    return this.sqliteStore.syncWal();
  }

  async close(): Promise<void> {
    // Closing the connection checkpoints the whole WAL.
    clearTimeout(this.checkpointTimer);
    this.checkpointTimer = undefined;
    this.committedPublication = undefined;
    try {
      this.clearStaged();
      this.sqliteStore.close();
    } finally {
      // Even a failed close leaves no retained material: a cache hit reads no row, so a closing
      // instance must never answer from it.
      this.loadedAcceptedMaterials.clear();
    }
  }
}

function mergeDurableWork(target: MutableWork, value: DurableAdapterWorkV1): void {
  target.nodesRead += value.nodesRead;
  target.nodesReused += value.nodesReused;
  target.nodesWritten += value.nodesWritten;
  target.styleObjectsRead += value.styleObjectsRead;
  target.styleObjectsWritten += value.styleObjectsWritten;
  target.bytesRead += value.bytesRead;
  target.bytesWritten += value.bytesWritten;
}
function reasonOf(error: unknown): AcceptedProjectHistoryIntegrityError["reason"] {
  if (error instanceof DurableOperationError) return reasonOf(error.reason);
  return error instanceof AcceptedProjectHistoryIntegrityError
    ? error.reason
    : error instanceof DurableObjectIntegrityError ||
        error instanceof SqliteAcceptedHistoryIntegrityError
      ? error.reason === "missing"
        ? "missing-closure"
        : error.reason === "divergent"
          ? "divergent-closure"
          : "corrupt-closure"
      : "corrupt-closure";
}
