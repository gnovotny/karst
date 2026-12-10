/** Pure values for project preparation. */

import type { AdmissionConfigurationV1 } from "@karst/nf-core";
import type { ShapeRowRule } from "@karst/db/shape/misfits";
import type { ShapeRename } from "@karst/db/shape/renames";
import type { ProjectAssetMimeV2 } from "@karst/nf-transform/project-asset-roster";

import type {
  AcceptedWorkspaceAuthorityV3,
  AuthoredSiteLineageWitnessId,
  AuthoredSiteRosterId,
  CanonicalProjectSourceDeltaV1,
  CertifiedSourceTargetV1,
  CompleteCanonicalProjectSourceV1,
} from "@karst/atlas";

import type {
  CompleteCanonicalProjectAssetsV1,
  FinalProjectHeadRefV2,
  ProjectContentAcknowledgementV2,
  WorkspaceRevisionRefV2,
} from "./project-preparation-foundation.js";
import type {
  AcceptedHistoryDiagnostic,
  AcceptedProjectHistoryWorkReport,
} from "./accepted-project-history/history.js";

export type DerivationContextId = `dc1_b3:${string}`;
export type AdmissionAssessmentId = `aa2_b3:${string}`;
export type ProspectiveAcceptedOccurrenceRequestId = `paor2_b3:${string}`;
export type PreparedRevisionId = `prep3_b3:${string}`;
export type AcceptedProjectRevisionIdV2 = `apr2_b3:${string}`;
export type AcceptedProjectRecordIdV3 = `aprr3_b3:${string}`;
export type AcceptedAdmissionProofIdV3 = `aap3_b3:${string}`;
export type ProjectDeliveryIntentIdV4 = `pdi4_b3:${string}`;

export const DERIVATION_AUTHORITY_KINDS_V1 = Object.freeze([
  "parser-compiler",
  "catalog-contracts",
  "import-resolution",
  "correspondence-impact",
  "claim-extraction",
  "authority-input-derivation",
  "preparation-algorithm",
] as const);
export type DerivationAuthorityKindV1 = (typeof DERIVATION_AUTHORITY_KINDS_V1)[number];

export interface DerivationAuthorityV1<
  K extends DerivationAuthorityKindV1 = DerivationAuthorityKindV1,
> {
  readonly revision: 1;
  readonly kind: K;
  readonly authorityId: `da1_b3:${string}`;
  readonly components: readonly {
    readonly revision: 1;
    readonly name: string;
    readonly version: string;
    readonly contentId: `b3:${string}`;
    readonly bytes: Uint8Array;
  }[];
}

export interface ResolvedDerivationContextV1 {
  readonly admissionConfiguration: AdmissionConfigurationV1;
  readonly revision: 1;
  readonly id: DerivationContextId;
  readonly parserCompiler: DerivationAuthorityV1<"parser-compiler">;
  readonly catalogContracts: DerivationAuthorityV1<"catalog-contracts">;
  readonly importResolution: DerivationAuthorityV1<"import-resolution">;
  readonly correspondenceImpact: DerivationAuthorityV1<"correspondence-impact">;
  readonly claimExtraction: DerivationAuthorityV1<"claim-extraction">;
  readonly authorityInputDerivation: DerivationAuthorityV1<"authority-input-derivation">;
  readonly preparationAlgorithm: DerivationAuthorityV1<"preparation-algorithm">;
}

export interface AdmissionPolicyBasisV1 {
  readonly revision: 1;
  readonly gateRuleEpoch: string;
  readonly policyContextId: `b3:${string}`;
}

export interface AcceptedProjectRevisionSelectorV2 {
  readonly acceptedRevisionId: AcceptedProjectRevisionIdV2;
  readonly acceptedRecordId: AcceptedProjectRecordIdV3;
}

export interface ProjectSnapshotV3 {
  readonly revision: 3;
  readonly accepted: AcceptedProjectRevisionSelectorV2;
  readonly head: FinalProjectHeadRefV2;
  readonly derivationContextId: DerivationContextId;
}

export interface ProjectOpeningRequestV1 {
  readonly kind: "project-opening";
  readonly source: CompleteCanonicalProjectSourceV1;
  readonly assets: CompleteCanonicalProjectAssetsV1;
  readonly derivationContext: ResolvedDerivationContextV1;
}

export interface ProjectAssetRefV1 {
  readonly path: string;
  readonly contentId: `pa1_b3:${string}`;
  readonly byteLength: number;
  readonly mimeType: ProjectAssetMimeV2;
}

export interface ProjectAssetManifestV1 {
  readonly revision: 1;
  readonly manifestId: `pam1_b3:${string}`;
  readonly assetCount: number;
  readonly totalByteLength: number;
  readonly root: `pamr1_b3:${string}` | null;
}

export interface ProjectAssetTreeLeafV1 extends ProjectAssetRefV1 {
  readonly kind: "leaf";
  readonly id: `paml1_b3:${string}`;
}

export interface ProjectAssetTreeChildV1 {
  readonly firstPath: string;
  readonly lastPath: string;
  readonly assetCount: number;
  readonly totalByteLength: number;
  readonly nodeId: `paml1_b3:${string}` | `pamb1_b3:${string}`;
}

export interface ProjectAssetTreeBranchV1 {
  readonly kind: "branch";
  readonly id: `pamb1_b3:${string}`;
  readonly splitBit: number;
  readonly assetCount: number;
  readonly totalByteLength: number;
  readonly children: readonly ProjectAssetTreeChildV1[];
}

export interface CanonicalProjectAssetDeltaV1 {
  readonly revision: 1;
  readonly fromAssetManifestId: `pam1_b3:${string}`;
  readonly mutations: readonly {
    readonly path: string;
    readonly before: Omit<ProjectAssetRefV1, "path"> | null;
    /** A reference: history holds the bytes once, in the asset's `asset` object. */
    readonly after: Omit<ProjectAssetRefV1, "path"> | null;
  }[];
}

export interface NormalizedProjectRevisionRefV2 {
  readonly revision: 2;
  readonly normalizedProjectRevisionId: `npr2_b3:${string}`;
  readonly normalizationRevision: string;
  readonly identityCodecRevision: "normalized-project-persistent/3";
  readonly leafCount: number;
  readonly root: `nprr2_b3:${string}` | null;
}

export interface DerivedProjectManifestRefV2 extends NormalizedProjectRevisionRefV2 {
  readonly manifestId: `dm2_b3:${string}`;
}

export interface AcceptedOccurrenceEndpointV2 {
  readonly head: FinalProjectHeadRefV2;
  readonly acceptedRevisionId: AcceptedProjectRevisionIdV2;
}

export type ProspectiveAcceptedOccurrenceRequestV2 =
  | {
      readonly revision: 2;
      readonly kind: "opening";
      readonly requestId: ProspectiveAcceptedOccurrenceRequestId;
      readonly source: CompleteCanonicalProjectSourceV1;
      /** Every asset by reference, sorted by path; history holds the bytes in `asset` objects. */
      readonly assets: readonly ProjectAssetRefV1[];
      readonly normalizedProjectRevisionId: `npr2_b3:${string}`;
      readonly headProjectId: `npr2_b3:${string}`;
    }
  | {
      readonly revision: 2;
      readonly kind: "successor";
      readonly requestId: ProspectiveAcceptedOccurrenceRequestId;
      readonly from: AcceptedOccurrenceEndpointV2;
      readonly sourceDelta: CanonicalProjectSourceDeltaV1;
      readonly assetDelta: CanonicalProjectAssetDeltaV1;
      readonly normalizedProjectRevisionId: `npr2_b3:${string}`;
      readonly headProjectId: `npr2_b3:${string}`;
    };

export type ProspectiveAcceptedOccurrenceProjectionV2 = {
  readonly revision: 2;
  readonly requestId: ProspectiveAcceptedOccurrenceRequestId;
  readonly head: FinalProjectHeadRefV2;
  readonly acceptedRevisionId: AcceptedProjectRevisionIdV2;
  readonly sourceManifestId: `sm1_b3:${string}`;
  readonly projectAssetManifestId: `pam1_b3:${string}`;
  readonly normalizedProjectRevisionId: `npr2_b3:${string}`;
  readonly headProjectId: `npr2_b3:${string}`;
} & (
  | { readonly kind: "opening"; readonly from: null }
  | { readonly kind: "successor"; readonly from: AcceptedOccurrenceEndpointV2 }
);

export interface PreparedStyleBindingV1 {
  readonly epochId: `sae1_b3:${string}`;
  readonly acceptedAccumulatorId: `sca1_b3:${string}` | null;
  readonly candidateAdditions: readonly string[];
  readonly accumulatorReset:
    | "none"
    | "semantic-epoch"
    | "candidate-envelope-compaction"
    | "opening";
  readonly prospectiveAccumulatorId: `sca1_b3:${string}`;
  readonly styledProjectId: `sp3_b3:${string}`;
  readonly evidenceId: `se2_b3:${string}`;
  readonly compileInputId: `sci2_b3:${string}`;
  readonly artifactId: `b3:${string}`;
  readonly emittedAssetManifestId: `b3:${string}`;
  readonly safetyCertificateId: `b3:${string}`;
  readonly acceptedStyleStateId: `ass1_b3:${string}`;
}

export interface EcosystemCandidateIdentityV1 {
  readonly revision: 1;
  readonly ecosystemCandidateDigest: `b3:${string}`;
  readonly installedGraphIdentity: `b3:${string}`;
  readonly sortedRequestedSpecifiers: readonly string[];
  readonly baseClientLibraryHash: `b3:${string}`;
  readonly ecosystemModuleHash: `b3:${string}`;
  readonly ecosystemModuleUrl: string;
}

/**
 * What a project-change revision changed. `"dependency"` records a change of the accepted
 * dependency files (`package.json`, the lockfile, `.karst/vendor/`); its
 * source delta carries those files' rows. `"asset-change"` records one asset created or replaced;
 * its source delta is empty and its asset delta carries the one row.
 */
export type PreparedProjectChangeKindV3 = "source-change" | "dependency" | "asset-change";

export interface PreparedRevisionV3 {
  readonly admissionConfiguration: AdmissionConfigurationV1;
  readonly revision: 3;
  readonly preparedId: PreparedRevisionId;
  readonly derivationContextId: DerivationContextId;
  readonly input:
    | { readonly kind: "opening" }
    | {
        readonly kind: "project-change";
        readonly changeKind: PreparedProjectChangeKindV3;
        readonly changeId: `b3:${string}`;
      }
    | {
        readonly kind: "native-reconciliation";
        readonly candidateKeyId: `b3:${string}`;
        readonly evidenceId: `b3:${string}`;
      };
  readonly occurrenceRequest: ProspectiveAcceptedOccurrenceRequestV2;
  readonly normalizedProject: NormalizedProjectRevisionRefV2;
  readonly derivedManifest: DerivedProjectManifestRefV2;
  readonly correspondence:
    | { readonly kind: "opening" }
    | { readonly kind: "successor"; readonly correspondenceId: `pci1_b3:${string}` };
  readonly ecosystem?: EcosystemCandidateIdentityV1;
  readonly style?: PreparedStyleBindingV1;
  readonly semanticFacts: {
    readonly projectFactSnapshotId: `b3:${string}`;
    readonly changedSeedRoot: `b3:${string}`;
    readonly affectedClosureRoot: `b3:${string}`;
    readonly readSetRoot: `b3:${string}`;
    readonly impactReportId: `b3:${string}`;
    readonly diagnosticRoot: `b3:${string}`;
    readonly queryUseSiteRoot: `b3:${string}`;
    readonly routerActionUseSiteRoot: `b3:${string}`;
  };
}

export interface CanonicalAssessmentDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly repairId: string;
  readonly params: readonly { readonly key: string; readonly value: string }[];
}

type AdmissionAssessmentCommonV2 = {
  readonly revision: 2;
  readonly assessmentId: AdmissionAssessmentId;
  readonly preparedId: PreparedRevisionId;
  readonly occurrence: ProspectiveAcceptedOccurrenceProjectionV2;
  readonly policy: AdmissionPolicyBasisV1;
};

export type AdmissionAssessmentV2 =
  | (AdmissionAssessmentCommonV2 & {
      readonly outcome: "allow";
      readonly diagnostics: readonly CanonicalAssessmentDiagnosticV1[];
    })
  | (AdmissionAssessmentCommonV2 & {
      readonly outcome: "confirmation-required";
      readonly reasons: readonly [string, ...string[]];
      readonly diagnostics: readonly CanonicalAssessmentDiagnosticV1[];
    })
  | (AdmissionAssessmentCommonV2 & {
      readonly outcome: "refuse";
      readonly diagnostics: readonly [
        CanonicalAssessmentDiagnosticV1,
        ...CanonicalAssessmentDiagnosticV1[],
      ];
    });

export interface AcceptedAdmissionProofV3 {
  readonly revision: 3;
  readonly proofId: AcceptedAdmissionProofIdV3;
  readonly preparedRevisionId: PreparedRevisionId;
  readonly assessment: {
    readonly kind: "admission-assessment";
    readonly admissionAssessmentId: AdmissionAssessmentId;
  };
  readonly confirmationId?: string;
  /**
   * Person-confirmed rules over rows that do not fit the target's shape:
   * non-empty, sorted by misfit, one per misfit. Present only with `confirmationId`;
   * activation applies them.
   */
  readonly rowRules?: readonly ShapeRowRule[];
  /**
   * The transition's renames: declared by the agent, composed by a restore from the
   * records it crosses, or answered by the person; canonical and non-empty. Present only with
   * `confirmationId`; activation renames by them, and a later restore composes their inverse.
   */
  readonly renames?: readonly ShapeRename[];
}

export type ProjectContentSynchronizationIntentV2 =
  | {
      readonly kind: "install-required";
      readonly expectedWorkspaceRevision: WorkspaceRevisionRefV2 | null;
    }
  | {
      readonly kind: "already-synchronized";
      readonly acknowledgement: ProjectContentAcknowledgementV2;
    };

export interface ProjectDeliveryIntentV4 {
  readonly revision: 4;
  readonly intentId: ProjectDeliveryIntentIdV4;
  readonly head: FinalProjectHeadRefV2;
  readonly sourceManifestId: `sm1_b3:${string}`;
  readonly projectAssetManifestId: `pam1_b3:${string}`;
  readonly content: ProjectContentSynchronizationIntentV2;
  readonly normalizedProjectRevisionId: `npr2_b3:${string}`;
  readonly sourceTarget: CertifiedSourceTargetV1;
  readonly clientArtifactId: string;
  readonly serverArtifactId: string;
  readonly ecosystem?: EcosystemCandidateIdentityV1;
  readonly style?: {
    readonly acceptedStyleStateId: `ass1_b3:${string}`;
    readonly styleArtifactId: `b3:${string}`;
  };
  readonly browserShellRuntimeId: string;
  readonly servingContractId: string;
  /** Unique immutable source-map/source artifacts carried by accepted delivery. */
  readonly debugArtifactIds?: readonly `b3:${string}`[];
  /**
   * Interpreted NF records and units carried by accepted delivery.
   * The server image names its record by id only, so the accepted record references both records
   * and every unit they name; each is an `artifact` object under its own domain-separated id.
   */
  readonly interpreted?: ProjectDeliveryInterpretedV1;
  /**
   * The accepted server artifact's pieces (its canonical project module statements, assets,
   * owner rows and large byte fields), sorted and unique.
   * The artifact bytes name each by its content id; each is an `artifact` object under that id.
   */
  readonly serverPieceIds?: readonly `b3:${string}`[];
  /**
   * The installed-library partition modules the client's library link modules load,
   * sorted and unique. Each is an `artifact` object under its content id.
   */
  readonly libraryModuleIds?: readonly `b3:${string}`[];
  /** The publication checkpoint's immutable content-addressed pieces, sorted and unique. */
  readonly publicationPieceIds?: readonly `b3:${string}`[];
}

/** The interpreted closure of one accepted delivery. */
export interface ProjectDeliveryInterpretedV1 {
  /** `nfRecordIdOf` of the client NF record, or null without interpreted client code. */
  readonly clientRecordId: `b3:${string}` | null;
  /** `nfRecordIdOf` of the server NF record the server image names, or null. */
  readonly serverRecordId: `b3:${string}` | null;
  /** `nfUnitIdOf` of every unit both records name, sorted and unique. */
  readonly unitIds: readonly `b3:${string}`[];
  /** Content id of every host-binding part both records name, sorted and unique. */
  readonly partIds: readonly `b3:${string}`[];
}

/**
 * A delivery intent as accepted history stores it (the WAL entry carries it): its id and the
 * id-list chunks its root names. History expands it to the intent from the chunks it retains.
 */
export interface ProjectDeliveryIntentRootV4 {
  readonly intentId: ProjectDeliveryIntentIdV4;
  readonly chunkIds: readonly `b3:${string}`[];
}

/** Exact authored-site closure selected by an accepted schema-3 occurrence. */
export interface AcceptedAuthoredSiteRootsV1 {
  readonly rosterId: AuthoredSiteRosterId;
  readonly correspondenceId?: `pci1_b3:${string}`;
  readonly lineageWitnessIds: readonly AuthoredSiteLineageWitnessId[];
}

export interface AcceptedProjectRevisionV3 {
  readonly admissionConfiguration: AdmissionConfigurationV1;
  readonly revision: 3;
  readonly acceptedRevisionId: AcceptedProjectRevisionIdV2;
  readonly acceptedRecordId: AcceptedProjectRecordIdV3;
  readonly head: FinalProjectHeadRefV2;
  readonly sourceManifestId: `sm1_b3:${string}`;
  readonly projectAssetManifestId: `pam1_b3:${string}`;
  readonly derivedManifestId: `dm2_b3:${string}`;
  readonly normalizedProjectRevisionId: `npr2_b3:${string}`;
  readonly derivationAuthority: {
    readonly kind: "derivation-context";
    readonly derivationContextId: DerivationContextId;
  };
  readonly admission: AcceptedAdmissionProofV3;
  readonly authoredSites: AcceptedAuthoredSiteRootsV1;
  readonly ecosystem?: EcosystemCandidateIdentityV1;
  /** `artifactAuthorityId` of the accepted client owner: the linked client artifact's id. */
  readonly clientArtifactAuthorityId: `b3:${string}`;
  /** `artifactAuthorityId` of the accepted server owner: the content id of its artifact bytes. */
  readonly serverArtifactAuthorityId: `b3:${string}`;
  readonly styleRoot?: {
    readonly kind: "accepted-style-state";
    readonly acceptedStyleStateId: `ass1_b3:${string}`;
  };
  readonly deliveryIntentId?: ProjectDeliveryIntentIdV4;
}

/** The accepted client and server artifact authority ids, as the accepted record stores them. */
export type AcceptedArtifactAuthorityIdsV1 = Pick<
  AcceptedProjectRevisionV3,
  "clientArtifactAuthorityId" | "serverArtifactAuthorityId"
>;

export interface NativeAcceptedBasisSelectorV2 {
  readonly accepted: AcceptedProjectRevisionSelectorV2;
  readonly acknowledgement: ProjectContentAcknowledgementV2;
}

export interface LoadedNativeAcceptedBasisV2 {
  readonly acceptedRevision: AcceptedProjectRevisionV3;
  readonly acceptedAuthority: AcceptedWorkspaceAuthorityV3;
}

export type NativeAcceptedBasisLoadAttemptV2 =
  | {
      readonly kind: "loaded";
      readonly value: LoadedNativeAcceptedBasisV2;
      readonly work: AcceptedProjectHistoryWorkReport;
    }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [AcceptedHistoryDiagnostic, ...AcceptedHistoryDiagnostic[]];
      readonly work: AcceptedProjectHistoryWorkReport;
    };

export type ColdReason =
  | "project-opening"
  | "accepted-facts-missing"
  | "acknowledged-content-facts-missing"
  | "incremental-resolution-proof-missing"
  | "derivation-context-changed"
  | "observation-gap"
  | "style-compiler-frontier-missing"
  | "installed-checker-state-missing";

export type DerivationPhase =
  | "basis-validation"
  | "content-projection"
  | "parse"
  | "dependency-closure"
  | "normalization"
  | "correspondence-impact"
  | "use-sites"
  | "style-evidence"
  | "style-candidates"
  | "style-compile"
  | "prepared-revision";

export interface GateWorkReport {
  readonly policyFactRowsRead: number;
}

export const COLD_REASONS = Object.freeze<readonly ColdReason[]>([
  "project-opening",
  "accepted-facts-missing",
  "acknowledged-content-facts-missing",
  "incremental-resolution-proof-missing",
  "derivation-context-changed",
  "observation-gap",
  "style-compiler-frontier-missing",
  "installed-checker-state-missing",
]);
export const DERIVATION_PHASES = Object.freeze<readonly DerivationPhase[]>([
  "basis-validation",
  "content-projection",
  "parse",
  "dependency-closure",
  "normalization",
  "correspondence-impact",
  "use-sites",
  "style-evidence",
  "style-candidates",
  "style-compile",
  "prepared-revision",
]);
