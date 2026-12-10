/**
 * Cold style preparation.
 *
 * This package-private provider owns the history-sensitive accumulator law and
 * exact accepted-frontier reconstruction. The caller supplies the canonical
 * current style corpus; the provider never reads a workspace or invents a
 * second project-preparation path. Mutable compiler objects never cross this
 * interface.
 */
import { canonicalBytewiseCompare, hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import type {
  CandidateProvenance,
  NormFile,
  StyleDependencyEdge,
  StyleDependencySource,
  StyleInputTrustClass,
} from "@karst/nf-transform";

import {
  acceptedStyleStateV1,
  decodeAcceptedStyleStateV1,
  decodeFinalStyleArtifactV1,
  decodeFinalStyleCompileInputV2,
  decodeFinalStyleEvidenceV2,
  decodeFinalStyleSafetyCertificateV1,
  decodeStyleAccumulatorEpochV1,
  decodeStyleCandidateAccumulatorV1,
  decodeStyledProjectProjectionV3,
  encodeAcceptedStyleStateV1,
  encodeFinalStyleArtifactV1,
  encodeFinalStyleCompileInputV2,
  encodeFinalStyleEvidenceV2,
  encodeFinalStyleSafetyCertificateV1,
  encodeStyleAccumulatorEpochV1,
  encodeStyleCandidateAccumulatorV1,
  encodeStyledProjectProjectionV3,
  finalStyleCompileInputV2,
  isRetainedFinalStyleCanonicalValueV1,
  retainedFinalStyleCanonicalBytesV1,
  retainedStyleCandidateAccumulatorHasV1,
  styleAccumulatorEpochV1,
  styleCandidateAccumulatorV1,
  styledProjectProjectionV3,
  type AcceptedStyleStateV1,
  type CandidateDiscoveryMode,
  type FinalStyleArtifactV1,
  type FinalStyleCompileInputV2,
  type FinalStyleEvidenceV2,
  type FinalStyleSafetyCertificateV1,
  type StyleAssetMime,
  type RetainedFinalStyleObjectKindV1,
  type StyleAccumulatorEpochV1,
  type StyleCandidateAccumulatorV1,
  type StyledProjectProjectionV3,
} from "./final-style-codecs.js";
import { STYLE_GRAPH_LIMITS } from "./identity.js";
import type { OffTokenThemeV1 } from "./off-token-colors.js";

const UTF8 = new TextEncoder();

export const COLD_STYLE_LIMITS_ID = hashCanonicalId(
  "b3:",
  UTF8.encode(
    JSON.stringify({
      domain: "cold-style-limits-v1",
      limits: Object.entries(STYLE_GRAPH_LIMITS).sort(([left], [right]) =>
        left < right ? -1 : left > right ? 1 : 0,
      ),
    }),
  ),
) as `b3:${string}`;

export interface ColdStyleDiagnostic {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair: Readonly<{
    readonly id: string;
    readonly params: Readonly<Record<string, unknown>>;
  }>;
}

export interface ColdStyleSelectedAsset {
  readonly path: string;
  readonly contentId: `pa1_b3:${string}`;
  readonly byteLength: number;
  readonly mimeType: StyleAssetMime;
}

export interface ColdStyleFrozenAssetV1 {
  readonly logicalPath: string;
  readonly contentId: `pa1_b3:${string}`;
  readonly bytes: Uint8Array;
  readonly mimeType: StyleAssetMime;
  readonly trustClass: StyleInputTrustClass;
}

export interface ColdStyleRuntimeCorpusV1 {
  readonly admittedAuthorityId: `b3:${string}`;
  readonly sources: readonly StyleDependencySource[];
  /** Persistent path-addressed membership for selected stylesheet reset checks. */
  readonly selectedStyleSources: readonly Readonly<{ readonly path: string }>[];
  readonly bytes: Readonly<Record<string, Uint8Array>>;
  readonly edges: readonly StyleDependencyEdge[];
  /** Exact public package CSS specifier to captured physical logical path resolution. */
  readonly packageCssExports?: readonly Readonly<{
    readonly specifier: string;
    readonly logicalPath: string;
  }>[];
  readonly modules: readonly NormFile[];
  /** Exact addressed module replacements for a warm successor; absent on cold corpora. */
  readonly warmChangedModules?: readonly Readonly<{
    readonly path: string;
    readonly module: NormFile | null;
  }>[];
  readonly provenance: CandidateProvenance;
  readonly sourceSet: Readonly<{
    readonly documents: readonly Readonly<{
      readonly logicalPath: string;
      readonly kind: "project-module" | "scanner-document";
      readonly extension: string;
      readonly content: string;
    }>[];
    readonly sourceNone: boolean;
    readonly includeGlobs: readonly string[];
    readonly excludeGlobs: readonly string[];
    readonly inlineSafelist: readonly string[];
  }>;
  readonly scannerDocumentFacts: readonly Readonly<{
    readonly logicalPath: string;
    readonly extension: string;
    readonly contentId: `b3:${string}`;
    readonly byteLength: number;
  }>[];
  readonly catalogCandidates: readonly string[];
  readonly frozenAssets: readonly ColdStyleFrozenAssetV1[];
  /** Semantic color tokens of the selected theme (KST_OFF_TOKEN_COLOR); absent when it defines none. */
  readonly offTokenTheme?: OffTokenThemeV1;
}

export interface ColdStyleAuthorityV1 {
  readonly sourceSelectionId: `b3:${string}`;
  readonly catalogAuthorityId: `b3:${string}`;
  readonly scannerAuthorityId: `b3:${string}`;
  readonly harvesterAuthorityId: `b3:${string}`;
  readonly canonicalPrinterId: `b3:${string}`;
  readonly tailwindAuthorityId: `b3:${string}`;
  readonly lightningAuthorityId: `b3:${string}`;
  readonly toolchainAuthorityId: `b3:${string}`;
  readonly nativeBindingAuthorityId: `b3:${string}`;
  readonly resolverPolicyId: `b3:${string}`;
  readonly optimizerPolicyId: `b3:${string}`;
  readonly safetyPolicyId: `b3:${string}`;
  readonly limitsId: `b3:${string}`;
  readonly urlRewritePolicyId: `b3:${string}`;
}

/** Exact compilation-relevant projection derived from the cold facts. */
export interface ColdStyleCorpusV1 {
  readonly selectedCssGraphId: `b3:${string}`;
  readonly projectAssetGraphId: `b3:${string}`;
  readonly candidateDiscovery: CandidateDiscoveryMode;
  readonly catalogActive: boolean;
  readonly catalogCss?: "prebuilt" | "compiled";
  readonly warnings?: readonly ColdStyleDiagnostic[];
  readonly selectedAssets: readonly ColdStyleSelectedAsset[];
  readonly authority: ColdStyleAuthorityV1;
  /** Exact immutable resolved graph and candidate/evidence inputs. */
  readonly providerInput: ColdStyleRuntimeCorpusV1;
}

export interface ColdStyleDiscovery {
  readonly projectCandidates: readonly string[];
  /** Catalog candidates are compiled but never enter the project accumulator. */
  readonly catalogCandidates: readonly string[];
  readonly evidence: FinalStyleEvidenceV2;
  /** Runtime-owned exact-current facts used only by the warm successor path. */
  readonly retainedEvidence?: RetainedStyleEvidenceV1;
  /** KST_OFF_TOKEN_COLOR notes for the exact current sources; never part of style identity. */
  readonly warnings?: readonly ColdStyleDiagnostic[];
}

/** Opaque retained current-evidence token. Its facts remain owned by the pinned runtime. */
export interface RetainedStyleEvidenceV1 {
  readonly kind: "retained-style-evidence-v1";
  readonly evidenceStateId: `b3:${string}`;
  readonly evidenceId: `se2_b3:${string}`;
  readonly candidateDiscovery: CandidateDiscoveryMode;
}

export interface ColdStyleDiscoveryWork {
  readonly candidateSourceUnitsScanned: number;
  readonly styleEvidenceUnitsRecomputed: number;
  readonly retainedEvidenceUnitsReused?: number;
}

export type ColdStyleDiscoveryAttempt =
  | {
      readonly ok: true;
      readonly value: ColdStyleDiscovery;
      readonly work: ColdStyleDiscoveryWork;
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly [ColdStyleDiagnostic, ...ColdStyleDiagnostic[]];
      readonly work: ColdStyleDiscoveryWork;
      /**
       * Warm discovery only: this runtime holds no facts for the accepted evidence, which another
       * runtime retained (a library swap replaced the style owners). The successor prepares cold.
       */
      readonly evidenceUnavailable?: true;
    };

export interface ColdStyleCompileRequest {
  /**
   * `recovery`: the first compile from an accepted revision with no compiler in this process (a
   * restored one), a new compiler over the whole prospective accumulator.
   */
  readonly purpose:
    | "full-reset"
    | "authority-rebuild"
    | "accepted-rebuild"
    | "prospective-extension"
    | "recovery";
  readonly corpus: ColdStyleCorpusV1;
  readonly epoch: StyleAccumulatorEpochV1;
  readonly accumulator: StyleCandidateAccumulatorV1;
  readonly projection: StyledProjectProjectionV3;
  readonly compileInput: FinalStyleCompileInputV2;
  readonly projectCandidates: readonly string[];
  readonly catalogCandidates: readonly string[];
  /** Exact candidates submitted to compiler.build for this operation. */
  readonly submittedCandidates: readonly string[];
  /** Accepted reconstruction consumed by one prospective extension. */
  readonly basisFrontier?: ColdStyleCompilerFrontier;
  /**
   * `recovery`: the restored accepted revision. The new compiler builds its candidates first, so
   * additions that leave the Tailwind output and rule keys unchanged reuse its artifact.
   */
  readonly accepted?: AcceptedColdStyleMaterialV1;
}

export interface ColdStyleCompileWork {
  readonly tailwindBuilds: number;
  readonly tailwindCandidatesSubmitted: number;
  readonly tailwindCompilerRebuilds: number;
  readonly lightningPasses: number;
  readonly assetRewritePasses: number;
  readonly finalStyleInspections: number;
}

export type ColdStyleCompileAttempt =
  | {
      readonly ok: true;
      readonly artifact: FinalStyleArtifactV1;
      readonly safetyCertificate: FinalStyleSafetyCertificateV1;
      readonly warnings?: readonly ColdStyleDiagnostic[];
      readonly work: ColdStyleCompileWork;
      readonly frontier: ColdStyleCompilerFrontier;
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly [ColdStyleDiagnostic, ...ColdStyleDiagnostic[]];
      readonly work: ColdStyleCompileWork;
    };

export interface AcceptedColdStyleMaterialV1 {
  readonly warnings?: readonly ColdStyleDiagnostic[];
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly acceptedRecordId: `aprr3_b3:${string}`;
  readonly acceptedStyleState: AcceptedStyleStateV1;
  readonly epoch: StyleAccumulatorEpochV1;
  readonly accumulator: StyleCandidateAccumulatorV1;
  readonly projection: StyledProjectProjectionV3;
  readonly evidence: FinalStyleEvidenceV2;
  readonly compileInput: FinalStyleCompileInputV2;
  readonly artifact: FinalStyleArtifactV1;
  readonly safetyCertificate: FinalStyleSafetyCertificateV1;
}

export type ColdStylePreparationKind = "opening" | "ordinary-successor" | "portable-re-admission";

export interface ColdStylePrepareRequest {
  readonly kind: ColdStylePreparationKind;
  readonly normalizedProjectRevisionId: `npr2_b3:${string}`;
  /** Null means the exact current project selects no CSS. */
  readonly corpus: ColdStyleCorpusV1 | null;
  readonly accepted?: AcceptedColdStyleMaterialV1;
  /** A recovery's staged token, whose discovery serves a request naming its exact corpus object. */
  readonly stagedRecovery?: StagedColdStyleRecoveryV2;
  readonly chain?: StyleChainBasisV1;
}

/**
 * The previous step of a chained preparation: its bound settlement, the normalized revision it was
 * prepared for, and the source paths changed since it. A step of the same epoch continues its
 * discovery evidence and takes its compiler; the basis keeps both otherwise.
 */
export interface StyleChainBasisV1 {
  readonly basis: BoundColdStyleSettlementV2;
  readonly basisNormalizedProjectRevisionId: `npr2_b3:${string}`;
  readonly changedSourcePaths: readonly string[];
}

export interface ColdStyleWork {
  readonly candidateSourceUnitsScanned: number;
  readonly candidateAdditions: number;
  readonly styleAccumulatorReset: boolean;
  readonly tailwindBuilds: number;
  readonly tailwindCandidatesSubmitted: number;
  readonly tailwindCompilerRebuilds: number;
  readonly lightningPasses: number;
  readonly assetRewritePasses: number;
  readonly finalStyleInspections: number;
  readonly styleEvidenceUnitsRecomputed: number;
}

export interface ColdPreparedStyleBindingV1 {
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

/** Opaque identity carried privately until the preparer join binds a PreparedRevisionId. */
export interface ProspectiveColdStyleSettlementV1 {
  readonly settlementId: `b3:${string}`;
  readonly acceptedStyleStateId: `ass1_b3:${string}`;
  readonly accumulatorId: `sca1_b3:${string}`;
  readonly compileInputId: `sci2_b3:${string}`;
  readonly artifactId: `b3:${string}`;
}

export interface BoundColdStyleSettlementV2 extends ProspectiveColdStyleSettlementV1 {
  readonly preparedRevisionId: `prep3_b3:${string}`;
  readonly settlementBindingId: `b3:${string}`;
}

export type ColdStyleSettlementResult =
  | {
      readonly kind: "committed";
      readonly preparedRevisionId: `prep3_b3:${string}`;
      readonly acceptedRevisionId: `apr2_b3:${string}`;
    }
  | {
      readonly kind: "not-committed";
      readonly preparedRevisionId: `prep3_b3:${string}`;
    };

export type ColdStyleSettlementAttempt =
  | { readonly kind: "settled" | "already-settled" }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [ColdStyleDiagnostic, ...ColdStyleDiagnostic[]];
    };

export type ColdStyleSettlementBindingAttempt =
  | { readonly kind: "bound"; readonly value: BoundColdStyleSettlementV2 }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [ColdStyleDiagnostic, ...ColdStyleDiagnostic[]];
    };

export type ColdStyleSettlementDiscardAttempt =
  | { readonly kind: "discarded" | "already-discarded" }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [ColdStyleDiagnostic, ...ColdStyleDiagnostic[]];
    };

export interface PreparedColdStyleV1 {
  readonly binding: ColdPreparedStyleBindingV1;
  readonly material: Omit<AcceptedColdStyleMaterialV1, "acceptedRevisionId" | "acceptedRecordId">;
  readonly settlement: ProspectiveColdStyleSettlementV1;
}

export type PreparedColdStylePublicationObjectKindV1 =
  | "accepted-state"
  | "epoch"
  | "accumulator"
  | "styled-project"
  | "evidence"
  | "compile-input"
  | "artifact"
  | "safety-certificate";

export interface PreparedColdStylePublicationObjectV1 {
  readonly kind: PreparedColdStylePublicationObjectKindV1;
  readonly id: string;
  readonly bytes: Uint8Array;
  /** True only when the exact immutable object came from the accepted basis. */
  readonly reused: boolean;
}

export type ColdStylePreparationAttempt =
  | { readonly kind: "unselected"; readonly work: ColdStyleWork }
  | { readonly kind: "prepared"; readonly value: PreparedColdStyleV1; readonly work: ColdStyleWork }
  | { readonly kind: "cancelled"; readonly work: ColdStyleWork }
  | {
      readonly kind: "refused" | "held";
      readonly diagnostics: readonly [ColdStyleDiagnostic, ...ColdStyleDiagnostic[]];
      readonly work: ColdStyleWork;
    };

export type ColdStyleRecoveryAttempt =
  | {
      readonly kind: "recovered";
      readonly acceptedRevisionId: `apr2_b3:${string}`;
      readonly acceptedRecordId: `aprr3_b3:${string}`;
      readonly acceptedStyleStateId: `ass1_b3:${string}`;
      readonly work: ColdStyleWork;
    }
  | { readonly kind: "cancelled"; readonly work: ColdStyleWork }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [ColdStyleDiagnostic, ...ColdStyleDiagnostic[]];
      readonly work: ColdStyleWork;
    };

/** Opaque staged recovery, retained or discarded as one recovery transaction. */
export interface StagedColdStyleRecoveryV2 {
  readonly recoveryId: `b3:${string}`;
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly acceptedRecordId: `aprr3_b3:${string}`;
  readonly acceptedStyleStateId: `ass1_b3:${string}`;
}

export type ColdStyleStagedRecoveryAttempt =
  | {
      readonly kind: "recovered";
      readonly staged: StagedColdStyleRecoveryV2;
      readonly work: ColdStyleWork;
    }
  | Exclude<ColdStyleRecoveryAttempt, { readonly kind: "recovered" }>;

export type ColdStyleRecoverySettlementAttempt =
  | { readonly kind: "settled" | "already-settled" }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [ColdStyleDiagnostic, ...ColdStyleDiagnostic[]];
    };

export interface ColdStyleRecoveryRequest {
  readonly occurrence: Readonly<{
    readonly acceptedRevisionId: `apr2_b3:${string}`;
    readonly acceptedRecordId: `aprr3_b3:${string}`;
    readonly acceptedStyleStateId: `ass1_b3:${string}`;
  }>;
  /** Exact accepted CSS/dependency/asset view loaded with the named occurrence. */
  readonly corpus: ColdStyleCorpusV1;
}

export interface ColdStyleProvider {
  prepare(
    request: ColdStylePrepareRequest,
    signal: AbortSignal,
  ): Promise<ColdStylePreparationAttempt>;
  recover(
    request: ColdStyleRecoveryRequest,
    signal: AbortSignal,
  ): Promise<ColdStyleRecoveryAttempt>;
  stageRecovery(
    request: ColdStyleRecoveryRequest,
    signal: AbortSignal,
  ): Promise<ColdStyleStagedRecoveryAttempt>;
  settleRecovery(
    staged: readonly StagedColdStyleRecoveryV2[],
    result: "retain" | "discard",
  ): Promise<ColdStyleRecoverySettlementAttempt>;
  bindSettlement(
    settlement: ProspectiveColdStyleSettlementV1,
    preparedRevisionId: `prep3_b3:${string}`,
  ): ColdStyleSettlementBindingAttempt | Promise<ColdStyleSettlementBindingAttempt>;
  discardSettlement(
    settlement: ProspectiveColdStyleSettlementV1,
  ): Promise<ColdStyleSettlementDiscardAttempt>;
  settle(
    settlement: BoundColdStyleSettlementV2,
    result: ColdStyleSettlementResult,
  ): Promise<ColdStyleSettlementAttempt>;
}

export interface WarmStylePrepareRequest {
  readonly normalizedProjectRevisionId: `npr2_b3:${string}`;
  readonly corpus: ColdStyleCorpusV1 | null;
  readonly accepted: AcceptedColdStyleMaterialV1;
  readonly changedSourcePaths: readonly string[];
  readonly changedAssetPaths: readonly string[];
  /** Used when the successor resets the accumulator (`prepare`'s `chain`). */
  readonly chain?: StyleChainBasisV1;
}

export interface WarmStyleWork extends ColdStyleWork {
  readonly changedSelectedSourceUnits: number;
  readonly retainedEvidenceUnitsReused: number;
  readonly assetRewritePasses: number;
  readonly finalStyleInspections: number;
  readonly compilerMutationLocks: number;
  readonly acceptedFrontierReconstructions: number;
  readonly prospectiveFrontiersCreated: number;
}

export type WarmStylePreparationAttempt =
  | { readonly kind: "unselected" | "cancelled"; readonly work: WarmStyleWork }
  | { readonly kind: "prepared"; readonly value: PreparedColdStyleV1; readonly work: WarmStyleWork }
  | {
      readonly kind: "cold-required";
      readonly reason: "accepted-style-evidence-missing";
      readonly work: WarmStyleWork;
    }
  | {
      readonly kind: "refused" | "held";
      readonly diagnostics: readonly [ColdStyleDiagnostic, ...ColdStyleDiagnostic[]];
      readonly work: WarmStyleWork;
    };

export interface WarmStyleLifecycleWork {
  readonly settlementAttempts: number;
  readonly committedPromotions: number;
  readonly notCommittedDiscards: number;
  readonly abandonmentDiscards: number;
  readonly rejectedDiscards: number;
}

export interface IncrementalStyleProvider extends ColdStyleProvider {
  prepareWarm(
    request: WarmStylePrepareRequest,
    signal: AbortSignal,
  ): Promise<WarmStylePreparationAttempt>;
  lifecycleWork(
    settlement: ProspectiveColdStyleSettlementV1 | BoundColdStyleSettlementV2,
  ): WarmStyleLifecycleWork | undefined;
}

const COLD_STYLE_PREPARATION_OWNERS = new WeakMap<object, ColdStyleProvider>();
interface RetainedPreparedColdStylePublicationObjectV1 {
  readonly kind: PreparedColdStylePublicationObjectKindV1;
  readonly id: string;
  readonly value: object;
  readonly reused: boolean;
}
const COLD_STYLE_PUBLICATION_OBJECTS = new WeakMap<
  object,
  readonly RetainedPreparedColdStylePublicationObjectV1[]
>();

/** Exact prepared value emitted by this concrete cold style provider instance. */
export function isAuthenticColdStylePreparationV1(
  provider: ColdStyleProvider,
  value: PreparedColdStyleV1,
): boolean {
  return COLD_STYLE_PREPARATION_OWNERS.get(value) === provider;
}

/**
 * Exact canonical publication bytes retained by the provider that prepared this value.
 * Structurally similar caller objects have no publication authority.
 */
export function preparedColdStylePublicationObjectV1(
  value: PreparedColdStyleV1,
  index: number,
): PreparedColdStylePublicationObjectV1 {
  const objects = COLD_STYLE_PUBLICATION_OBJECTS.get(value);
  if (objects === undefined) {
    throw new TypeError("style publication requires authentic prepared material");
  }
  if (!Number.isSafeInteger(index) || index < 0 || index >= objects.length) {
    throw new RangeError("style publication object index is out of bounds");
  }
  const object = objects[index]!;
  const bytes = retainedFinalStyleCanonicalBytesV1(object.value, object.kind);
  if (bytes === undefined) {
    throw new TypeError(`prepared style ${object.kind} has no canonical byte authority`);
  }
  return Object.freeze({
    kind: object.kind,
    id: object.id,
    bytes,
    reused: object.reused,
  });
}

export type ColdStyleAcceptedLoadAttempt =
  | { readonly kind: "loaded"; readonly material: AcceptedColdStyleMaterialV1 }
  | {
      readonly kind: "held";
      readonly diagnostics: readonly [ColdStyleDiagnostic, ...ColdStyleDiagnostic[]];
    };

/** Opaque compiler resource known only to the concrete style runtime. */
export interface ColdStyleCompilerFrontier {
  readonly kind: "cold-style-compiler-frontier";
}

export interface ColdStyleProviderOptions {
  readonly discover: (
    corpus: ColdStyleCorpusV1,
    signal: AbortSignal,
  ) => Promise<ColdStyleDiscoveryAttempt>;
  readonly compile: (
    request: ColdStyleCompileRequest,
    signal: AbortSignal,
  ) => Promise<ColdStyleCompileAttempt>;
  readonly loadAccepted: (
    occurrence: ColdStyleRecoveryRequest["occurrence"],
    signal: AbortSignal,
  ) => Promise<ColdStyleAcceptedLoadAttempt>;
  readonly discardFrontier: (frontier: ColdStyleCompilerFrontier) => Promise<void> | void;
  readonly promoteFrontier: (
    frontier: ColdStyleCompilerFrontier,
    acceptedRevisionId: `apr2_b3:${string}`,
  ) => Promise<void> | void;
  /** Releases the accepted compiler frontier of a revision a recovery restores, if one is held. */
  readonly discardAcceptedFrontier: (
    acceptedRevisionId: `apr2_b3:${string}`,
  ) => Promise<void> | void;
}

export interface WarmStyleDiscoveryRequest {
  readonly corpus: ColdStyleCorpusV1;
  readonly acceptedEvidence: RetainedStyleEvidenceV1;
  readonly changedSourcePaths: readonly string[];
  /**
   * Answer every current project candidate, as a cold discovery of the corpus would, instead of
   * the changed modules' only. `evidenceUnavailable` when the evidence cannot serve that.
   */
  readonly complete?: true;
}

export interface WarmStyleCompileRequest extends ColdStyleCompileRequest {
  readonly purpose: "prospective-extension";
  readonly accepted: AcceptedColdStyleMaterialV1;
}

export interface WarmStyleCompileAttemptSuccess extends Extract<
  ColdStyleCompileAttempt,
  { readonly ok: true }
> {
  readonly warmWork: Readonly<{
    readonly compilerMutationLocks: number;
    readonly acceptedFrontierReconstructions: number;
  }>;
}

export type WarmStyleCompileAttempt =
  | WarmStyleCompileAttemptSuccess
  | (Extract<ColdStyleCompileAttempt, { readonly ok: false }> & {
      readonly warmWork: Readonly<{
        readonly compilerMutationLocks: number;
        readonly acceptedFrontierReconstructions: number;
      }>;
    });

export interface IncrementalStyleProviderOptions extends ColdStyleProviderOptions {
  readonly rekeyAcceptedFrontier: (
    fromAcceptedRevisionId: `apr2_b3:${string}`,
    toAcceptedRevisionId: `apr2_b3:${string}`,
    material: PreparedColdStyleV1["material"],
  ) => Promise<void> | void;
  readonly discoverWarm: (
    request: WarmStyleDiscoveryRequest,
    signal: AbortSignal,
  ) => Promise<ColdStyleDiscoveryAttempt>;
  readonly compileWarm: (
    request: WarmStyleCompileRequest,
    signal: AbortSignal,
  ) => Promise<WarmStyleCompileAttempt>;
}

const COLD_STYLE_PROVIDERS_V1 = new WeakSet<object>();
const COLD_STYLE_STAGED_RECOVERY_ATTEMPT_OWNERS_V1 = new WeakMap<object, ColdStyleProvider>();
const COLD_STYLE_STAGED_RECOVERY_TOKEN_OWNERS_V1 = new WeakMap<object, ColdStyleProvider>();

export function isAuthenticColdStyleProviderV1(provider: ColdStyleProvider): boolean {
  return COLD_STYLE_PROVIDERS_V1.has(provider);
}

export function isAuthenticColdStyleStagedRecoveryAttemptV1(
  provider: ColdStyleProvider,
  attempt: ColdStyleStagedRecoveryAttempt,
): boolean {
  return COLD_STYLE_STAGED_RECOVERY_ATTEMPT_OWNERS_V1.get(attempt) === provider;
}

export function isAuthenticColdStyleStagedRecoveryV1(
  provider: ColdStyleProvider,
  staged: StagedColdStyleRecoveryV2,
): boolean {
  return COLD_STYLE_STAGED_RECOVERY_TOKEN_OWNERS_V1.get(staged) === provider;
}

const EMPTY_WORK: ColdStyleWork = Object.freeze({
  candidateSourceUnitsScanned: 0,
  candidateAdditions: 0,
  styleAccumulatorReset: false,
  tailwindBuilds: 0,
  tailwindCandidatesSubmitted: 0,
  tailwindCompilerRebuilds: 0,
  lightningPasses: 0,
  assetRewritePasses: 0,
  finalStyleInspections: 0,
  styleEvidenceUnitsRecomputed: 0,
});

function work(input: Partial<ColdStyleWork> = {}): ColdStyleWork {
  const value = { ...EMPTY_WORK, ...input };
  for (const [key, count] of Object.entries(value)) {
    if (key === "styleAccumulatorReset") {
      if (typeof count !== "boolean") throw new TypeError("style work reset flag must be boolean");
    } else if (!Number.isSafeInteger(count) || (count as number) < 0) {
      throw new TypeError(`style work ${key} must be a nonnegative safe integer`);
    }
  }
  return Object.freeze(value);
}

function addWork(left: ColdStyleWork, right: ColdStyleWork): ColdStyleWork {
  return work({
    candidateSourceUnitsScanned:
      left.candidateSourceUnitsScanned + right.candidateSourceUnitsScanned,
    candidateAdditions: left.candidateAdditions + right.candidateAdditions,
    styleAccumulatorReset: left.styleAccumulatorReset || right.styleAccumulatorReset,
    tailwindBuilds: left.tailwindBuilds + right.tailwindBuilds,
    tailwindCandidatesSubmitted:
      left.tailwindCandidatesSubmitted + right.tailwindCandidatesSubmitted,
    tailwindCompilerRebuilds: left.tailwindCompilerRebuilds + right.tailwindCompilerRebuilds,
    lightningPasses: left.lightningPasses + right.lightningPasses,
    assetRewritePasses: left.assetRewritePasses + right.assetRewritePasses,
    finalStyleInspections: left.finalStyleInspections + right.finalStyleInspections,
    styleEvidenceUnitsRecomputed:
      left.styleEvidenceUnitsRecomputed + right.styleEvidenceUnitsRecomputed,
  });
}

const EMPTY_WARM_WORK: WarmStyleWork = Object.freeze({
  ...EMPTY_WORK,
  changedSelectedSourceUnits: 0,
  retainedEvidenceUnitsReused: 0,
  compilerMutationLocks: 0,
  acceptedFrontierReconstructions: 0,
  prospectiveFrontiersCreated: 0,
});

function warmWork(input: Partial<WarmStyleWork> = {}): WarmStyleWork {
  const value = { ...EMPTY_WARM_WORK, ...input };
  for (const [key, count] of Object.entries(value)) {
    if (key === "styleAccumulatorReset") {
      if (typeof count !== "boolean") throw new TypeError("warm style reset flag must be boolean");
    } else if (!Number.isSafeInteger(count) || (count as number) < 0) {
      throw new TypeError(`warm style work ${key} must be a nonnegative safe integer`);
    }
  }
  return Object.freeze(value);
}

function addWarmWork(left: WarmStyleWork, right: Partial<WarmStyleWork>): WarmStyleWork {
  const value = { ...EMPTY_WARM_WORK, ...right };
  return warmWork({
    candidateSourceUnitsScanned:
      left.candidateSourceUnitsScanned + value.candidateSourceUnitsScanned,
    candidateAdditions: left.candidateAdditions + value.candidateAdditions,
    styleAccumulatorReset: left.styleAccumulatorReset || value.styleAccumulatorReset,
    tailwindBuilds: left.tailwindBuilds + value.tailwindBuilds,
    tailwindCandidatesSubmitted:
      left.tailwindCandidatesSubmitted + value.tailwindCandidatesSubmitted,
    tailwindCompilerRebuilds: left.tailwindCompilerRebuilds + value.tailwindCompilerRebuilds,
    lightningPasses: left.lightningPasses + value.lightningPasses,
    styleEvidenceUnitsRecomputed:
      left.styleEvidenceUnitsRecomputed + value.styleEvidenceUnitsRecomputed,
    changedSelectedSourceUnits: left.changedSelectedSourceUnits + value.changedSelectedSourceUnits,
    retainedEvidenceUnitsReused:
      left.retainedEvidenceUnitsReused + value.retainedEvidenceUnitsReused,
    assetRewritePasses: left.assetRewritePasses + value.assetRewritePasses,
    finalStyleInspections: left.finalStyleInspections + value.finalStyleInspections,
    compilerMutationLocks: left.compilerMutationLocks + value.compilerMutationLocks,
    acceptedFrontierReconstructions:
      left.acceptedFrontierReconstructions + value.acceptedFrontierReconstructions,
    prospectiveFrontiersCreated:
      left.prospectiveFrontiersCreated + value.prospectiveFrontiersCreated,
  });
}

function warmAttemptFromCold(
  attempt: ColdStylePreparationAttempt,
  extra: Partial<WarmStyleWork> = {},
): WarmStylePreparationAttempt {
  const report = addWarmWork(addWarmWork(EMPTY_WARM_WORK, attempt.work), extra);
  if (attempt.kind === "prepared") return { kind: "prepared", value: attempt.value, work: report };
  if (attempt.kind === "refused" || attempt.kind === "held") {
    return { kind: attempt.kind, diagnostics: attempt.diagnostics, work: report };
  }
  return { kind: attempt.kind, work: report };
}

function diagnostic(
  code: string,
  fault: "user" | "system",
  message: string,
  id: string,
  params: Readonly<Record<string, unknown>> = {},
): ColdStyleDiagnostic {
  return Object.freeze({
    code,
    fault,
    message,
    repair: Object.freeze({ id, params: Object.freeze({ ...params }) }),
  });
}

function mismatch(component: string): ColdStyleDiagnostic {
  return diagnostic(
    "KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH",
    "system",
    `accepted style reconstruction disagrees with durable ${component}`,
    "report-system-fault",
    { component },
  );
}

function canonicalCandidates(values: readonly string[], label: string): readonly string[] {
  const valuesCopy = [...values];
  for (const value of valuesCopy) {
    if (typeof value !== "string" || value.length === 0) {
      throw new TypeError(`${label} contains an empty or non-text candidate`);
    }
  }
  return Object.freeze([...new Set(valuesCopy)].sort(canonicalBytewiseCompare));
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function cloneEpoch(value: StyleAccumulatorEpochV1): StyleAccumulatorEpochV1 {
  return decodeStyleAccumulatorEpochV1(encodeStyleAccumulatorEpochV1(value));
}
function cloneAccumulator(value: StyleCandidateAccumulatorV1): StyleCandidateAccumulatorV1 {
  return decodeStyleCandidateAccumulatorV1(encodeStyleCandidateAccumulatorV1(value));
}
function cloneProjection(value: StyledProjectProjectionV3): StyledProjectProjectionV3 {
  return decodeStyledProjectProjectionV3(encodeStyledProjectProjectionV3(value));
}
function cloneEvidence(value: FinalStyleEvidenceV2): FinalStyleEvidenceV2 {
  return decodeFinalStyleEvidenceV2(encodeFinalStyleEvidenceV2(value));
}
function cloneCompileInput(value: FinalStyleCompileInputV2): FinalStyleCompileInputV2 {
  return decodeFinalStyleCompileInputV2(encodeFinalStyleCompileInputV2(value));
}
function cloneArtifact(value: FinalStyleArtifactV1): FinalStyleArtifactV1 {
  return decodeFinalStyleArtifactV1(encodeFinalStyleArtifactV1(value));
}
function cloneSafety(value: FinalStyleSafetyCertificateV1): FinalStyleSafetyCertificateV1 {
  return decodeFinalStyleSafetyCertificateV1(encodeFinalStyleSafetyCertificateV1(value));
}
function cloneState(value: AcceptedStyleStateV1): AcceptedStyleStateV1 {
  return decodeAcceptedStyleStateV1(encodeAcceptedStyleStateV1(value));
}

function retainOrClone<T extends object>(
  kind: RetainedFinalStyleObjectKindV1,
  value: T,
  clone: (value: T) => T,
): T {
  return isRetainedFinalStyleCanonicalValueV1(value, kind) ? value : clone(value);
}

function canonicalAccepted(value: AcceptedColdStyleMaterialV1): AcceptedColdStyleMaterialV1 {
  const material = Object.freeze({
    acceptedRevisionId: value.acceptedRevisionId,
    acceptedRecordId: value.acceptedRecordId,
    // History-loaded material has none; its compiler warnings are in the safety certificate.
    ...(value.warnings === undefined ? {} : { warnings: value.warnings }),
    acceptedStyleState: retainOrClone("accepted-state", value.acceptedStyleState, cloneState),
    epoch: retainOrClone("epoch", value.epoch, cloneEpoch),
    accumulator: retainOrClone("accumulator", value.accumulator, cloneAccumulator),
    projection: retainOrClone("styled-project", value.projection, cloneProjection),
    evidence: retainOrClone("evidence", value.evidence, cloneEvidence),
    compileInput: retainOrClone("compile-input", value.compileInput, cloneCompileInput),
    artifact: retainOrClone("artifact", value.artifact, cloneArtifact),
    safetyCertificate: retainOrClone("safety-certificate", value.safetyCertificate, cloneSafety),
  });
  const state = material.acceptedStyleState;
  if (
    !isCanonicalId("apr2_b3:", value.acceptedRevisionId) ||
    !isCanonicalId("aprr3_b3:", value.acceptedRecordId) ||
    state.epochId !== material.epoch.epochId ||
    state.accumulatorId !== material.accumulator.accumulatorId ||
    material.accumulator.epochId !== material.epoch.epochId ||
    state.styledProjectId !== material.projection.styledProjectId ||
    material.projection.epochId !== material.epoch.epochId ||
    material.projection.accumulatorId !== material.accumulator.accumulatorId ||
    state.evidenceId !== material.evidence.evidenceId ||
    state.compileInputId !== material.compileInput.compileInputId ||
    material.compileInput.styledProjectId !== material.projection.styledProjectId ||
    material.compileInput.accumulatorId !== material.accumulator.accumulatorId ||
    state.artifactId !== material.artifact.artifactId ||
    state.emittedAssetManifestId !== material.artifact.emittedAssetManifestId ||
    state.safetyCertificateId !== material.safetyCertificate.certificateId ||
    material.safetyCertificate.compileInputId !== material.compileInput.compileInputId ||
    material.safetyCertificate.artifactId !== material.artifact.artifactId ||
    material.safetyCertificate.safetyPolicyId !== material.compileInput.safetyPolicyId
  )
    throw new TypeError("accepted style material has inconsistent cross-references");
  return material;
}

function canonicalCorpus(value: ColdStyleCorpusV1): ColdStyleCorpusV1 {
  const authority = value.authority;
  return Object.freeze({
    selectedCssGraphId: value.selectedCssGraphId,
    projectAssetGraphId: value.projectAssetGraphId,
    candidateDiscovery: value.candidateDiscovery,
    catalogActive: value.catalogActive,
    catalogCss: value.catalogCss ?? "prebuilt",
    warnings: value.warnings ?? [],
    selectedAssets: Object.freeze(value.selectedAssets.map((asset) => Object.freeze({ ...asset }))),
    authority: Object.freeze({
      sourceSelectionId: authority.sourceSelectionId,
      catalogAuthorityId: authority.catalogAuthorityId,
      scannerAuthorityId: authority.scannerAuthorityId,
      harvesterAuthorityId: authority.harvesterAuthorityId,
      canonicalPrinterId: authority.canonicalPrinterId,
      tailwindAuthorityId: authority.tailwindAuthorityId,
      lightningAuthorityId: authority.lightningAuthorityId,
      toolchainAuthorityId: authority.toolchainAuthorityId,
      nativeBindingAuthorityId: authority.nativeBindingAuthorityId,
      resolverPolicyId: authority.resolverPolicyId,
      optimizerPolicyId: authority.optimizerPolicyId,
      safetyPolicyId: authority.safetyPolicyId,
      limitsId: authority.limitsId,
      urlRewritePolicyId: authority.urlRewritePolicyId,
    }),
    providerInput: value.providerInput,
  });
}

export function styleEpochForCorpus(corpus: ColdStyleCorpusV1): StyleAccumulatorEpochV1 {
  const authority = corpus.authority;
  return styleAccumulatorEpochV1({
    revision: 1,
    selectedCssGraphId: corpus.selectedCssGraphId,
    candidateDiscovery: corpus.candidateDiscovery,
    sourceSelectionId: authority.sourceSelectionId,
    projectAssetGraphId: corpus.projectAssetGraphId,
    catalogAuthorityId: authority.catalogAuthorityId,
    scannerAuthorityId: authority.scannerAuthorityId,
    harvesterAuthorityId: authority.harvesterAuthorityId,
    canonicalPrinterId: authority.canonicalPrinterId,
    tailwindAuthorityId: authority.tailwindAuthorityId,
    lightningAuthorityId: authority.lightningAuthorityId,
    nativeBindingAuthorityId: authority.nativeBindingAuthorityId,
    resolverPolicyId: authority.resolverPolicyId,
    optimizerPolicyId: authority.optimizerPolicyId,
    safetyPolicyId: authority.safetyPolicyId,
    limitsId: authority.limitsId,
    accumulatorAlgorithm: "style-candidate-accumulator/1",
  });
}

/**
 * Equal epochs but for the catalog authority (catalog activation, catalog CSS mode), which no
 * candidate discovery output reads: one discovery's evidence serves the other's.
 */
function sameDiscoveryEpoch(left: StyleAccumulatorEpochV1, right: StyleAccumulatorEpochV1) {
  return (Object.keys(left) as (keyof StyleAccumulatorEpochV1)[]).every(
    (key) => key === "epochId" || key === "catalogAuthorityId" || left[key] === right[key],
  );
}

function projectionFor(
  corpus: ColdStyleCorpusV1,
  epoch: StyleAccumulatorEpochV1,
  accumulator: StyleCandidateAccumulatorV1,
): StyledProjectProjectionV3 {
  return styledProjectProjectionV3({
    revision: 3,
    epochId: epoch.epochId,
    selectedCssGraphId: corpus.selectedCssGraphId,
    candidateDiscovery: corpus.candidateDiscovery,
    selectedAssets: corpus.selectedAssets,
    accumulatorId: accumulator.accumulatorId,
  });
}

function sameSelectedAssets(
  left: readonly ColdStyleSelectedAsset[],
  right: readonly ColdStyleSelectedAsset[],
): boolean {
  return (
    left.length === right.length &&
    left.every((asset, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        asset.path === other.path &&
        asset.contentId === other.contentId &&
        asset.byteLength === other.byteLength &&
        asset.mimeType === other.mimeType
      );
    })
  );
}

function projectionForSuccessor(
  corpus: ColdStyleCorpusV1,
  epoch: StyleAccumulatorEpochV1,
  accumulator: StyleCandidateAccumulatorV1,
  accepted: AcceptedColdStyleMaterialV1 | undefined,
): StyledProjectProjectionV3 {
  if (
    accepted !== undefined &&
    epoch === accepted.epoch &&
    accumulator === accepted.accumulator &&
    accepted.projection.epochId === epoch.epochId &&
    accepted.projection.selectedCssGraphId === corpus.selectedCssGraphId &&
    accepted.projection.candidateDiscovery === corpus.candidateDiscovery &&
    sameSelectedAssets(accepted.projection.selectedAssets, corpus.selectedAssets)
  )
    return accepted.projection;
  return projectionFor(corpus, epoch, accumulator);
}

function compileInputFor(
  corpus: ColdStyleCorpusV1,
  projection: StyledProjectProjectionV3,
  accumulator: StyleCandidateAccumulatorV1,
): FinalStyleCompileInputV2 {
  const authority = corpus.authority;
  return finalStyleCompileInputV2({
    revision: 2,
    styledProjectId: projection.styledProjectId,
    accumulatorId: accumulator.accumulatorId,
    catalogAuthorityId: authority.catalogAuthorityId,
    toolchainAuthorityId: authority.toolchainAuthorityId,
    nativeBindingAuthorityId: authority.nativeBindingAuthorityId,
    resolverPolicyId: authority.resolverPolicyId,
    optimizerPolicyId: authority.optimizerPolicyId,
    safetyPolicyId: authority.safetyPolicyId,
  });
}

function compileInputForSuccessor(
  corpus: ColdStyleCorpusV1,
  projection: StyledProjectProjectionV3,
  accumulator: StyleCandidateAccumulatorV1,
  accepted: AcceptedColdStyleMaterialV1 | undefined,
): FinalStyleCompileInputV2 {
  const authority = corpus.authority;
  if (
    accepted !== undefined &&
    projection === accepted.projection &&
    accumulator === accepted.accumulator &&
    accepted.compileInput.styledProjectId === projection.styledProjectId &&
    accepted.compileInput.accumulatorId === accumulator.accumulatorId &&
    accepted.compileInput.catalogAuthorityId === authority.catalogAuthorityId &&
    accepted.compileInput.toolchainAuthorityId === authority.toolchainAuthorityId &&
    accepted.compileInput.nativeBindingAuthorityId === authority.nativeBindingAuthorityId &&
    accepted.compileInput.resolverPolicyId === authority.resolverPolicyId &&
    accepted.compileInput.optimizerPolicyId === authority.optimizerPolicyId &&
    accepted.compileInput.safetyPolicyId === authority.safetyPolicyId
  )
    return accepted.compileInput;
  return compileInputFor(corpus, projection, accumulator);
}

function stateFor(
  normalizedProjectRevisionId: `npr2_b3:${string}`,
  epoch: StyleAccumulatorEpochV1,
  accumulator: StyleCandidateAccumulatorV1,
  projection: StyledProjectProjectionV3,
  evidence: FinalStyleEvidenceV2,
  compileInput: FinalStyleCompileInputV2,
  artifact: FinalStyleArtifactV1,
  safety: FinalStyleSafetyCertificateV1,
): AcceptedStyleStateV1 {
  return acceptedStyleStateV1({
    revision: 1,
    normalizedProjectRevisionId,
    epochId: epoch.epochId,
    accumulatorId: accumulator.accumulatorId,
    styledProjectId: projection.styledProjectId,
    evidenceId: evidence.evidenceId,
    compileInputId: compileInput.compileInputId,
    artifactId: artifact.artifactId,
    emittedAssetManifestId: artifact.emittedAssetManifestId,
    safetyCertificateId: safety.certificateId,
  });
}

function exactCompileEqual(
  actual: ColdStyleCompileAttempt,
  expected: AcceptedColdStyleMaterialV1,
): boolean {
  return (
    actual.ok &&
    sameBytes(
      encodeFinalStyleArtifactV1(actual.artifact),
      encodeFinalStyleArtifactV1(expected.artifact),
    ) &&
    sameBytes(
      encodeFinalStyleSafetyCertificateV1(actual.safetyCertificate),
      encodeFinalStyleSafetyCertificateV1(expected.safetyCertificate),
    )
  );
}

function settlementFor(state: AcceptedStyleStateV1): ProspectiveColdStyleSettlementV1 {
  const fields = [
    state.acceptedStyleStateId,
    state.accumulatorId,
    state.compileInputId,
    state.artifactId,
    state.emittedAssetManifestId,
    state.safetyCertificateId,
  ];
  const settlementId = hashCanonicalId(
    "b3:",
    UTF8.encode(`cold-style-settlement-v1\0${fields.join("\0")}`),
  ) as `b3:${string}`;
  return Object.freeze({
    settlementId,
    acceptedStyleStateId: state.acceptedStyleStateId,
    accumulatorId: state.accumulatorId,
    compileInputId: state.compileInputId,
    artifactId: state.artifactId,
  });
}

function materialFingerprint(material: PreparedColdStyleV1["material"]): `b3:${string}` {
  const identities = [
    material.acceptedStyleState.acceptedStyleStateId,
    material.epoch.epochId,
    material.accumulator.accumulatorId,
    material.projection.styledProjectId,
    material.evidence.evidenceId,
    material.compileInput.compileInputId,
    material.artifact.artifactId,
    material.safetyCertificate.certificateId,
  ];
  return hashCanonicalId(
    "b3:",
    UTF8.encode(`cold-style-material-fingerprint-v2\0${identities.join("\0")}`),
  ) as `b3:${string}`;
}

function boundSettlementValue(
  settlement: ProspectiveColdStyleSettlementV1,
  preparedRevisionId: `prep3_b3:${string}`,
): BoundColdStyleSettlementV2 {
  if (!isCanonicalId("prep3_b3:", preparedRevisionId)) {
    throw new TypeError("cold style settlement requires a final PreparedRevisionId");
  }
  const settlementBindingId = hashCanonicalId(
    "b3:",
    UTF8.encode(
      `bound-cold-style-settlement-v2\0${preparedRevisionId}\0${settlement.settlementId}`,
    ),
  ) as `b3:${string}`;
  return Object.freeze({ ...settlement, preparedRevisionId, settlementBindingId });
}

function preparedValue(input: {
  readonly normalizedProjectRevisionId: `npr2_b3:${string}`;
  readonly accepted?: AcceptedColdStyleMaterialV1;
  readonly epoch: StyleAccumulatorEpochV1;
  readonly acceptedAccumulatorId: `sca1_b3:${string}` | null;
  readonly additions: readonly string[];
  readonly reset: ColdPreparedStyleBindingV1["accumulatorReset"];
  readonly accumulator: StyleCandidateAccumulatorV1;
  readonly projection: StyledProjectProjectionV3;
  readonly evidence: FinalStyleEvidenceV2;
  readonly compileInput: FinalStyleCompileInputV2;
  readonly artifact: FinalStyleArtifactV1;
  readonly safety: FinalStyleSafetyCertificateV1;
  readonly warnings?: readonly ColdStyleDiagnostic[];
}): PreparedColdStyleV1 {
  const state = stateFor(
    input.normalizedProjectRevisionId,
    input.epoch,
    input.accumulator,
    input.projection,
    input.evidence,
    input.compileInput,
    input.artifact,
    input.safety,
  );
  const binding: ColdPreparedStyleBindingV1 = Object.freeze({
    epochId: input.epoch.epochId,
    acceptedAccumulatorId: input.acceptedAccumulatorId,
    candidateAdditions: Object.freeze([...input.additions]),
    accumulatorReset: input.reset,
    prospectiveAccumulatorId: input.accumulator.accumulatorId,
    styledProjectId: input.projection.styledProjectId,
    evidenceId: input.evidence.evidenceId,
    compileInputId: input.compileInput.compileInputId,
    artifactId: input.artifact.artifactId,
    emittedAssetManifestId: input.artifact.emittedAssetManifestId,
    safetyCertificateId: input.safety.certificateId,
    acceptedStyleStateId: state.acceptedStyleStateId,
  });
  const material = Object.freeze({
    acceptedStyleState: state,
    epoch: input.epoch,
    accumulator: input.accumulator,
    projection: input.projection,
    evidence: input.evidence,
    compileInput: input.compileInput,
    artifact: input.artifact,
    safetyCertificate: input.safety,
    warnings: input.warnings ?? input.accepted?.warnings ?? [],
  });
  const prepared = Object.freeze({
    binding,
    material,
    settlement: settlementFor(state),
  });
  const publicationValues = [
    ["accepted-state", state.acceptedStyleStateId, state, input.accepted?.acceptedStyleState],
    ["epoch", input.epoch.epochId, input.epoch, input.accepted?.epoch],
    [
      "accumulator",
      input.accumulator.accumulatorId,
      input.accumulator,
      input.accepted?.accumulator,
    ],
    [
      "styled-project",
      input.projection.styledProjectId,
      input.projection,
      input.accepted?.projection,
    ],
    ["evidence", input.evidence.evidenceId, input.evidence, input.accepted?.evidence],
    [
      "compile-input",
      input.compileInput.compileInputId,
      input.compileInput,
      input.accepted?.compileInput,
    ],
    ["artifact", input.artifact.artifactId, input.artifact, input.accepted?.artifact],
    [
      "safety-certificate",
      input.safety.certificateId,
      input.safety,
      input.accepted?.safetyCertificate,
    ],
  ] as const;
  const publicationObjects = publicationValues.map(([kind, id, value, accepted]) =>
    Object.freeze({ kind, id, value, reused: value === accepted }),
  );
  COLD_STYLE_PUBLICATION_OBJECTS.set(prepared, Object.freeze(publicationObjects));
  return prepared;
}

function limitDiagnostic(
  actual: number,
  limit: number,
  axis: "candidate-count" | "candidate-bytes",
) {
  return diagnostic(
    "KST_STYLE_GRAPH_TOO_LARGE",
    "user",
    `exact current style candidates exceed the ${axis} envelope`,
    "reduce-style-input",
    { resource: axis, actual, limit },
  );
}

function withinEnvelope(
  candidates: readonly string[],
): { readonly ok: true } | { readonly ok: false; readonly diagnostic: ColdStyleDiagnostic } {
  const countLimit = STYLE_GRAPH_LIMITS.candidateCount;
  const byteLimit = STYLE_GRAPH_LIMITS.candidateBytes;
  if (candidates.length > countLimit) {
    return {
      ok: false,
      diagnostic: limitDiagnostic(candidates.length, countLimit, "candidate-count"),
    };
  }
  const bytes = candidates.reduce(
    (maximum, candidate) => Math.max(maximum, UTF8.encode(candidate).length),
    0,
  );
  if (bytes > byteLimit) {
    return { ok: false, diagnostic: limitDiagnostic(bytes, byteLimit, "candidate-bytes") };
  }
  return { ok: true };
}

/**
 * Accepted revisions whose style evidence a warm preparation may start from. The authoring style
 * bridge retains corpora for as many.
 */
export const RETAINED_ACCEPTED_EVIDENCE = 9;

export function createColdStyleProvider(
  options: ColdStyleProviderOptions | IncrementalStyleProviderOptions,
): IncrementalStyleProvider {
  interface FrontierEntry {
    readonly frontier: ColdStyleCompilerFrontier | null;
    readonly material: PreparedColdStyleV1["material"];
    readonly materialFingerprint: `b3:${string}`;
    readonly retainedEvidence?: RetainedStyleEvidenceV1;
    /** Set when this successor carries the basis compiler over by rekeying it. */
    readonly acceptedBasisRevisionId?: `apr2_b3:${string}`;
    /** A reset preparation's own compiler, which has built exactly its accumulator. */
    readonly ownCompiler?: true;
    readonly lifecycle: {
      settlementAttempts: number;
      committedPromotions: number;
      notCommittedDiscards: number;
      abandonmentDiscards: number;
      rejectedDiscards: number;
    };
    bound?: BoundColdStyleSettlementV2;
    settled?: ColdStyleSettlementResult;
    abandoned?: boolean;
    frontierDisposed?: boolean;
    terminallyRejected?: boolean;
    discardInFlight?: Promise<void>;
  }
  interface RecoveryEntry {
    readonly staged: StagedColdStyleRecoveryV2;
    readonly corpus: ColdStyleCorpusV1;
    readonly discovery: ColdStyleDiscovery;
    /** What the recovered revision reports: corpus, stored compiler and discovery warnings. */
    readonly warnings: readonly ColdStyleDiagnostic[];
    readonly certificateId: `b3:${string}`;
    readonly retainedEvidence?: RetainedStyleEvidenceV1;
    settled?: "retain" | "discard";
  }
  type SharedCompileResult =
    | { readonly kind: "cancelled" }
    | {
        readonly kind: "compiled";
        readonly attempt: ColdStyleCompileAttempt;
        /** Only the owner holds the frontier and reports the compile's work. */
        readonly owner: boolean;
      };
  interface SharedCompile {
    readonly controller: AbortController;
    readonly waiting: Set<{
      readonly deliver: (result: SharedCompileResult) => void;
      readonly fail: (error: unknown) => void;
    }>;
  }
  /**
   * Safety certificates a retained recovery served from history in this process, which no compiler
   * here produced since. A revision whose certificate is listed is restored: it has no compiler in
   * this process. A successor that changes no styles keeps the certificate, so it is restored too.
   * One entry per recovered certificate; edits add none.
   */
  const restoredCertificates = new Set<string>();
  const isCompilerless = (accepted: AcceptedColdStyleMaterialV1): boolean =>
    restoredCertificates.has(accepted.safetyCertificate.certificateId);
  const sharedCompiles = new Map<string, SharedCompile>();
  /**
   * The first compile from a restored revision: a new compiler over the whole prospective
   * accumulator, with no basis frontier and no check of the stored artifact (`accepted` in the
   * request: additions that change no output reuse it, as on the warm path). Preparations of the
   * same compile input share one compile. The first waiter it reaches owns the frontier and
   * reports the work; an abort ends only that waiter's wait, the compile is aborted once no waiter
   * is left, and a frontier no waiter receives is discarded.
   */
  const compileShared = (
    acceptedRevisionId: string,
    request: ColdStyleCompileRequest,
    signal: AbortSignal,
  ): Promise<SharedCompileResult> => {
    if (signal.aborted) return Promise.resolve({ kind: "cancelled" });
    const key = `${acceptedRevisionId}\0${request.compileInput.compileInputId}`;
    let shared = sharedCompiles.get(key);
    if (shared === undefined) {
      const created: SharedCompile = { controller: new AbortController(), waiting: new Set() };
      sharedCompiles.set(key, created);
      shared = created;
      const release = () => {
        if (sharedCompiles.get(key) === created) sharedCompiles.delete(key);
        const waiters = [...created.waiting];
        created.waiting.clear();
        return waiters;
      };
      // Started from a microtask, so a synchronous throw rejects the compile instead of leaving
      // an entry no result ever releases.
      void Promise.resolve()
        .then(() => options.compile(request, created.controller.signal))
        .then(
          async (attempt) => {
            const [owner, ...others] = release();
            owner?.deliver({ kind: "compiled", attempt, owner: true });
            for (const other of others) other.deliver({ kind: "compiled", attempt, owner: false });
            if (owner === undefined && attempt.ok) {
              try {
                await options.discardFrontier(attempt.frontier);
              } catch {
                // No preparation holds it; an unreleased compiler is only memory.
              }
            }
          },
          (error: unknown) => {
            for (const waiter of release()) waiter.fail(error);
          },
        );
    }
    const joined = shared;
    return new Promise((resolve, reject) => {
      const waiter = {
        deliver: (result: SharedCompileResult) => {
          signal.removeEventListener("abort", stop);
          resolve(result);
        },
        fail: (error: unknown) => {
          signal.removeEventListener("abort", stop);
          reject(error);
        },
      };
      const stop = () => {
        joined.waiting.delete(waiter);
        resolve({ kind: "cancelled" });
        if (joined.waiting.size === 0) {
          if (sharedCompiles.get(key) === joined) sharedCompiles.delete(key);
          joined.controller.abort();
        }
      };
      joined.waiting.add(waiter);
      signal.addEventListener("abort", stop, { once: true });
    });
  };
  const prospectiveEntries = new WeakMap<ProspectiveColdStyleSettlementV1, FrontierEntry>();
  const boundEntries = new WeakMap<BoundColdStyleSettlementV2, FrontierEntry>();
  const recoveryEntries = new WeakMap<StagedColdStyleRecoveryV2, RecoveryEntry>();
  // By accepted revision, oldest first, for the newest `RETAINED_ACCEPTED_EVIDENCE` revisions. A
  // warm request against an older revision answers `cold-required`. A recovered revision's entry
  // also keeps the warnings its history-loaded material lacks, for the warm path that rescans
  // nothing.
  const acceptedEvidence = new Map<
    string,
    Readonly<{
      readonly acceptedStyleStateId: `ass1_b3:${string}`;
      readonly value: RetainedStyleEvidenceV1;
      readonly warnings?: readonly ColdStyleDiagnostic[];
    }>
  >();
  const retainAcceptedEvidence = (
    acceptedRevisionId: string,
    acceptedStyleStateId: `ass1_b3:${string}`,
    value: RetainedStyleEvidenceV1,
    warnings?: readonly ColdStyleDiagnostic[],
  ): void => {
    acceptedEvidence.delete(acceptedRevisionId);
    acceptedEvidence.set(
      acceptedRevisionId,
      Object.freeze({
        acceptedStyleStateId,
        value,
        ...(warnings === undefined ? {} : { warnings }),
      }),
    );
    for (const oldest of acceptedEvidence.keys()) {
      if (acceptedEvidence.size <= RETAINED_ACCEPTED_EVIDENCE) break;
      acceptedEvidence.delete(oldest);
    }
  };
  /**
   * The warnings a successor that reuses the accepted output reports. History-loaded material
   * carries none: its recovery kept them with the revision's evidence, or they are the corpus's
   * and the compiler warnings the safety certificate stores (a cold successor adds its own
   * discovery's notes).
   */
  const acceptedWarnings = (
    accepted: AcceptedColdStyleMaterialV1,
    corpus: ColdStyleCorpusV1,
  ): readonly ColdStyleDiagnostic[] => {
    if (accepted.warnings !== undefined) return accepted.warnings;
    const retained = acceptedEvidence.get(accepted.acceptedRevisionId);
    if (
      retained?.warnings !== undefined &&
      retained.acceptedStyleStateId === accepted.acceptedStyleState.acceptedStyleStateId
    ) {
      return retained.warnings;
    }
    return [...(corpus.warnings ?? []), ...(accepted.safetyCertificate.warnings ?? [])];
  };
  // KST_OFF_TOKEN_COLOR notes describe the exact current sources, so they come from this preparation's
  // discovery; accepted material may carry the notes of the sources it was prepared from.
  const withSourceWarnings = (
    warnings: readonly ColdStyleDiagnostic[],
    discovery: ColdStyleDiscovery,
  ): readonly ColdStyleDiagnostic[] => [
    ...warnings.filter((row) => row.code !== "KST_OFF_TOKEN_COLOR"),
    ...(discovery.warnings ?? []),
  ];
  const discardProspective = async (
    entry: FrontierEntry,
    reason: "abandonment" | "not-committed" | "rejected",
  ): Promise<void> => {
    if (entry.abandoned === true) return;
    if (entry.frontier !== null && entry.frontierDisposed !== true) {
      if (entry.discardInFlight === undefined) {
        entry.discardInFlight = Promise.resolve().then(() =>
          options.discardFrontier(entry.frontier!),
        );
      }
      try {
        await entry.discardInFlight;
      } catch (error) {
        entry.discardInFlight = undefined;
        throw error;
      }
      entry.discardInFlight = undefined;
      entry.frontierDisposed = true;
    }
    // oxlint-disable-next-line eslint/no-extra-boolean-cast -- re-reads the flag after the await; TypeScript keeps the earlier narrowing
    if (Boolean(entry.abandoned)) return;
    if (reason === "abandonment") entry.lifecycle.abandonmentDiscards += 1;
    if (reason === "not-committed") entry.lifecycle.notCommittedDiscards += 1;
    if (reason === "rejected") entry.lifecycle.rejectedDiscards += 1;
    entry.abandoned = true;
  };
  const registerProspective = (
    settlement: ProspectiveColdStyleSettlementV1,
    entry: FrontierEntry,
  ): void => {
    prospectiveEntries.set(settlement, entry);
  };
  /**
   * The unsettled entry a chained step continues from: prepared by this provider for the named
   * normalized revision, with retained evidence, under the step's discovery epoch.
   */
  const chainBasisEntry = (
    chain: StyleChainBasisV1,
    epoch: StyleAccumulatorEpochV1,
  ): FrontierEntry | undefined => {
    const entry = boundEntries.get(chain.basis);
    return entry !== undefined &&
      entry.bound === chain.basis &&
      entry.settled === undefined &&
      entry.abandoned !== true &&
      entry.terminallyRejected !== true &&
      entry.retainedEvidence !== undefined &&
      sameDiscoveryEpoch(entry.material.epoch, epoch) &&
      entry.material.acceptedStyleState.normalizedProjectRevisionId ===
        chain.basisNormalizedProjectRevisionId
      ? entry
      : undefined;
  };
  type AcceptedBasis = { evidence: RetainedStyleEvidenceV1; changedSourcePaths: readonly string[] };
  let provider: IncrementalStyleProvider;
  const implementation: IncrementalStyleProvider & {
    prepare(
      request: ColdStylePrepareRequest,
      signal: AbortSignal,
      acceptedBasis?: AcceptedBasis,
    ): Promise<ColdStylePreparationAttempt>;
  } = {
    /**
     * `acceptedBasis` (internal): a reset successor of the accepted revision under its discovery
     * epoch (a first catalog import) continues that revision's retained evidence over the source
     * paths changed since it.
     */
    async prepare(request, signal, acceptedBasis?: AcceptedBasis) {
      let report = EMPTY_WORK;
      let ownedFrontier: ColdStyleCompilerFrontier | undefined;
      if (signal.aborted) return { kind: "cancelled", work: report };
      if (request.corpus === null) return { kind: "unselected", work: report };
      try {
        const corpus = canonicalCorpus(request.corpus);
        const accepted =
          request.accepted === undefined ? undefined : canonicalAccepted(request.accepted);
        if (request.kind === "ordinary-successor" && accepted === undefined) {
          return {
            kind: "held",
            diagnostics: [mismatch("accepted style state")],
            work: report,
          };
        }
        if (
          (request.kind === "opening" || request.kind === "portable-re-admission") &&
          accepted !== undefined
        ) {
          return {
            kind: "held",
            diagnostics: [mismatch("unexpected accepted accumulator")],
            work: report,
          };
        }
        const derivedEpoch = styleEpochForCorpus(corpus);
        if (corpus.authority.limitsId !== COLD_STYLE_LIMITS_ID) {
          throw new TypeError(
            "cold style limits authority does not match the selected limit roster",
          );
        }
        const staged =
          request.stagedRecovery === undefined
            ? undefined
            : recoveryEntries.get(request.stagedRecovery);
        const basis =
          request.chain === undefined ? undefined : chainBasisEntry(request.chain, derivedEpoch);
        const continued =
          basis !== undefined
            ? {
                evidence: basis.retainedEvidence!,
                changedSourcePaths: request.chain!.changedSourcePaths,
              }
            : acceptedBasis;
        let discovery: ColdStyleDiscoveryAttempt | undefined;
        if (continued !== undefined && "discoverWarm" in options) {
          // The basis's evidence plus the paths changed since it (and the corpus's own warm
          // overlay) answer what a cold discovery of this corpus answers. A refusal is never
          // final: the cold discovery below decides.
          const chained = await options.discoverWarm(
            {
              corpus,
              acceptedEvidence: continued.evidence,
              changedSourcePaths: [
                ...continued.changedSourcePaths,
                ...(corpus.providerInput.warmChangedModules ?? []).map((entry) => entry.path),
              ],
              complete: true,
            },
            signal,
          );
          if (chained.ok) {
            discovery = chained;
            workCount(
              basis !== undefined
                ? "style-engine.chain.discovery"
                : "style-engine.accepted.discovery",
            );
          }
        }
        discovery ??=
          staged !== undefined && staged.corpus === request.corpus
            ? {
                ok: true,
                value: staged.discovery,
                work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
              }
            : await options.discover(corpus, signal);
        report = addWork(
          report,
          work({
            candidateSourceUnitsScanned: discovery.work.candidateSourceUnitsScanned,
            styleEvidenceUnitsRecomputed: discovery.work.styleEvidenceUnitsRecomputed,
          }),
        );
        if (!discovery.ok) {
          return { kind: "refused", diagnostics: discovery.diagnostics, work: report };
        }
        const current = canonicalCandidates(
          discovery.value.projectCandidates,
          "project candidates",
        );
        const catalog = canonicalCandidates(
          discovery.value.catalogCandidates,
          "catalog candidates",
        );
        const discoveredEvidence = cloneEvidence(discovery.value.evidence);
        const evidence =
          accepted?.evidence.evidenceId === discoveredEvidence.evidenceId
            ? accepted.evidence
            : discoveredEvidence;
        if (signal.aborted) return { kind: "cancelled", work: report };

        const sameEpoch = accepted?.epoch.epochId === derivedEpoch.epochId;
        const epoch = sameEpoch ? accepted!.epoch : derivedEpoch;
        let reset: ColdPreparedStyleBindingV1["accumulatorReset"];
        let additions: readonly string[];
        let candidates: readonly string[];
        // SAE1 carries the component tool pins but has no aggregate toolchain or
        // URL-policy field. Their accepted compile/artifact identities close that
        // codec gap and still force a semantic reset before reinterpretation.
        const authorityReset =
          accepted !== undefined &&
          (accepted.compileInput.toolchainAuthorityId !== corpus.authority.toolchainAuthorityId ||
            accepted.artifact.urlRewritePolicyId !== corpus.authority.urlRewritePolicyId);
        if (request.kind === "opening" || request.kind === "portable-re-admission") {
          reset = "opening";
          additions = current;
          candidates = current;
        } else if (!sameEpoch || authorityReset) {
          reset = "semantic-epoch";
          additions = current;
          candidates = current;
        } else {
          const acceptedSet = new Set(accepted!.accumulator.candidates);
          additions = Object.freeze(current.filter((candidate) => !acceptedSet.has(candidate)));
          candidates = canonicalCandidates([...acceptedSet, ...current], "prospective candidates");
          reset = "none";
        }

        let envelope = withinEnvelope(candidates);
        if (!envelope.ok && reset === "none") {
          candidates = current;
          additions = current;
          reset = "candidate-envelope-compaction";
          envelope = withinEnvelope(candidates);
        }
        if (!envelope.ok) {
          return {
            kind: "refused",
            diagnostics: [envelope.diagnostic],
            work: addWork(report, work({ styleAccumulatorReset: reset !== "none" })),
          };
        }
        report = addWork(
          report,
          work({
            candidateAdditions: additions.length,
            styleAccumulatorReset: reset !== "none",
          }),
        );

        const accumulator =
          reset === "none" && additions.length === 0 && accepted !== undefined
            ? accepted.accumulator
            : styleCandidateAccumulatorV1({
                revision: 1,
                epochId: epoch.epochId,
                candidates,
              });
        const projection = projectionForSuccessor(corpus, epoch, accumulator, accepted);
        const compileInput = compileInputForSuccessor(corpus, projection, accumulator, accepted);
        const canReuse =
          reset === "none" &&
          additions.length === 0 &&
          accepted !== undefined &&
          accepted.projection.styledProjectId === projection.styledProjectId &&
          accepted.compileInput.compileInputId === compileInput.compileInputId &&
          accepted.artifact.urlRewritePolicyId === corpus.authority.urlRewritePolicyId;
        const sameCompilerContext =
          accepted !== undefined &&
          accepted.compileInput.toolchainAuthorityId === compileInput.toolchainAuthorityId &&
          accepted.artifact.urlRewritePolicyId === corpus.authority.urlRewritePolicyId;

        let artifact: FinalStyleArtifactV1;
        let safety: FinalStyleSafetyCertificateV1;
        let warnings =
          accepted === undefined ? (corpus.warnings ?? []) : acceptedWarnings(accepted, corpus);
        // A restored revision (or a recovery's own preparation) has no compiler in this process to
        // replay or extend; its first compile builds one over the whole prospective accumulator.
        const restored =
          accepted !== undefined && (staged !== undefined || isCompilerless(accepted));
        if (canReuse) {
          artifact = accepted!.artifact;
          safety = accepted!.safetyCertificate;
        } else {
          if (reset === "none" && accepted !== undefined && sameCompilerContext && !restored) {
            const acceptedReplay = await options.compile(
              {
                purpose: "accepted-rebuild",
                corpus,
                epoch: accepted.epoch,
                accumulator: accepted.accumulator,
                projection: accepted.projection,
                compileInput: accepted.compileInput,
                projectCandidates: accepted.accumulator.candidates,
                catalogCandidates: catalog,
                submittedCandidates: accepted.accumulator.candidates,
              },
              signal,
            );
            report = addWork(report, work(acceptedReplay.work));
            if (signal.aborted) {
              if (acceptedReplay.ok) await options.discardFrontier(acceptedReplay.frontier);
              return { kind: "cancelled", work: report };
            }
            if (!acceptedReplay.ok || !exactCompileEqual(acceptedReplay, accepted)) {
              if (acceptedReplay.ok) await options.discardFrontier(acceptedReplay.frontier);
              return { kind: "held", diagnostics: [mismatch("compiler output")], work: report };
            }
            ownedFrontier = acceptedReplay.frontier;
          }
          const fromRestored = reset === "none" && restored;
          const extend = sameCompilerContext && !restored;
          let submittedCandidates = reset === "none" && extend ? additions : candidates;
          // A reset step takes its chain basis's compiler when that compiler, built under this
          // epoch (catalog activation shapes its input), has built only candidates this step
          // keeps: building the rest gives what a new compiler gives.
          const basisCandidates = basis?.material.accumulator.candidates;
          let takesBasis = false;
          if (
            reset !== "none" &&
            basis?.material.epoch.epochId === derivedEpoch.epochId &&
            basis.ownCompiler === true &&
            basis.frontier !== null &&
            basis.frontierDisposed !== true &&
            basis.discardInFlight === undefined &&
            basis.material.compileInput.toolchainAuthorityId ===
              compileInput.toolchainAuthorityId &&
            basis.material.artifact.urlRewritePolicyId === corpus.authority.urlRewritePolicyId
          ) {
            const current = new Set(candidates);
            if (basisCandidates!.every((candidate) => current.has(candidate))) {
              const built = new Set(basisCandidates);
              submittedCandidates = candidates.filter((candidate) => !built.has(candidate));
              // The compiler moves here; the basis settles without it.
              basis.frontierDisposed = true;
              ownedFrontier = basis.frontier;
              takesBasis = true;
              workCount("style-engine.chain.compiler");
            }
          }
          const purpose: ColdStyleCompileRequest["purpose"] = takesBasis
            ? "prospective-extension"
            : reset !== "none"
              ? "full-reset"
              : fromRestored
                ? "recovery"
                : extend
                  ? "prospective-extension"
                  : "authority-rebuild";
          const compileRequest: ColdStyleCompileRequest = {
            purpose,
            corpus,
            epoch,
            accumulator,
            projection,
            compileInput,
            projectCandidates: candidates,
            catalogCandidates: catalog,
            submittedCandidates,
            ...(ownedFrontier === undefined ? {} : { basisFrontier: ownedFrontier }),
            ...(purpose === "recovery" ? { accepted: accepted! } : {}),
          };
          let compiled: ColdStyleCompileAttempt;
          // False for a preparation that joined another's restored compile: it neither holds the
          // compiler nor reports the compile's work.
          let owned = true;
          const given = ownedFrontier;
          if (fromRestored) {
            const shared = await compileShared(
              accepted!.acceptedRevisionId,
              compileRequest,
              signal,
            );
            if (shared.kind === "cancelled") return { kind: "cancelled", work: report };
            compiled = shared.attempt;
            owned = shared.owner;
          } else {
            compiled = await options.compile(compileRequest, signal);
          }
          ownedFrontier = undefined;
          // A compile that stopped before taking the frontier it was given leaves it registered:
          // release it (a no-op once taken).
          if (!compiled.ok && owned && given !== undefined) await options.discardFrontier(given);
          if (owned) report = addWork(report, work(compiled.work));
          if (signal.aborted) {
            if (compiled.ok && owned) await options.discardFrontier(compiled.frontier);
            return { kind: "cancelled", work: report };
          }
          if (!compiled.ok)
            return { kind: "refused", diagnostics: compiled.diagnostics, work: report };
          if (owned) ownedFrontier = compiled.frontier;
          // A codec-built value is frozen and carries its canonical bytes; only another is copied.
          artifact = retainOrClone("artifact", compiled.artifact, cloneArtifact);
          safety = retainOrClone("safety-certificate", compiled.safetyCertificate, cloneSafety);
          warnings = [...(corpus.warnings ?? []), ...(compiled.warnings ?? [])];
          if (
            artifact.urlRewritePolicyId !== corpus.authority.urlRewritePolicyId ||
            safety.compileInputId !== compileInput.compileInputId ||
            safety.artifactId !== artifact.artifactId ||
            safety.safetyPolicyId !== compileInput.safetyPolicyId
          ) {
            if (ownedFrontier !== undefined) await options.discardFrontier(ownedFrontier);
            ownedFrontier = undefined;
            return {
              kind: "held",
              diagnostics: [mismatch("compile cross-reference")],
              work: report,
            };
          }
        }

        warnings = withSourceWarnings(warnings, discovery.value);
        const value = preparedValue({
          normalizedProjectRevisionId: request.normalizedProjectRevisionId,
          ...(accepted === undefined ? {} : { accepted }),
          epoch,
          acceptedAccumulatorId: accepted?.accumulator.accumulatorId ?? null,
          additions,
          reset,
          accumulator,
          projection,
          evidence,
          compileInput,
          artifact,
          warnings,
          safety,
        });
        if (signal.aborted) {
          if (ownedFrontier !== undefined) await options.discardFrontier(ownedFrontier);
          return { kind: "cancelled", work: report };
        }
        registerProspective(value.settlement, {
          frontier: ownedFrontier ?? null,
          material: value.material,
          materialFingerprint: materialFingerprint(value.material),
          ...(discovery.value.retainedEvidence === undefined
            ? {}
            : { retainedEvidence: discovery.value.retainedEvidence }),
          ...(reset !== "none" && ownedFrontier !== undefined
            ? { ownCompiler: true as const }
            : {}),
          ...(canReuse && !restored && "rekeyAcceptedFrontier" in options
            ? { acceptedBasisRevisionId: accepted!.acceptedRevisionId }
            : {}),
          lifecycle: {
            settlementAttempts: 0,
            committedPromotions: 0,
            notCommittedDiscards: 0,
            abandonmentDiscards: 0,
            rejectedDiscards: 0,
          },
        });
        COLD_STYLE_PREPARATION_OWNERS.set(value, provider);
        ownedFrontier = undefined;
        return { kind: "prepared", value, work: report };
      } catch (error) {
        if (ownedFrontier !== undefined) {
          try {
            await options.discardFrontier(ownedFrontier);
          } catch {
            // The typed hold below remains authoritative when cleanup also fails.
          }
        }
        return {
          kind: "held",
          diagnostics: [
            diagnostic(
              "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              "system",
              error instanceof Error ? error.message : "cold style provider failed",
              "report-system-fault",
              { component: "cold-style-provider" },
            ),
          ],
          work: report,
        };
      }
    },

    async recover(request, signal) {
      const staged = await provider.stageRecovery(request, signal);
      if (staged.kind !== "recovered") return staged;
      const settled = await provider.settleRecovery([staged.staged], "retain");
      if (settled.kind === "held") {
        return { kind: "held", diagnostics: settled.diagnostics, work: staged.work };
      }
      return {
        kind: "recovered",
        acceptedRevisionId: staged.staged.acceptedRevisionId,
        acceptedRecordId: staged.staged.acceptedRecordId,
        acceptedStyleStateId: staged.staged.acceptedStyleStateId,
        work: staged.work,
      };
    },

    async stageRecovery(request: ColdStyleRecoveryRequest, signal: AbortSignal) {
      let report = EMPTY_WORK;
      if (signal.aborted) return { kind: "cancelled", work: report };
      try {
        const loaded = await options.loadAccepted(request.occurrence, signal);
        if (signal.aborted) return { kind: "cancelled", work: report };
        if (loaded.kind === "held") {
          return { kind: "held", diagnostics: loaded.diagnostics, work: report };
        }
        const material = canonicalAccepted(loaded.material);
        if (
          material.acceptedRevisionId !== request.occurrence.acceptedRevisionId ||
          material.acceptedRecordId !== request.occurrence.acceptedRecordId ||
          material.acceptedStyleState.acceptedStyleStateId !==
            request.occurrence.acceptedStyleStateId
        )
          return { kind: "held", diagnostics: [mismatch("accepted occurrence")], work: report };
        const corpus = canonicalCorpus(request.corpus);
        if (corpus.authority.limitsId !== COLD_STYLE_LIMITS_ID) {
          throw new TypeError(
            "cold style limits authority does not match the selected limit roster",
          );
        }
        const discovery = await options.discover(corpus, signal);
        report = addWork(report, work(discovery.work));
        if (signal.aborted) return { kind: "cancelled", work: report };
        if (!discovery.ok) {
          return { kind: "held", diagnostics: discovery.diagnostics, work: report };
        }
        const currentCandidates = canonicalCandidates(
          discovery.value.projectCandidates,
          "recovery project candidates",
        );
        const acceptedCandidates = new Set(material.accumulator.candidates);
        if (
          currentCandidates.some((candidate) => !acceptedCandidates.has(candidate)) ||
          !sameBytes(
            encodeFinalStyleEvidenceV2(discovery.value.evidence),
            encodeFinalStyleEvidenceV2(material.evidence),
          )
        ) {
          return { kind: "held", diagnostics: [mismatch("accepted current corpus")], work: report };
        }
        const epoch = styleEpochForCorpus(corpus);
        const projection = projectionFor(corpus, epoch, material.accumulator);
        const compileInput = compileInputFor(corpus, projection, material.accumulator);
        if (
          epoch.epochId !== material.epoch.epochId ||
          projection.styledProjectId !== material.projection.styledProjectId ||
          compileInput.compileInputId !== material.compileInput.compileInputId
        ) {
          return { kind: "held", diagnostics: [mismatch("accepted compile input")], work: report };
        }
        // The durable artifact and certificate (with its compiler warnings) are served as stored:
        // their codec ids, the cross-references `canonicalAccepted` checks and the compile input
        // re-derived above bind them to this corpus and accumulator. Recovery builds no compiler;
        // the first successor that changes styles builds one.
        if (material.artifact.urlRewritePolicyId !== corpus.authority.urlRewritePolicyId) {
          return { kind: "held", diagnostics: [mismatch("accepted artifact")], work: report };
        }
        const staged = Object.freeze({
          recoveryId: hashCanonicalId(
            "b3:",
            UTF8.encode(
              `staged-cold-style-recovery-v2\0${material.acceptedRevisionId}\0${material.acceptedRecordId}\0${material.acceptedStyleState.acceptedStyleStateId}`,
            ),
          ) as `b3:${string}`,
          acceptedRevisionId: material.acceptedRevisionId,
          acceptedRecordId: material.acceptedRecordId,
          acceptedStyleStateId: material.acceptedStyleState.acceptedStyleStateId,
        });
        recoveryEntries.set(staged, {
          staged,
          corpus: request.corpus,
          discovery: discovery.value,
          warnings: Object.freeze([
            ...(corpus.warnings ?? []),
            ...(material.safetyCertificate.warnings ?? []),
            ...(discovery.value.warnings ?? []),
          ]),
          certificateId: material.safetyCertificate.certificateId,
          ...(discovery.value.retainedEvidence === undefined
            ? {}
            : { retainedEvidence: discovery.value.retainedEvidence }),
        });
        return {
          kind: "recovered",
          staged,
          work: report,
        };
      } catch (error) {
        return {
          kind: "held",
          diagnostics: [
            diagnostic(
              "KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH",
              "system",
              error instanceof Error ? error.message : "accepted style material is invalid",
              "report-system-fault",
              { component: "cold-style-recovery" },
            ),
          ],
          work: report,
        };
      }
    },

    async settleRecovery(staged, result) {
      const entries: RecoveryEntry[] = [];
      const seen = new Set<StagedColdStyleRecoveryV2>();
      for (const value of staged) {
        const entry = recoveryEntries.get(value);
        if (entry === undefined || entry.staged !== value || seen.has(value)) {
          return { kind: "held", diagnostics: [mismatch("staged recovery")] };
        }
        seen.add(value);
        entries.push(entry);
      }
      if (entries.every((entry) => entry.settled === result)) return { kind: "already-settled" };
      if (entries.some((entry) => entry.settled !== undefined)) {
        return { kind: "held", diagnostics: [mismatch("recovery settlement result")] };
      }
      // A staged recovery holds no compiler, so a discard releases nothing. A retained one
      // restores its revision: a compiler this process built for it is released.
      if (result === "retain") {
        try {
          for (const entry of entries) {
            await options.discardAcceptedFrontier(entry.staged.acceptedRevisionId);
          }
        } catch (error) {
          return {
            kind: "held",
            diagnostics: [
              diagnostic(
                "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
                "system",
                error instanceof Error
                  ? error.message
                  : "accepted compiler frontier discard failed",
                "report-system-fault",
                { component: "cold-style-recovery", phase: "settlement" },
              ),
            ],
          };
        }
        for (const entry of entries) {
          restoredCertificates.add(entry.certificateId);
          if (entry.retainedEvidence !== undefined) {
            retainAcceptedEvidence(
              entry.staged.acceptedRevisionId,
              entry.staged.acceptedStyleStateId,
              entry.retainedEvidence,
              entry.warnings,
            );
          }
        }
      }
      for (const entry of entries) entry.settled = result;
      return { kind: "settled" };
    },

    bindSettlement(settlement, preparedRevisionId) {
      const entry = prospectiveEntries.get(settlement);
      if (entry === undefined) {
        return { kind: "held", diagnostics: [mismatch("private settlement entry")] };
      }
      const reject = async (
        failure: ColdStyleSettlementBindingAttempt & { readonly kind: "held" },
      ): Promise<ColdStyleSettlementBindingAttempt> => {
        entry.terminallyRejected = true;
        try {
          await discardProspective(entry, "rejected");
          return failure;
        } catch (error) {
          return {
            kind: "held",
            diagnostics: [
              diagnostic(
                "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
                "system",
                error instanceof Error ? error.message : "cold style settlement discard failed",
                "report-system-fault",
                { component: "cold-style-settlement", phase: "binding-discard" },
              ),
            ],
          };
        }
      };
      if (entry.terminallyRejected === true) {
        return reject({ kind: "held", diagnostics: [mismatch("discarded settlement entry")] });
      }
      try {
        if (entry.materialFingerprint !== materialFingerprint(entry.material)) {
          return reject({ kind: "held", diagnostics: [mismatch("private settlement material")] });
        }
      } catch {
        return reject({ kind: "held", diagnostics: [mismatch("private settlement material")] });
      }
      if (entry.abandoned === true) {
        return { kind: "held", diagnostics: [mismatch("discarded settlement entry")] };
      }
      if (entry.bound !== undefined) {
        if (entry.bound.preparedRevisionId !== preparedRevisionId) {
          return reject({ kind: "held", diagnostics: [mismatch("Prepared Revision settlement")] });
        }
        return { kind: "bound", value: entry.bound };
      }
      try {
        const bound = boundSettlementValue(settlement, preparedRevisionId);
        entry.bound = bound;
        boundEntries.set(bound, entry);
        return { kind: "bound", value: bound };
      } catch (error) {
        return reject({
          kind: "held",
          diagnostics: [
            diagnostic(
              "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              "system",
              error instanceof Error ? error.message : "cold style settlement binding failed",
              "report-system-fault",
              { component: "cold-style-settlement", phase: "binding" },
            ),
          ],
        });
      }
    },

    async discardSettlement(settlement) {
      const entry = prospectiveEntries.get(settlement);
      if (entry === undefined) {
        return { kind: "held", diagnostics: [mismatch("private settlement entry")] };
      }
      if (entry.abandoned === true) return { kind: "already-discarded" };
      if (entry.settled?.kind === "committed") {
        return { kind: "held", diagnostics: [mismatch("committed settlement abandonment")] };
      }
      if (entry.settled?.kind === "not-committed") return { kind: "already-discarded" };
      try {
        await discardProspective(
          entry,
          entry.terminallyRejected === true ? "rejected" : "abandonment",
        );
        return { kind: "discarded" };
      } catch (error) {
        return {
          kind: "held",
          diagnostics: [
            diagnostic(
              "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              "system",
              error instanceof Error ? error.message : "cold style settlement discard failed",
              "report-system-fault",
              { component: "cold-style-settlement", phase: "discard" },
            ),
          ],
        };
      }
    },

    async settle(settlement, result) {
      const entry = boundEntries.get(settlement);
      if (entry === undefined || entry.bound !== settlement) {
        return { kind: "held", diagnostics: [mismatch("private settlement entry")] };
      }
      if (entry.settled !== undefined) {
        return JSON.stringify(entry.settled) === JSON.stringify(result)
          ? { kind: "already-settled" }
          : { kind: "held", diagnostics: [mismatch("conflicting settlement result")] };
      }
      if (entry.abandoned === true) {
        return { kind: "held", diagnostics: [mismatch("discarded settlement entry")] };
      }
      if (entry.terminallyRejected === true) {
        try {
          await discardProspective(entry, "rejected");
        } catch (error) {
          return {
            kind: "held",
            diagnostics: [
              diagnostic(
                "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
                "system",
                error instanceof Error ? error.message : "cold style settlement discard failed",
                "report-system-fault",
                { component: "cold-style-settlement", phase: "settlement-discard" },
              ),
            ],
          };
        }
        return { kind: "held", diagnostics: [mismatch("discarded settlement entry")] };
      }
      entry.lifecycle.settlementAttempts += 1;
      if (result.preparedRevisionId !== settlement.preparedRevisionId) {
        entry.terminallyRejected = true;
        try {
          await discardProspective(entry, "rejected");
        } catch (error) {
          return {
            kind: "held",
            diagnostics: [
              diagnostic(
                "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
                "system",
                error instanceof Error ? error.message : "cold style settlement discard failed",
                "report-system-fault",
                { component: "cold-style-settlement", phase: "settlement-discard" },
              ),
            ],
          };
        }
        return { kind: "held", diagnostics: [mismatch("Prepared Revision settlement")] };
      }
      try {
        if (
          materialFingerprint(entry.material) !== entry.materialFingerprint ||
          entry.material.acceptedStyleState.acceptedStyleStateId !==
            settlement.acceptedStyleStateId ||
          entry.material.accumulator.accumulatorId !== settlement.accumulatorId ||
          entry.material.compileInput.compileInputId !== settlement.compileInputId ||
          entry.material.artifact.artifactId !== settlement.artifactId
        ) {
          entry.terminallyRejected = true;
          try {
            await discardProspective(entry, "rejected");
          } catch (error) {
            return {
              kind: "held",
              diagnostics: [
                diagnostic(
                  "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
                  "system",
                  error instanceof Error ? error.message : "cold style settlement discard failed",
                  "report-system-fault",
                  { component: "cold-style-settlement", phase: "settlement-discard" },
                ),
              ],
            };
          }
          return { kind: "held", diagnostics: [mismatch("settlement material")] };
        }
        if (entry.frontier !== null) {
          // A chained successor may have taken the compiler; its revision then has none here.
          if (result.kind !== "committed") await discardProspective(entry, "not-committed");
          else if (entry.frontierDisposed !== true)
            await options.promoteFrontier(entry.frontier, result.acceptedRevisionId);
        } else if (result.kind === "committed" && entry.acceptedBasisRevisionId !== undefined) {
          if (!("rekeyAcceptedFrontier" in options)) {
            throw new TypeError("incremental compiler frontier rekey is unavailable");
          }
          await options.rekeyAcceptedFrontier(
            entry.acceptedBasisRevisionId,
            result.acceptedRevisionId,
            entry.material,
          );
        }
        if (result.kind === "committed") {
          entry.lifecycle.committedPromotions += 1;
          // A compiler built here produced this certificate, so it no longer marks a restore.
          if (entry.frontier !== null && entry.frontierDisposed !== true) {
            restoredCertificates.delete(entry.material.safetyCertificate.certificateId);
          }
          if (entry.retainedEvidence !== undefined) {
            retainAcceptedEvidence(
              result.acceptedRevisionId,
              entry.material.acceptedStyleState.acceptedStyleStateId,
              entry.retainedEvidence,
            );
          }
        }
        entry.settled = Object.freeze({ ...result });
        return { kind: "settled" };
      } catch (error) {
        entry.terminallyRejected = true;
        try {
          await discardProspective(entry, "rejected");
        } catch (discardError) {
          return {
            kind: "held",
            diagnostics: [
              diagnostic(
                "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
                "system",
                discardError instanceof Error
                  ? discardError.message
                  : "cold style settlement discard failed",
                "report-system-fault",
                { component: "cold-style-settlement", phase: "settlement-discard" },
              ),
            ],
          };
        }
        return {
          kind: "held",
          diagnostics: [
            diagnostic(
              "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              "system",
              error instanceof Error ? error.message : "cold style settlement failed",
              "report-system-fault",
              { component: "cold-style-settlement" },
            ),
          ],
        };
      }
    },

    async prepareWarm(request, signal) {
      let report = EMPTY_WARM_WORK;
      let ownedFrontier: ColdStyleCompilerFrontier | undefined;
      if (signal.aborted) return { kind: "cancelled", work: report };
      if (request.corpus === null) return { kind: "unselected", work: report };
      try {
        const corpus = canonicalCorpus(request.corpus);
        const accepted = canonicalAccepted(request.accepted);
        const derivedEpoch = styleEpochForCorpus(corpus);
        if (corpus.authority.limitsId !== COLD_STYLE_LIMITS_ID) {
          throw new TypeError(
            "warm style limits authority does not match the selected limit roster",
          );
        }
        const authorityReset =
          accepted.compileInput.toolchainAuthorityId !== corpus.authority.toolchainAuthorityId ||
          accepted.artifact.urlRewritePolicyId !== corpus.authority.urlRewritePolicyId;
        if (accepted.epoch.epochId !== derivedEpoch.epochId || authorityReset) {
          const retained = acceptedEvidence.get(accepted.acceptedRevisionId);
          const reset = await implementation.prepare(
            {
              kind: "ordinary-successor",
              normalizedProjectRevisionId: request.normalizedProjectRevisionId,
              corpus,
              accepted,
              ...(request.chain === undefined ? {} : { chain: request.chain }),
            },
            signal,
            !authorityReset &&
              retained !== undefined &&
              retained.acceptedStyleStateId === accepted.acceptedStyleState.acceptedStyleStateId &&
              sameDiscoveryEpoch(accepted.epoch, derivedEpoch)
              ? { evidence: retained.value, changedSourcePaths: request.changedSourcePaths }
              : undefined,
          );
          return warmAttemptFromCold(reset, {
            prospectiveFrontiersCreated:
              reset.kind === "prepared" && reset.work.tailwindBuilds > 0 ? 1 : 0,
          });
        }
        const epoch = accepted.epoch;
        const restored = isCompilerless(accepted);
        if (!("discoverWarm" in options) || !("compileWarm" in options)) {
          return { kind: "cold-required", reason: "accepted-style-evidence-missing", work: report };
        }
        const retained = acceptedEvidence.get(accepted.acceptedRevisionId);
        if (
          retained === undefined ||
          retained.acceptedStyleStateId !== accepted.acceptedStyleState.acceptedStyleStateId
        ) {
          return { kind: "cold-required", reason: "accepted-style-evidence-missing", work: report };
        }
        if (request.changedSourcePaths.length === 0) {
          const value = preparedValue({
            normalizedProjectRevisionId: request.normalizedProjectRevisionId,
            accepted,
            warnings: acceptedWarnings(accepted, corpus),
            epoch: accepted.epoch,
            acceptedAccumulatorId: accepted.accumulator.accumulatorId,
            additions: Object.freeze([]),
            reset: "none",
            accumulator: accepted.accumulator,
            projection: accepted.projection,
            evidence: accepted.evidence,
            compileInput: accepted.compileInput,
            artifact: accepted.artifact,
            safety: accepted.safetyCertificate,
          });
          registerProspective(value.settlement, {
            frontier: null,
            material: value.material,
            materialFingerprint: materialFingerprint(value.material),
            retainedEvidence: retained.value,
            ...(restored ? {} : { acceptedBasisRevisionId: accepted.acceptedRevisionId }),
            lifecycle: {
              settlementAttempts: 0,
              committedPromotions: 0,
              notCommittedDiscards: 0,
              abandonmentDiscards: 0,
              rejectedDiscards: 0,
            },
          });
          COLD_STYLE_PREPARATION_OWNERS.set(value, provider);
          return { kind: "prepared", value, work: report };
        }
        const discovery = await options.discoverWarm(
          {
            corpus,
            acceptedEvidence: retained.value,
            changedSourcePaths: request.changedSourcePaths,
          },
          signal,
        );
        report = addWarmWork(report, {
          candidateSourceUnitsScanned: discovery.work.candidateSourceUnitsScanned,
          changedSelectedSourceUnits: discovery.work.candidateSourceUnitsScanned,
          styleEvidenceUnitsRecomputed: discovery.work.styleEvidenceUnitsRecomputed,
          retainedEvidenceUnitsReused: discovery.work.retainedEvidenceUnitsReused ?? 0,
        });
        if (!discovery.ok) {
          return discovery.evidenceUnavailable === true
            ? { kind: "cold-required", reason: "accepted-style-evidence-missing", work: report }
            : { kind: "refused", diagnostics: discovery.diagnostics, work: report };
        }
        if (signal.aborted) return { kind: "cancelled", work: report };
        if (discovery.value.retainedEvidence === undefined) {
          return { kind: "held", diagnostics: [mismatch("warm style evidence")], work: report };
        }
        const changedCandidates = canonicalCandidates(
          discovery.value.projectCandidates,
          "warm changed-source candidates",
        );
        const additions = Object.freeze(
          changedCandidates.filter((candidate) => {
            const retained = retainedStyleCandidateAccumulatorHasV1(
              accepted.accumulator,
              candidate,
            );
            if (retained === undefined) {
              throw new TypeError("accepted style accumulator lacks retained canonical authority");
            }
            return !retained;
          }),
        );
        const candidates =
          additions.length === 0
            ? accepted.accumulator.candidates
            : canonicalCandidates(
                [...accepted.accumulator.candidates, ...additions],
                "warm prospective candidates",
              );
        const envelope =
          additions.length === 0 ? { ok: true as const } : withinEnvelope(candidates);
        if (!envelope.ok) {
          const compacted = await implementation.prepare(
            {
              kind: "ordinary-successor",
              normalizedProjectRevisionId: request.normalizedProjectRevisionId,
              corpus,
              accepted,
            },
            signal,
          );
          const reset = warmAttemptFromCold(compacted, {
            candidateSourceUnitsScanned: report.candidateSourceUnitsScanned,
            styleEvidenceUnitsRecomputed: report.styleEvidenceUnitsRecomputed,
            changedSelectedSourceUnits: report.changedSelectedSourceUnits,
            retainedEvidenceUnitsReused: report.retainedEvidenceUnitsReused,
            prospectiveFrontiersCreated:
              compacted.kind === "prepared" && compacted.work.tailwindBuilds > 0 ? 1 : 0,
          });
          return reset;
        }
        report = addWarmWork(report, { candidateAdditions: additions.length });
        const accumulator =
          additions.length === 0
            ? accepted.accumulator
            : styleCandidateAccumulatorV1({
                revision: 1,
                epochId: epoch.epochId,
                candidates,
              });
        const projection = projectionForSuccessor(corpus, epoch, accumulator, accepted);
        const compileInput = compileInputForSuccessor(corpus, projection, accumulator, accepted);
        let artifact = accepted.artifact;
        let safety = accepted.safetyCertificate;
        let warnings: readonly ColdStyleDiagnostic[];
        let frontier: ColdStyleCompilerFrontier | undefined;
        if (additions.length > 0) {
          const catalogCandidates = canonicalCandidates(
            discovery.value.catalogCandidates,
            "warm catalog candidates",
          );
          let compiled: ColdStyleCompileAttempt;
          let owned = true;
          if (restored) {
            // A restored revision has no compiler to extend: build one over the whole prospective
            // accumulator, shared with concurrent preparations of the same compile input.
            const shared = await compileShared(
              accepted.acceptedRevisionId,
              {
                purpose: "recovery",
                corpus,
                epoch,
                accumulator,
                projection,
                compileInput,
                projectCandidates: candidates,
                catalogCandidates,
                submittedCandidates: candidates,
                accepted,
              },
              signal,
            );
            if (shared.kind === "cancelled") return { kind: "cancelled", work: report };
            compiled = shared.attempt;
            owned = shared.owner;
            if (owned) {
              report = addWarmWork(report, {
                ...compiled.work,
                prospectiveFrontiersCreated: compiled.ok ? 1 : 0,
              });
            }
          } else {
            const extended = await options.compileWarm(
              {
                purpose: "prospective-extension",
                corpus,
                epoch,
                accumulator,
                projection,
                compileInput,
                projectCandidates: candidates,
                catalogCandidates,
                submittedCandidates: additions,
                accepted,
              },
              signal,
            );
            report = addWarmWork(report, {
              ...extended.work,
              compilerMutationLocks: extended.warmWork.compilerMutationLocks,
              acceptedFrontierReconstructions: extended.warmWork.acceptedFrontierReconstructions,
              prospectiveFrontiersCreated: extended.ok ? 1 : 0,
            });
            compiled = extended;
          }
          if (signal.aborted) {
            if (compiled.ok && owned) await options.discardFrontier(compiled.frontier);
            return { kind: "cancelled", work: report };
          }
          if (!compiled.ok) {
            return { kind: "refused", diagnostics: compiled.diagnostics, work: report };
          }
          if (owned) {
            frontier = compiled.frontier;
            ownedFrontier = frontier;
          }
          // A codec-built value (the accepted artifact itself when the additions add no rule) is
          // frozen and carries its canonical bytes; only another is copied.
          artifact = retainOrClone("artifact", compiled.artifact, cloneArtifact);
          safety = retainOrClone("safety-certificate", compiled.safetyCertificate, cloneSafety);
          warnings = [...(corpus.warnings ?? []), ...(compiled.warnings ?? [])];
          if (
            artifact.urlRewritePolicyId !== corpus.authority.urlRewritePolicyId ||
            safety.compileInputId !== compileInput.compileInputId ||
            safety.artifactId !== artifact.artifactId ||
            safety.safetyPolicyId !== compileInput.safetyPolicyId
          ) {
            if (ownedFrontier !== undefined) await options.discardFrontier(ownedFrontier);
            ownedFrontier = undefined;
            return {
              kind: "held",
              diagnostics: [mismatch("warm compile cross-reference")],
              work: report,
            };
          }
        } else if (
          accepted.projection.styledProjectId !== projection.styledProjectId ||
          accepted.compileInput.compileInputId !== compileInput.compileInputId
        ) {
          return {
            kind: "held",
            diagnostics: [mismatch("unchanged warm compile projection")],
            work: report,
          };
        } else {
          warnings = acceptedWarnings(accepted, corpus);
        }
        const discoveredEvidence = cloneEvidence(discovery.value.evidence);
        const evidence =
          discoveredEvidence.evidenceId === accepted.evidence.evidenceId
            ? accepted.evidence
            : discoveredEvidence;
        warnings = withSourceWarnings(warnings, discovery.value);
        const value = preparedValue({
          normalizedProjectRevisionId: request.normalizedProjectRevisionId,
          accepted,
          epoch,
          acceptedAccumulatorId: accepted.accumulator.accumulatorId,
          additions,
          reset: "none",
          warnings,
          accumulator,
          projection,
          evidence,
          compileInput,
          artifact,
          safety,
        });
        registerProspective(value.settlement, {
          frontier: frontier ?? null,
          material: value.material,
          materialFingerprint: materialFingerprint(value.material),
          retainedEvidence: discovery.value.retainedEvidence,
          ...(additions.length === 0 && !restored
            ? { acceptedBasisRevisionId: accepted.acceptedRevisionId }
            : {}),
          lifecycle: {
            settlementAttempts: 0,
            committedPromotions: 0,
            notCommittedDiscards: 0,
            abandonmentDiscards: 0,
            rejectedDiscards: 0,
          },
        });
        ownedFrontier = undefined;
        COLD_STYLE_PREPARATION_OWNERS.set(value, provider);
        return { kind: "prepared", value, work: report };
      } catch (error) {
        if (ownedFrontier !== undefined) await options.discardFrontier(ownedFrontier);
        return {
          kind: "held",
          diagnostics: [
            diagnostic(
              "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              "system",
              error instanceof Error ? error.message : "warm style provider failed",
              "report-system-fault",
              { component: "warm-style-provider" },
            ),
          ],
          work: report,
        };
      }
    },

    lifecycleWork(settlement) {
      const entry =
        "preparedRevisionId" in settlement
          ? boundEntries.get(settlement)
          : prospectiveEntries.get(settlement);
      return entry === undefined ? undefined : Object.freeze({ ...entry.lifecycle });
    },
  };
  provider = Object.freeze({
    ...implementation,
    async stageRecovery(request: ColdStyleRecoveryRequest, signal: AbortSignal) {
      const attempt = await implementation.stageRecovery(request, signal);
      COLD_STYLE_STAGED_RECOVERY_ATTEMPT_OWNERS_V1.set(attempt, provider);
      if (attempt.kind === "recovered") {
        COLD_STYLE_STAGED_RECOVERY_TOKEN_OWNERS_V1.set(attempt.staged, provider);
      }
      return attempt;
    },
  });
  COLD_STYLE_PROVIDERS_V1.add(provider);
  return provider;
}
