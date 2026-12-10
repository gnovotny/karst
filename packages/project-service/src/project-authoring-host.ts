import {
  HELM_ROOT_SPECIFIER,
  verifiedEmittedModuleBytesV1,
} from "@karst/client-compiler/session-compile";
import { hashCanonicalId } from "@karst/crypto";
import { workCount, workEnd, workStart } from "@karst/crypto/work";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  certifyClientRevisionPublicationOwnerV2,
  admissionReasonSubjectsV1,
  analyzeAuthoredImpact,
  authoredImpactDelta,
  buildAuthoredIndex,
  bindProjectAuthoringAttemptLifecycleV1,
  createAcceptedHistoryPreparationAdaptersV1,
  createProjectAuthoring,
  createProjectColdStyleProvider,
  projectColdStylePreparedCorpusV1,
  createProjectAnalysisCacheOwnerV1,
  createProjectOwnerProviderV1,
  createProjectRevisionPreparer,
  createT3fColdStyleCorpusProvider,
  decodeProjectSnapshotV3,
  deriveRuntimeSignalPlanV1,
  encodeProjectSnapshotV3,
  isAuthenticClientEmittedModuleV1,
  materializeClientRevisionPublicationOwnerV1,
  factAuthoredSiteRosterV1,
  normalizedSourceFileForDerivedV1,
  phase1AuthoredImpactMatrix,
  projectDeliveryIntentV4,
  type AdmissionReasonSubjectV1,
  type FinalAuthoringPolicyAuthorityV1,
  type AcceptedProjectHistory,
  type AuthoredIndex,
  type GateDiagnostic,
  type ImpactRequestV1,
  type FinalProjectDeliveryBuilderV1,
  type CompleteColdFactsV1,
  type CertifiedClientRevisionPublicationOwnerV2,
  type NativeAcceptedProjectHistory,
  type PreparedRevisionV3,
  type PreparedRevisionHandoffV1,
  type ProjectAuthoring,
  type ProjectAuthoringCoordinator,
  type ProjectAuthoringHistoryWorkV2,
  type ProjectPreparationHistoryWorkScopeV2,
  type ProjectDeliveryIntentV4,
  type ProjectRevisionPreparerCompositionV1,
  type AcceptedProjectRevisionV3,
  type ProjectSnapshotV3,
  type ProjectAuthoringSessionFifo,
  type ProjectInstalledCheckerBackendFactoryV1,
  type ProjectInstalledCheckerBackendSelectorV1,
  type ProjectColdStyleProvider,
} from "@karst/authoring/project-session";
import {
  serveImpactDelta,
  type ServedImpactDeltaV1,
} from "@karst/authoring/project-authoring-wire";
import {
  authenticatedSourceCommentsOf,
  nfStatementLinesV1,
  sourceContentHash,
  type NormProject,
  type SourceCommentTableV1,
} from "@karst/nf-transform";
import {
  asReleaseImageId,
  bindContentIdToBytes,
  contentIdBoundTo,
  nfRecordIdBoundTo,
  nfUnitIdBoundTo,
  type CertifiedSourceTargetV1,
  type CurrentClientApplicationPlanV1,
  type RuntimeSignalPlanV1,
  type AuthoredSiteRoster,
  type NativeFileRoutePagesV1,
  type DirectProjectCorrespondenceV3,
} from "@karst/atlas";
import { acceptedServerArtifactFieldsOf } from "@karst/app-host/publication";
import {
  createColdStyleProvider,
  type ColdStyleCorpusV1,
} from "@karst/style-engine/cold-style-provider";
import {
  createPinnedColdStyleRuntime,
  type PinnedColdStyleRuntime,
} from "@karst/style-engine/cold-style-runtime";
import { INTERNAL_CSS_ENTRY_PATH } from "@karst/style-engine/project-authority";

import type { ProjectSessionAuthorities } from "./session-authorities.js";
import { bareImportRuleOf, urlImportRuleOf, type UrlImportRule } from "./project-dependencies.js";
import type { BareImportRule } from "@karst/authoring/server-module-packages";
import type { InstalledPackageTypesV1 } from "@karst/authoring/installed-package-types";
import { ecosystemCandidateArtifactBytesV1 } from "./ecosystem-material.js";
import { acceptedServedClientModuleHash } from "./publication-store.js";
import {
  isProducedDeliveryArtifactV2,
  producedDeliveryArtifactV2,
} from "./produced-delivery-artifact.js";
import { effectsAnalysisEnabledV1 } from "@karst/nf-core";
import { projectAuthoringImpactEffectsV1 } from "./project-authoring-impact-effects.js";
import { deriveCurrentClientApplicationPlanV1 } from "./current-client-application-plan.js";
import { serviceIdle, type ServiceIdleV1 } from "./service-idle.js";

export interface DeliveryArtifactV2 {
  readonly id: `b3:${string}`;
  readonly bytes: Uint8Array;
}

export interface FinalProjectPublicationBuilderV2 {
  build(
    input: Readonly<{
      prepared: PreparedRevisionV3;
      occurrence: Parameters<FinalProjectDeliveryBuilderV1["build"]>[0]["occurrence"] &
        Readonly<{
          acceptedTransitionId: CertifiedSourceTargetV1["acceptedTransitionId"];
          rosterId: CertifiedSourceTargetV1["rosterId"];
        }>;
      sourceTarget: CertifiedSourceTargetV1;
      /** Verified source transition certificate, retained privately for server-site live eligibility. */
      correspondence?: DirectProjectCorrespondenceV3;
      applicationPlan: CurrentClientApplicationPlanV1;
      signalPlan: RuntimeSignalPlanV1;
      /** Exact accepted predecessor slot roster minus the new current roster. */
      removedSlots: readonly string[];
      expectedWorkspaceRevision: Extract<
        ProjectDeliveryIntentV4["content"],
        {
          readonly kind: "install-required";
        }
      >["expectedWorkspaceRevision"];
      client: Awaited<ReturnType<typeof materializeClientRevisionPublicationOwnerV1>>["cold"];
      clientPublication: CertifiedClientRevisionPublicationOwnerV2;
      serverArtifact: DeliveryArtifactV2;
      /** The interpreted server NF record the server image names, if any. */
      serverRecordId?: string;
      ecosystemArtifacts: readonly DeliveryArtifactV2[];
      facts: Pick<
        CompleteColdFactsV1,
        "source" | "assets" | "normalized" | "derived" | "resolutions"
      >;
      style: PreparedRevisionHandoffV1["style"];
      styleCorpus?: ColdStyleCorpusV1;
      selectedCssEntries: readonly string[];
      observeWork: Parameters<FinalProjectDeliveryBuilderV1["build"]>[0]["observeWork"];
    }>,
  ): Promise<
    Readonly<{
      intent: Omit<ProjectDeliveryIntentV4, "intentId">;
      artifacts: readonly DeliveryArtifactV2[];
    }>
  >;
}

export interface ProjectAuthoringDeliveryEnvironmentV2 {
  readonly publication: FinalProjectPublicationBuilderV2;
  /** Exact history-loaded predecessor; upgrade must not recompile old execution. */
  readonly releaseUpgradePredecessor?: CurrentClientApplicationPlanV1;
  /**
   * Read an already observed host-owned precondition; this port performs no I/O
   * and acquires no binding lock. Any capture happens before the host queue and
   * reports its work at that ingress. Unknown state must throw, never mean absent.
   */
  readonly workspacePrecondition: () =>
    | {
        readonly kind: "observed";
        readonly workspace: NonNullable<
          Extract<
            ProjectDeliveryIntentV4["content"],
            { readonly kind: "install-required" }
          >["expectedWorkspaceRevision"]
        >;
      }
    | { readonly kind: "absent" };
}

const ownedDeliveryArtifacts = new WeakSet<DeliveryArtifactV2>();

/**
 * Own a copy of foreign bytes. The copy is never written, so every reader shares it:
 * readers in this process only read delivery bytes.
 */
function retainedArtifact(id: `b3:${string}`, value: Uint8Array): DeliveryArtifactV2 {
  const bytes = Uint8Array.from(value);
  workCount("project-service.delivery-artifact-copy.bytes", bytes.length);
  return ownedArtifact(id, bytes);
}

function ownedArtifact(id: `b3:${string}`, bytes: Uint8Array): DeliveryArtifactV2 {
  const artifact: DeliveryArtifactV2 = Object.freeze({ id, bytes });
  ownedDeliveryArtifacts.add(artifact);
  return artifact;
}

/**
 * Own an interpreted NF record, unit or record host-binding part this process's issuer produced.
 * A record or unit id is domain-separated (`nfUnitIdOf` / `nfRecordIdOf`); a part id is the plain
 * `b3:` content id. Accepted history binds each to its bytes under its scheme when it commits.
 * The array the issuer hashed to `id` travels by reference, so history binds the id by that
 * identity without hashing; any other array is copied, and history hashes the copy.
 */
export function ownIssuedInterpretedDeliveryArtifactV2(
  id: string,
  bytes: Uint8Array,
): DeliveryArtifactV2 {
  if (
    nfUnitIdBoundTo(bytes) !== id &&
    nfRecordIdBoundTo(bytes) !== id &&
    contentIdBoundTo(bytes) !== id
  ) {
    return retainedArtifact(id as `b3:${string}`, bytes);
  }
  return ownedArtifact(id as `b3:${string}`, bytes);
}

/** Own mutable/foreign delivery bytes, or reuse this module's exact immutable owner. */
export function ownDeliveryArtifactV2(artifact: DeliveryArtifactV2): DeliveryArtifactV2 {
  if (ownedDeliveryArtifacts.has(artifact) || isProducedDeliveryArtifactV2(artifact))
    return artifact;
  // Bytes this process encoded and hashed to this id are taken by reference.
  const produced = artifact.bytes;
  if (contentIdBoundTo(produced) === artifact.id) return ownedArtifact(artifact.id, produced);
  const started = workStart();
  const bytes = Uint8Array.from(artifact.bytes);
  workCount("project-service.own-delivery-artifact.bytes", bytes.length);
  const hashed = hashCanonicalId("b3:", bytes);
  workEnd("project-service.own-delivery-artifact", started);
  if (hashed !== artifact.id) {
    throw new TypeError("delivery artifact does not match its content identity");
  }
  // `bytes` is this function's private copy and hashes to the id: history commits it unhashed.
  bindContentIdToBytes(bytes, artifact.id);
  return ownedArtifact(artifact.id, bytes);
}

/** Materialize the admitted link composition once, immediately before the WAL attempt. */
function createHostDeliveryBuilder(
  preparation: ProjectRevisionPreparerCompositionV1,
  environment: ProjectAuthoringDeliveryEnvironmentV2,
  styleProvider: ProjectColdStyleProvider,
): FinalProjectDeliveryBuilderV1 {
  const retained = new WeakMap<
    PreparedRevisionV3,
    Readonly<{
      intent: Omit<ProjectDeliveryIntentV4, "intentId">;
      artifacts: readonly DeliveryArtifactV2[];
    }>
  >();
  const moduleArtifacts = new WeakMap<object, DeliveryArtifactV2>();
  /** The last intent built: the next one takes its unchanged id-list chunks. */
  let basisIntent: ProjectDeliveryIntentV4 | undefined;
  const artifactForModule = (
    module: Awaited<ReturnType<typeof materializeClientRevisionPublicationOwnerV1>>["library"],
  ): DeliveryArtifactV2 => {
    const retained = moduleArtifacts.get(module);
    if (retained !== undefined) return retained;
    if (!isAuthenticClientEmittedModuleV1(module)) {
      throw new TypeError("delivery module requires authenticated compiler ownership");
    }
    // An authentic module's private bytes were verified against `module.hash` when the module
    // was made. They are shared, and bound without hashing again, once per module, so accepted
    // history keeps this array by reference instead of copying it; no reader writes delivery bytes.
    const bytes = verifiedEmittedModuleBytesV1(module) ?? module.bytes;
    bindContentIdToBytes(bytes, module.hash);
    const artifact = ownedArtifact(module.hash as `b3:${string}`, bytes);
    moduleArtifacts.set(module, artifact);
    return artifact;
  };
  // The candidate artifact is a pure function of its module and identity, whose digest binds
  // every identity field, so the same authenticated module under the same digest reuses it.
  const candidateArtifacts = new WeakMap<object, DeliveryArtifactV2>();
  const candidateArtifact = (
    ecosystem: NonNullable<CompleteColdFactsV1["ownerOutputs"]["client"]["ecosystem"]>,
  ): DeliveryArtifactV2 => {
    const retained = candidateArtifacts.get(ecosystem.module);
    if (retained !== undefined && retained.id === ecosystem.identity.ecosystemCandidateDigest)
      return retained;
    const artifact = ownDeliveryArtifactV2({
      id: ecosystem.identity.ecosystemCandidateDigest,
      bytes: ecosystemCandidateArtifactBytesV1({ ...ecosystem.identity, module: ecosystem.module }),
    });
    if (isAuthenticClientEmittedModuleV1(ecosystem.module))
      candidateArtifacts.set(ecosystem.module, artifact);
    return artifact;
  };
  return Object.freeze<FinalProjectDeliveryBuilderV1>({
    async build({ prepared, occurrence, sourceTarget, expectedWorkspaceRevision, observeWork }) {
      const precondition =
        expectedWorkspaceRevision === undefined
          ? environment.workspacePrecondition()
          : { kind: "observed" as const, workspace: expectedWorkspaceRevision };
      if (precondition.kind !== "observed" && precondition.kind !== "absent") {
        throw new TypeError("delivery requires an observed workspace precondition");
      }
      const workspace =
        precondition.kind === "absent" ? null : Object.freeze({ ...precondition.workspace });
      const handoff = preparation.preparedHandoff(prepared);
      if (handoff === undefined) {
        throw new TypeError("delivery requires the exact prepared execution owners");
      }
      const owners = handoff.facts.ownerOutputs;
      let completed = 0;
      let outputBytes = 0;
      let partitionNodesVisited = 0;
      let partitionOwnersVisited = 0;
      let inputModuleBytes = 0;
      let clientPublication: Awaited<
        ReturnType<typeof materializeClientRevisionPublicationOwnerV1>
      >;
      try {
        clientPublication = await materializeClientRevisionPublicationOwnerV1(
          owners.client,
          (event) => {
            if (event.kind === "partition-node") partitionNodesVisited += 1;
            else {
              partitionOwnersVisited += 1;
              inputModuleBytes += event.byteLength;
            }
          },
        );
        completed = 1;
        outputBytes = clientPublication.cold?.bytes.byteLength ?? 0;
      } finally {
        observeWork({
          phase: "client-materialization",
          attemptsStarted: 1,
          attemptsCompleted: completed,
          artifactCount: completed,
          artifactBytes: outputBytes,
          partitionNodesVisited,
          partitionOwnersVisited,
          inputModuleBytes,
        });
      }
      const client = clientPublication.cold;
      let predecessorPublication:
        | Awaited<ReturnType<typeof materializeClientRevisionPublicationOwnerV1>>
        | undefined;
      const predecessorOwners = handoff.acceptedFacts?.ownerOutputs;
      if (predecessorOwners !== undefined) {
        predecessorPublication = await materializeClientRevisionPublicationOwnerV1(
          predecessorOwners.client,
          (event) => {
            if (event.kind === "partition-node") partitionNodesVisited += 1;
            else {
              partitionOwnersVisited += 1;
              inputModuleBytes += event.byteLength;
            }
          },
        );
      }
      const currentRoster =
        handoff.authoredSites?.nextRoster ??
        factAuthoredSiteRosterV1(handoff.facts.derived, sourceTarget.head);
      const upgradePredecessor =
        handoff.fullSuccessorCensus === true && predecessorPublication === undefined
          ? environment.releaseUpgradePredecessor
          : undefined;
      if (
        handoff.fullSuccessorCensus === true &&
        predecessorPublication === undefined &&
        (upgradePredecessor === undefined ||
          upgradePredecessor.sourceTarget.rosterId !==
            handoff.authoredSites?.previousRoster.rosterId)
      ) {
        throw new TypeError("release upgrade requires its retained predecessor application plan");
      }
      const applicationPlan = deriveCurrentClientApplicationPlanV1({
        sourceTarget,
        imageId: asReleaseImageId(clientPublication.compilerExecutionId),
        predecessorImageId:
          upgradePredecessor?.imageId ??
          (predecessorPublication === undefined
            ? null
            : asReleaseImageId(predecessorPublication.compilerExecutionId)),
        current: clientPublication,
        currentRoster,
        ...(predecessorPublication === undefined
          ? {}
          : {
              previous: predecessorPublication,
              previousRoster: handoff.authoredSites!.previousRoster,
              correspondence: handoff.authoredSites!.correspondence,
            }),
        ...(upgradePredecessor === undefined
          ? {}
          : {
              previous: { authoredSiteBindings: upgradePredecessor.bindings },
              previousRoster: handoff.authoredSites!.previousRoster,
              correspondence: handoff.authoredSites!.correspondence,
            }),
      });
      const certifiedClientPublication = certifyClientRevisionPublicationOwnerV2({
        owner: owners.client,
        publication: clientPublication,
        sourceTarget,
        ...(handoff.authoredSites?.correspondence === undefined
          ? {}
          : {
              correspondence: handoff.authoredSites.correspondence,
            }),
        applicationPlan,
      });
      // The same direct certified transition decides both plans. A release
      // upgrade retains an application plan but no compiler signal facts, so
      // its predecessor is present with no origins to pair against.
      const signalPlan: RuntimeSignalPlanV1 = deriveRuntimeSignalPlanV1({
        sourceTarget,
        imageId: applicationPlan.imageId,
        predecessorImageId: applicationPlan.predecessorImageId,
        current: clientPublication,
        currentRoster,
        ...(predecessorPublication === undefined
          ? {}
          : {
              previous: predecessorPublication,
              previousRoster: handoff.authoredSites!.previousRoster,
              correspondence: handoff.authoredSites!.correspondence,
            }),
        ...(upgradePredecessor === undefined
          ? {}
          : {
              previous: {},
              previousRoster: handoff.authoredSites!.previousRoster,
              correspondence: handoff.authoredSites!.correspondence,
            }),
      });
      const styleCorpus =
        handoff.style === null
          ? undefined
          : projectColdStylePreparedCorpusV1(styleProvider, handoff.style);
      if (handoff.style !== null && styleCorpus === undefined) {
        throw new TypeError("delivery requires the exact prepared style corpus");
      }
      const ecosystemArtifacts =
        owners.client.ecosystem === undefined
          ? Object.freeze([])
          : Object.freeze([
              candidateArtifact(owners.client.ecosystem),
              artifactForModule(owners.client.ecosystem.module),
              artifactForModule(owners.client.ecosystem.library),
            ]);
      // The claim owner encoded, admitted and hashed these bytes once in this process.
      const serverArtifact = producedDeliveryArtifactV2(owners.server);
      const publication = await environment.publication.build({
        prepared,
        occurrence: Object.freeze({
          ...occurrence,
          acceptedTransitionId: sourceTarget.acceptedTransitionId,
          rosterId: currentRoster.rosterId,
        }),
        sourceTarget,
        ...(handoff.authoredSites?.correspondence === undefined
          ? {}
          : {
              correspondence: handoff.authoredSites.correspondence,
            }),
        applicationPlan,
        signalPlan,
        removedSlots: Object.freeze(
          [...(predecessorPublication?.registeredSlots ?? [])]
            .filter((slot) => !clientPublication.registeredSlots.has(slot))
            .sort(),
        ),
        expectedWorkspaceRevision: workspace,
        client,
        clientPublication: certifiedClientPublication,
        serverArtifact,
        ...(owners.server.artifact.serverRecordId === undefined
          ? {}
          : { serverRecordId: owners.server.artifact.serverRecordId }),
        ecosystemArtifacts,
        facts: handoff.facts,
        style: handoff.style,
        ...(styleCorpus === undefined ? {} : { styleCorpus }),
        selectedCssEntries: Object.freeze(
          (styleCorpus?.providerInput.edges ?? [])
            .filter((edge) => edge.importer === INTERNAL_CSS_ENTRY_PATH)
            .map((edge) => edge.logicalPath)
            .sort(),
        ),
        observeWork,
      });
      const intent = projectDeliveryIntentV4(publication.intent, basisIntent);
      if (
        intent.head.sessionId !== occurrence.head.sessionId ||
        intent.head.walEpoch !== occurrence.head.walEpoch ||
        intent.head.seq !== occurrence.head.seq ||
        intent.head.projectId !== occurrence.head.projectId ||
        intent.sourceManifestId !== occurrence.sourceManifestId ||
        intent.projectAssetManifestId !== occurrence.projectAssetManifestId ||
        intent.normalizedProjectRevisionId !== occurrence.normalizedProjectRevisionId ||
        JSON.stringify(intent.sourceTarget) !== JSON.stringify(sourceTarget) ||
        intent.clientArtifactId !== clientPublication.compilerExecutionId ||
        intent.serverArtifactId !== serverArtifact.id ||
        JSON.stringify(intent.ecosystem ?? null) !== JSON.stringify(prepared.ecosystem ?? null) ||
        JSON.stringify(intent.style ?? null) !==
          JSON.stringify(
            handoff.style === null
              ? null
              : {
                  acceptedStyleStateId: handoff.style.binding.acceptedStyleStateId,
                  styleArtifactId: handoff.style.binding.artifactId,
                },
          ) ||
        (intent.interpreted?.serverRecordId ?? undefined) !==
          owners.server.artifact.serverRecordId ||
        (intent.interpreted?.clientRecordId ?? undefined) !==
          certifiedClientPublication.interpreted?.prepared.id ||
        intent.content.kind !== "install-required" ||
        JSON.stringify(intent.content.expectedWorkspaceRevision) !== JSON.stringify(workspace)
      )
        throw new TypeError(
          "publication builder returned an intent for different prepared material",
        );
      const artifacts = new Map<string, DeliveryArtifactV2>();
      for (const value of publication.artifacts) {
        const artifact = ownDeliveryArtifactV2(value);
        const prior = artifacts.get(artifact.id);
        if (prior !== undefined && !Buffer.from(prior.bytes).equals(Buffer.from(artifact.bytes))) {
          throw new TypeError("delivery artifact identity names different bytes");
        }
        artifacts.set(artifact.id, artifact);
      }
      for (const id of [
        intent.serverArtifactId,
        intent.browserShellRuntimeId,
        intent.servingContractId,
        ...(intent.debugArtifactIds ?? []),
        ...[intent.interpreted?.clientRecordId, intent.interpreted?.serverRecordId].filter(
          (id) => id != null,
        ),
        ...(intent.interpreted?.unitIds ?? []),
        ...(intent.serverPieceIds ?? []),
        ...(intent.libraryModuleIds ?? []),
        ...(intent.publicationPieceIds ?? []),
      ]) {
        if (!artifacts.has(id)) throw new TypeError(`publication omits required artifact ${id}`);
      }
      for (const artifact of ecosystemArtifacts) {
        if (!artifacts.has(artifact.id))
          throw new TypeError(`publication omits ecosystem artifact ${artifact.id}`);
      }
      retained.set(
        prepared,
        Object.freeze({ intent, artifacts: Object.freeze([...artifacts.values()]) }),
      );
      basisIntent = intent;
      return intent;
    },
    artifacts({ prepared, intent }) {
      const current = retained.get(prepared);
      if (
        current === undefined ||
        projectDeliveryIntentV4(current.intent).intentId !== intent.intentId
      ) {
        throw new TypeError("delivery artifacts require their exact prepared intent");
      }
      retained.delete(prepared);
      return current.artifacts;
    },
  });
}

type DraftDerivedFilesParameters = Parameters<
  ProjectRevisionPreparerCompositionV1["draftDerivedFiles"]
>;
type DraftDerivedFilesRequest = DraftDerivedFilesParameters[0];

export interface ProjectAuthoringHostV2 {
  readonly authoring: ProjectAuthoring;
  readonly recovery: Pick<ProjectAuthoringCoordinator, "recoverAccepted" | "recoverNative">;
  readonly inspection: (snapshot: ProjectSnapshotV3) => Promise<ProjectAcceptedInspectionAttemptV2>;
  /** Package-private NF projection of the same exact accepted inspection. */
  readonly acceptedNormProject: (
    snapshot: ProjectSnapshotV3,
  ) => Promise<ProjectAcceptedNormProjectAttemptV1>;
  /** Package-private NF of a draft against `change`'s basis, or null to normalize it whole. */
  readonly draftNormProject: (
    change: DraftDerivedFilesRequest["change"],
    derivationContext: DraftDerivedFilesRequest["derivationContext"],
    reportSystemFaults: DraftDerivedFilesParameters[2],
  ) => Promise<NormProject | null>;
  /** Package-private projection from an authentic prepared candidate or accepted no-op basis. */
  readonly previewFacts: (
    subject: Parameters<ProjectAuthoring["commit"]>[0] | ProjectSnapshotV3,
  ) => Promise<ProjectAuthoringPreviewFactsV2>;
  /**
   * Package-private: what each of a prepared candidate's confirmation reasons is about, from its
   * own policy facts (`admissionReasonSubjectsV1`); empty when its gate asks for none. Undefined
   * when the candidate has no authentic handoff or a reason has no subject: such a reason is not
   * covered. Release is not seen here: the source target's `live` check enforces it.
   */
  readonly admissionReasonSubjects: (
    candidate: Parameters<ProjectAuthoring["commit"]>[0],
  ) => readonly AdmissionReasonSubjectV1[] | undefined;
  /** Package-private retained material; a copied or disposed preparation has no authority. */
  readonly preparedPreviewMaterial?: (
    candidate: Parameters<ProjectAuthoring["commit"]>[0],
  ) => PreparedRevisionHandoffV1 | undefined;
  /**
   * Attachment support of the current accepted revision when it has attachment hooks on, else
   * undefined.
   */
  readonly acceptedAttachmentSupport?: ProjectRevisionPreparerCompositionV1["acceptedAttachmentSupport"];
  acceptedSnapshot(): ProjectSnapshotV3 | null;
  /**
   * The first and last authored lines of top-level statement `statement` of `modulePath` at the
   * accepted revision `accepted` names. Synchronous and outside the lifecycle queue: it reads the
   * retained facts only while that revision is the current accepted one, else undefined.
   */
  readonly acceptedStatementLines?: (
    accepted: Pick<AcceptedProjectRevisionV3, "acceptedRevisionId" | "acceptedRecordId">,
    modulePath: string,
    statement: number,
  ) => ReturnType<typeof nfStatementLinesV1>;
  /**
   * The paths among `paths`, in their order, whose module declares a top-level component
   * (`DerivedModule.componentNodes`) at the accepted record `acceptedRecordId`. Synchronous and
   * outside the lifecycle queue: it reads the retained facts only while that record is the current
   * accepted one, else undefined.
   */
  readonly acceptedComponentPaths?: (
    acceptedRecordId: string,
    paths: readonly string[],
  ) => readonly string[] | undefined;
  /**
   * The file-page structure the accepted image binds (`routing.pages: "files"`) at the accepted
   * record `acceptedRecordId`. Synchronous and outside the lifecycle queue: it reads the retained
   * facts only while that record is the current accepted one, else undefined; undefined without
   * file pages.
   */
  readonly acceptedFilePages?: (acceptedRecordId: string) => NativeFileRoutePagesV1 | undefined;
  /** Canonical roster from the retained authenticated accepted fact basis. */
  readonly acceptedAuthoredSiteRoster: (
    snapshot?: ProjectSnapshotV3,
  ) => Promise<ProjectAcceptedAuthoredSiteRosterAttemptV2>;
  /** The project's installed Solid declarations: template fills and the component type port read them. */
  readonly installedPackageTypes?: InstalledPackageTypesV1;
  /** Hold the commit queue through source reads and durable decision retention.
   * The callback must not call queued authoring/recovery/inspection methods. */
  settleDecision<T>(operation: (snapshot: ProjectSnapshotV3 | null) => Promise<T>): Promise<T>;
  /** Write the current accepted revision's restart analysis snapshot before close. */
  flushAnalysisSnapshot: ProjectRevisionPreparerCompositionV1["flushAnalysisSnapshot"];
  /**
   * Queue the last commit's remaining fact retention on the host queue
   * (`settleAcceptedRetention`); delivery calls it once the revision is served.
   */
  settleAcceptedRetention(): void;
  /** Open the installed checker over the recovered accepted revision, outside the host queue. */
  openAcceptedChecker: ProjectRevisionPreparerCompositionV1["openAcceptedChecker"];
  /** Derive the server-analysis parts a restore left to their first read, outside the host queue. */
  materializeServerAnalysisParts: ProjectRevisionPreparerCompositionV1["materializeServerAnalysisParts"];
}

export interface ProjectAuthoringReadinessGateV1 {
  readonly host: ProjectAuthoringHostV2;
  activate(): void;
}

function acceptedSnapshotFromHistory(
  history: Pick<NativeAcceptedProjectHistory, "accepted">,
): ProjectSnapshotV3 | null {
  const accepted = history.accepted();
  return accepted === null
    ? null
    : Object.freeze({
        revision: 3,
        accepted: Object.freeze({
          acceptedRevisionId: accepted.acceptedRevisionId,
          acceptedRecordId: accepted.acceptedRecordId,
        }),
        head: Object.freeze({ ...accepted.head }),
        derivationContextId: accepted.derivationAuthority.derivationContextId,
      });
}

/**
 * The readiness gate's refusal before activation. The workspace binding's
 * priming capture reaches the gate by construction and repeats the refused work
 * when it resumes after activation, so this refusal is not a save result.
 */
export class ProjectAuthoringNotReadyError extends TypeError {
  constructor() {
    super("project authoring is not ready");
    this.name = "ProjectAuthoringNotReadyError";
  }
}

/**
 * Keep the native workspace observer from entering compiler recovery while the
 * exact accepted serving closure is being restored. The gate is process-local;
 * it owns no accepted or analysis state.
 */
export function createProjectAuthoringReadinessGateV1(
  delegate: ProjectAuthoringHostV2,
  history: Pick<NativeAcceptedProjectHistory, "accepted">,
): ProjectAuthoringReadinessGateV1 {
  let active = false;
  const requireActive = (): void => {
    if (!active) throw new ProjectAuthoringNotReadyError();
  };
  const authoring = Object.freeze<ProjectAuthoring>({
    configureOperations: (service) => delegate.authoring.configureOperations!(service),
    assess(request, signal) {
      requireActive();
      return delegate.authoring.assess(request, signal);
    },
    commit(candidate, confirmation, signal, origin, revisionMetadata, invocation, overlap) {
      requireActive();
      return delegate.authoring.commit(
        candidate,
        confirmation,
        signal,
        origin,
        revisionMetadata,
        invocation,
        overlap,
      );
    },
  });
  bindProjectAuthoringAttemptLifecycleV1(authoring, delegate.authoring, (operation) => operation());
  return Object.freeze({
    host: Object.freeze<ProjectAuthoringHostV2>({
      authoring,
      recovery: Object.freeze({
        recoverAccepted(request, signal) {
          requireActive();
          return delegate.recovery.recoverAccepted(request, signal);
        },
        recoverNative(request, signal) {
          requireActive();
          return delegate.recovery.recoverNative(request, signal);
        },
      }),
      inspection(snapshot) {
        requireActive();
        return delegate.inspection(snapshot);
      },
      acceptedNormProject(snapshot) {
        requireActive();
        return delegate.acceptedNormProject(snapshot);
      },
      draftNormProject(change, derivationContext, reportSystemFaults) {
        requireActive();
        return delegate.draftNormProject(change, derivationContext, reportSystemFaults);
      },
      previewFacts(subject) {
        requireActive();
        return delegate.previewFacts(subject);
      },
      admissionReasonSubjects(candidate) {
        requireActive();
        return delegate.admissionReasonSubjects(candidate);
      },
      preparedPreviewMaterial(candidate) {
        requireActive();
        return delegate.preparedPreviewMaterial?.(candidate);
      },
      acceptedAttachmentSupport(accepted) {
        requireActive();
        return delegate.acceptedAttachmentSupport?.(accepted);
      },
      // Native startup needs an exact read-only basis before authoring recovery
      // is admitted. After activation the recovered host owns the projection.
      acceptedSnapshot: () =>
        active ? delegate.acceptedSnapshot() : acceptedSnapshotFromHistory(history),
      acceptedAuthoredSiteRoster(snapshot) {
        requireActive();
        return delegate.acceptedAuthoredSiteRoster(snapshot);
      },
      ...(delegate.installedPackageTypes === undefined
        ? {}
        : { installedPackageTypes: delegate.installedPackageTypes }),
      settleDecision(operation) {
        requireActive();
        return delegate.settleDecision(operation);
      },
      flushAnalysisSnapshot: () => delegate.flushAnalysisSnapshot(),
      settleAcceptedRetention: () => delegate.settleAcceptedRetention(),
      openAcceptedChecker: (signal) => delegate.openAcceptedChecker(signal),
      materializeServerAnalysisParts: (signal) => delegate.materializeServerAnalysisParts(signal),
    }),
    activate() {
      active = true;
    },
  });
}

export interface ProjectAuthoringMutationGateV1 {
  /** The host whose gate mutations wait while an exclusive operation runs. */
  readonly host: ProjectAuthoringHostV2;
  /**
   * Run `operation` with no other gate mutation in flight: mutations already
   * running finish first, later ones wait until it settles. It receives the ungated host, so its
   * own assessment and commit do not wait on themselves; work it awaits must not enter the gate.
   */
  exclusive<T>(operation: (host: ProjectAuthoringHostV2) => Promise<T>): Promise<T>;
  /**
   * Run `operation` as a gate mutation the host does not see: an accepted delivery or a program
   * save, which read the serving dependency state. Work a mutation awaits must not enter the gate
   * again: it would wait for an exclusive operation that waits for the mutation.
   */
  shared<T>(operation: () => Promise<T>): Promise<T>;
  /**
   * Run `operation` as a shared mutation at once, never waiting for an exclusive one: only work a
   * running shared mutation starts and then waits for (a save's delivery its commit's history
   * write waits for), which an exclusive operation already waits for.
   */
  joined<T>(operation: () => Promise<T>): Promise<T>;
}

/**
 * The gate's counting: `shared` mutations run together; `exclusive` waits
 * until the running ones settle and holds later ones until it settles. The gate keeps no async
 * context, which the browser runtime does not carry across `await`: it
 * cannot tell work a holder starts from other work, so that work waits like any other. Work a
 * holder awaits therefore runs ungated, as the exclusive operation's host does. Each mutation,
 * waiting included, holds `idle` busy, so the service's idle work never runs during one.
 */
export function createMutationGateCounterV1(idle: ServiceIdleV1 = serviceIdle): {
  shared<T>(operation: () => Promise<T>): Promise<T>;
  joined<T>(operation: () => Promise<T>): Promise<T>;
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
} {
  let running = 0;
  let drained: (() => void) | undefined;
  /** Settles when no exclusive operation holds or waits for the gate. */
  let open: Promise<void> = Promise.resolve();
  let exclusiveTail: Promise<void> = Promise.resolve();
  const shared = async <T>(operation: () => Promise<T>): Promise<T> => {
    const release = idle.busy();
    try {
      for (let observed = open; ; observed = open) {
        await observed;
        if (observed === open) break;
      }
      running += 1;
      try {
        return await operation();
      } finally {
        running -= 1;
        if (running === 0) drained?.();
      }
    } finally {
      release();
    }
  };
  const joined = async <T>(operation: () => Promise<T>): Promise<T> => {
    // Outside a shared mutation nothing it waits for holds the gate: it joins as `shared` does.
    if (running === 0) return shared(operation);
    const release = idle.busy();
    running += 1;
    try {
      return await operation();
    } finally {
      running -= 1;
      if (running === 0) drained?.();
      release();
    }
  };
  const exclusive = <T>(operation: () => Promise<T>): Promise<T> => {
    const idleDone = idle.busy();
    const turn = exclusiveTail.then(async () => {
      let release!: () => void;
      open = new Promise<void>((resolve) => {
        release = resolve;
      });
      try {
        if (running > 0)
          await new Promise<void>((resolve) => {
            drained = resolve;
          });
        drained = undefined;
        return await operation();
      } finally {
        release();
      }
    });
    exclusiveTail = turn.then(
      () => undefined,
      () => undefined,
    );
    void exclusiveTail.then(idleDone);
    return turn;
  };
  return Object.freeze({ shared, joined, exclusive });
}

/**
 * Serializes a dependency change with every other gate mutation. Assessment, commit and recovery
 * share the gate; a dependency change holds it exclusively, so no patch is type-checked against a
 * candidate dependency state or prepared under one identity and committed under another. Reads
 * pass through.
 */
export function createProjectAuthoringMutationGateV1(
  delegate: ProjectAuthoringHostV2,
  options: {
    /**
     * Awaited before every gated commit enters the gate: the tails of deliveries already answered
     * at `serving` (`AnsweredDeliveriesV1.drained`). An exclusive operation needs no wait, since
     * those tails run as shared mutations it already waits for.
     */
    readonly beforeCommit?: () => Promise<void>;
  } = {},
): ProjectAuthoringMutationGateV1 {
  const counter = createMutationGateCounterV1();
  const shared = counter.shared;
  const joined = counter.joined;
  const exclusive = <T>(operation: (host: ProjectAuthoringHostV2) => Promise<T>): Promise<T> =>
    counter.exclusive(() => operation(delegate));
  const beforeCommit = options.beforeCommit;
  const authoring = Object.freeze<ProjectAuthoring>({
    configureOperations: (service) => delegate.authoring.configureOperations!(service),
    assess: (request, signal) => shared(() => delegate.authoring.assess(request, signal)),
    commit: async (
      candidate,
      confirmation,
      signal,
      origin,
      revisionMetadata,
      invocation,
      overlap,
    ) => {
      await beforeCommit?.();
      return shared(() =>
        delegate.authoring.commit(
          candidate,
          confirmation,
          signal,
          origin,
          revisionMetadata,
          invocation,
          overlap,
        ),
      );
    },
  });
  bindProjectAuthoringAttemptLifecycleV1(authoring, delegate.authoring, (operation) => operation());
  const host = Object.freeze<ProjectAuthoringHostV2>({
    ...delegate,
    authoring,
    recovery: Object.freeze({
      recoverAccepted: (request, signal) =>
        shared(() => delegate.recovery.recoverAccepted(request, signal)),
      recoverNative: (request, signal) =>
        shared(() => delegate.recovery.recoverNative(request, signal)),
    }),
    acceptedSnapshot: () => delegate.acceptedSnapshot(),
    settleDecision: (operation) => shared(() => delegate.settleDecision(operation)),
    flushAnalysisSnapshot: () => delegate.flushAnalysisSnapshot(),
    settleAcceptedRetention: () => delegate.settleAcceptedRetention(),
    // A dependency change rewrites node_modules and closes the checker it replaces, so it waits for
    // an open and an open waits for it. Reads and other shared mutations do not wait.
    openAcceptedChecker: (signal) => shared(() => delegate.openAcceptedChecker(signal)),
    // Each part derives once whichever reads it first, so this joins no queue.
    materializeServerAnalysisParts: (signal) => delegate.materializeServerAnalysisParts(signal),
  });
  return Object.freeze({ host, exclusive, shared, joined });
}

interface ProjectAuthoringPreviewSourceRowV2 {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly contentHash: `b3:${string}`;
}

interface ProjectAuthoringPreviewFactsV2 {
  readonly snapshot: ProjectSnapshotV3;
  readonly before: readonly ProjectAuthoringPreviewSourceRowV2[];
  readonly after: readonly ProjectAuthoringPreviewSourceRowV2[];
  /** Present only with `authoring.previewImpact`. */
  readonly impact?: ServedImpactDeltaV1;
  readonly diagnostics: readonly GateDiagnostic[];
  readonly confirmation:
    | { readonly required: false }
    | {
        readonly required: true;
        readonly reasons: readonly [string, ...string[]];
      };
}

type ProjectAcceptedInspectionAttemptV2 =
  | { readonly kind: "available" }
  | { readonly kind: "stale" }
  | { readonly kind: "cold-required"; readonly reason: "accepted-facts-missing" };

type ProjectAcceptedNormProjectAttemptV1 =
  | {
      readonly kind: "available";
      readonly snapshot: ProjectSnapshotV3;
      readonly project: NormProject;
    }
  | Exclude<ProjectAcceptedInspectionAttemptV2, { readonly kind: "available" }>;

type ProjectAcceptedAuthoredSiteRosterAttemptV2 =
  | {
      readonly kind: "available";
      readonly snapshot: ProjectSnapshotV3;
      readonly roster: AuthoredSiteRoster;
      readonly sourceComments: readonly SourceCommentTableV1[];
      /** The revision's NF, which the gate prepared: the object `acceptedNormProject` serves. */
      readonly project: NormProject;
      /** The accepted image's file-page structure under `routing.pages: "files"`. */
      readonly filePages?: NativeFileRoutePagesV1;
    }
  | { readonly kind: "stale" }
  | { readonly kind: "cold-required"; readonly reason: "accepted-facts-missing" }
  | { readonly kind: "unbound" };

/** Authoring host composition; only the production constructors select this host. */
export function createProjectAuthoringHostV2(input: {
  readonly session: ProjectAuthoringSessionFifo;
  readonly history: NativeAcceptedProjectHistory;
  readonly authorities: Pick<
    ProjectSessionAuthorities,
    "tenantId" | "clientEcosystemBuilder" | "solidCatalog"
  > &
    Readonly<{
      createCheckerBackend:
        | ProjectInstalledCheckerBackendFactoryV1
        | ProjectInstalledCheckerBackendSelectorV1;
      /** The project's dependency state; absent, server code may import only release packages. */
      projectDependencies?: ProjectSessionAuthorities["projectDependencies"];
      /**
       * The bare import rule of the current dependency state, when it can change while the host
       * lives; otherwise derived once from `projectDependencies`.
       */
      bareImports?: BareImportRule;
      /**
       * The URL import rule of the current dependency state; otherwise
       * derived once from `projectDependencies` for a local project, absent without them.
       */
      urlImports?: UrlImportRule;
    }>;
  readonly producers: Omit<
    Parameters<typeof createProjectOwnerProviderV1>[0],
    "tenantId" | "clientEcosystemBuilder" | "sourceRosterHead"
  >;
  readonly style: Parameters<typeof createT3fColdStyleCorpusProvider>[0] &
    Pick<
      Parameters<typeof createPinnedColdStyleRuntime>[0],
      | "cssTransformProvider"
      | "classScannerProvider"
      | "loadClassScannerProvider"
      | "loadCssTransformProvider"
      | "catalogContract"
    >;
  readonly policy: FinalAuthoringPolicyAuthorityV1;
  readonly delivery: ProjectAuthoringDeliveryEnvironmentV2;
  /** Effective source repair preference. Absent is off. */
  readonly autoRepair?: boolean;
  /** Effective source reprint preference. Absent is off. */
  readonly autoReprint?: boolean;
  /** `authoring.previewImpact`: a dry run computes its project impact. Absent is off. */
  readonly previewImpact?: boolean;
  /** The project's installed Solid declarations, served on the host. */
  readonly installedPackageTypes?: InstalledPackageTypesV1;
}): ProjectAuthoringHostV2 {
  type StyleMaterial = Extract<
    Awaited<
      ReturnType<
        ReturnType<typeof createAcceptedHistoryPreparationAdaptersV1>["recovery"]["loadStyle"]
      >
    >,
    { kind: "loaded" }
  >["material"];
  type PreparationHistoryScope = {
    observe: (row: ProjectAuthoringHistoryWorkV2) => void;
    styles: Map<string, StyleMaterial>;
    /** One load per accepted revision within a preparation; material is immutable. */
    revisions: Map<string, ReturnType<AcceptedProjectHistory["loadAcceptedRevision"]>>;
  };
  const historyScope = new AsyncLocalStorage<PreparationHistoryScope>();
  // The browser host runs preparation through its serialized lifecycle queue.
  // Its JS provider loses ALS across awaits, so only that host uses a bounded
  // per-preparation slot; it is cleared before the next queued operation starts.
  const browserHistoryScope = input.producers.contextMode === "explicit-browser";
  let activeBrowserHistoryScope: PreparationHistoryScope | undefined;
  const currentHistoryScope = (): PreparationHistoryScope | undefined =>
    browserHistoryScope ? activeBrowserHistoryScope : historyScope.getStore();
  const styleKey = (occurrence: { acceptedRevisionId: string; acceptedRecordId: string }) =>
    `${occurrence.acceptedRevisionId}/${occurrence.acceptedRecordId}`;
  const styleMaterialKey = (occurrence: {
    acceptedRevisionId: string;
    acceptedRecordId: string;
    acceptedStyleStateId: string;
  }) =>
    JSON.stringify([
      occurrence.acceptedRevisionId,
      occurrence.acceptedRecordId,
      occurrence.acceptedStyleStateId,
    ]);
  const observedHistory: AcceptedProjectHistory &
    Pick<
      NativeAcceptedProjectHistory,
      | "loadAcceptedTransitionEndpoint"
      | "loadAcceptedTransitionAuthority"
      | "loadAnalysisSnapshot"
      | "writeAnalysisSnapshot"
    > = {
    accepted: () => input.history.accepted(),
    lookupAcceptedAssessment: (...args) => input.history.lookupAcceptedAssessment(...args),
    lookupInvocation: (id) => input.history.lookupInvocation(id),
    lookupRevisionInvocation: (selector) => input.history.lookupRevisionInvocation(selector),
    readSourcePaths: (...args) => input.history.readSourcePaths(...args),
    projectOccurrence: (...args) => input.history.projectOccurrence(...args),
    commit: (...args) => input.history.commit(...args),
    recover: () => input.history.recover(),
    checkpoint: () => input.history.checkpoint(),
    writeCatalogRecords: (rows) => input.history.writeCatalogRecords(rows),
    readCatalogRecords: (digests) => input.history.readCatalogRecords(digests),
    loadAcceptedRevision(selector) {
      const scope = currentHistoryScope();
      const key = styleKey(selector);
      const retained = scope?.revisions.get(key);
      if (retained !== undefined) return retained;
      const loading = input.history.loadAcceptedRevision(selector).then((result) => {
        scope?.observe({ phase: "preparation-material", work: result.work });
        return result;
      });
      scope?.revisions.set(key, loading);
      return loading;
    },
    async loadAcceptedTransitionEndpoint(endpoint) {
      const scope = currentHistoryScope();
      const result = await input.history.loadAcceptedTransitionEndpoint(endpoint);
      scope?.observe({ phase: "preparation-material", work: result.work });
      return result;
    },
    async loadAcceptedTransitionAuthority(endpoint) {
      const scope = currentHistoryScope();
      const result = await input.history.loadAcceptedTransitionAuthority(endpoint);
      scope?.observe({ phase: "preparation-material", work: result.work });
      return result;
    },
    async loadAnalysisSnapshot(selector) {
      const scope = currentHistoryScope();
      const result = await input.history.loadAnalysisSnapshot(selector);
      scope?.observe({ phase: "preparation-material", work: result.work });
      return result;
    },
    writeAnalysisSnapshot: (snapshot) => input.history.writeAnalysisSnapshot(snapshot),
  };
  const adapters = createAcceptedHistoryPreparationAdaptersV1(observedHistory);
  const recovery = {
    ...adapters.recovery,
    async loadStyle(...args: Parameters<typeof adapters.recovery.loadStyle>) {
      const scope = currentHistoryScope();
      const result = await adapters.recovery.loadStyle(...args);
      if (result.kind === "loaded")
        scope?.styles.set(
          styleMaterialKey({
            acceptedRevisionId: result.material.acceptedRevisionId,
            acceptedRecordId: result.material.acceptedRecordId,
            acceptedStyleStateId: result.material.acceptedStyleState.acceptedStyleStateId,
          }),
          result.material,
        );
      return result;
    },
  };
  const withPreparationHistoryWork: ProjectPreparationHistoryWorkScopeV2 = (observe, operation) => {
    const scope: PreparationHistoryScope = { observe, styles: new Map(), revisions: new Map() };
    if (!browserHistoryScope) return historyScope.run(scope, operation);
    if (activeBrowserHistoryScope !== undefined) {
      throw new TypeError("browser preparation history scope already has an active owner");
    }
    activeBrowserHistoryScope = scope;
    return (async () => {
      try {
        return await operation();
      } finally {
        activeBrowserHistoryScope = undefined;
      }
    })();
  };
  /**
   * The style owners (`native`, `admitted`, `catalogContract`) are replaceable
   * session state, read from `input.style` at each call. One engine and project style provider
   * serve the session; the pinned runtime and the corpus selection are built per owner. New work
   * runs on the serving owner; a frontier stays with the runtime that compiled it, and an accepted
   * corpus selected under a replaced owner is selected again, as after a restart.
   */
  type StyleOwner = Readonly<{
    native: typeof input.style.native;
    admitted: typeof input.style.admitted;
    catalogContract: typeof input.style.catalogContract;
    runtime: PinnedColdStyleRuntime;
    corpus: ReturnType<typeof createT3fColdStyleCorpusProvider>;
  }>;
  // By owner identity, so a reverted adoption serves the runtime that holds its accepted frontiers.
  const styleOwners = new WeakMap<object, WeakMap<object, WeakMap<object, StyleOwner>>>();
  const servingStyle = (): StyleOwner => {
    const { native, admitted, catalogContract } = input.style;
    let byAdmitted = styleOwners.get(native);
    if (byAdmitted === undefined) styleOwners.set(native, (byAdmitted = new WeakMap()));
    let byContract = byAdmitted.get(admitted);
    if (byContract === undefined) byAdmitted.set(admitted, (byContract = new WeakMap()));
    const found = byContract.get(catalogContract);
    if (found !== undefined) return found;
    const styleOwner: StyleOwner = Object.freeze({
      native,
      admitted,
      catalogContract,
      runtime: createPinnedColdStyleRuntime({
        native,
        admitted,
        catalogContract,
        cssTransformProvider: input.style.cssTransformProvider,
        classScannerProvider: input.style.classScannerProvider,
        loadClassScannerProvider: input.style.loadClassScannerProvider,
        loadCssTransformProvider: input.style.loadCssTransformProvider,
      }),
      corpus: createT3fColdStyleCorpusProvider({
        candidateDiscovery: input.style.candidateDiscovery,
        provenance: input.style.provenance,
        native,
        admitted,
        catalogContract,
        ...(input.producers.preferredModule === undefined
          ? {}
          : { preferredModule: input.producers.preferredModule }),
      }),
    });
    byContract.set(catalogContract, styleOwner);
    return styleOwner;
  };
  const frontierRuntimes = new WeakMap<object, PinnedColdStyleRuntime>();
  const runtimeOf = (frontier: object): PinnedColdStyleRuntime =>
    frontierRuntimes.get(frontier) ?? servingStyle().runtime;
  const compiledBy = <T extends { readonly ok: boolean }>(
    runtime: PinnedColdStyleRuntime,
    attempt: T,
  ): T => {
    if (attempt.ok)
      frontierRuntimes.set((attempt as unknown as { readonly frontier: object }).frontier, runtime);
    return attempt;
  };
  const runtime: PinnedColdStyleRuntime = Object.freeze({
    discover: (...args) => servingStyle().runtime.discover(...args),
    discoverWarm: (...args) => servingStyle().runtime.discoverWarm(...args),
    async compile(...args) {
      const serving = servingStyle().runtime;
      return compiledBy(serving, await serving.compile(...args));
    },
    async compileWarm(...args) {
      const serving = servingStyle().runtime;
      return compiledBy(serving, await serving.compileWarm(...args));
    },
    discardFrontier: (frontier) => runtimeOf(frontier).discardFrontier(frontier),
    promoteFrontier: (frontier, acceptedRevisionId) =>
      runtimeOf(frontier).promoteFrontier(frontier, acceptedRevisionId),
    discardAcceptedFrontier: (acceptedRevisionId) =>
      servingStyle().runtime.discardAcceptedFrontier(acceptedRevisionId),
    rekeyAcceptedFrontier: (...args) => servingStyle().runtime.rekeyAcceptedFrontier(...args),
    acceptedFrontierCount: () => servingStyle().runtime.acceptedFrontierCount(),
    prospectiveFrontierCount: () => servingStyle().runtime.prospectiveFrontierCount(),
  } satisfies PinnedColdStyleRuntime);
  const corpusOwners = new WeakMap<object, StyleOwner>();
  const selectedBy = <T extends { readonly kind: string }>(owner: StyleOwner, attempt: T): T => {
    if (attempt.kind === "selected")
      corpusOwners.set((attempt as unknown as { readonly corpus: object }).corpus, owner);
    return attempt;
  };
  type CorpusProvider = ReturnType<typeof createT3fColdStyleCorpusProvider>;
  const corpus: CorpusProvider = Object.freeze({
    async select(facts: Parameters<CorpusProvider["select"]>[0], signal: AbortSignal) {
      const owner = servingStyle();
      return selectedBy(owner, await owner.corpus.select(facts, signal));
    },
    async warmSelect(
      request: Parameters<NonNullable<CorpusProvider["warmSelect"]>>[0],
      signal: AbortSignal,
    ) {
      const owner = servingStyle();
      const selectedUnder = corpusOwners.get(request.acceptedCorpus);
      return selectedBy(
        owner,
        selectedUnder !== undefined && selectedUnder !== owner
          ? await owner.corpus.select(request.prospective, signal)
          : await owner.corpus.warmSelect!(request, signal),
      );
    },
  });
  const engine = createColdStyleProvider({
    ...runtime,
    async loadAccepted(occurrence) {
      const material = currentHistoryScope()?.styles.get(styleMaterialKey(occurrence));
      if (material?.acceptedStyleState.acceptedStyleStateId === occurrence.acceptedStyleStateId) {
        return { kind: "loaded", material };
      }
      return {
        kind: "held",
        diagnostics: [
          {
            code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
            fault: "system",
            message: "style recovery requires the exact history-loaded occurrence material",
            repair: { id: "report-system-fault", params: { component: "project-authoring-host" } },
          },
        ],
      };
    },
  });
  const styleProvider = createProjectColdStyleProvider({ corpus, style: engine });
  // One fact-page budget for the preparer's facts and the producers' retained pieces.
  const analysisCache = createProjectAnalysisCacheOwnerV1();
  const preparation = createProjectRevisionPreparer({
    ...adapters,
    analysisCache,
    ...(input.authorities.urlImports !== undefined
      ? { urlImports: input.authorities.urlImports }
      : input.authorities.projectDependencies === undefined
        ? {}
        : {
            urlImports: urlImportRuleOf(input.authorities.projectDependencies, "local"),
          }),
    installedChecker: input.authorities.createCheckerBackend,
    recovery,
    owners: createProjectOwnerProviderV1({
      ...input.producers,
      tenantId: input.authorities.tenantId,
      ...(input.authorities.bareImports !== undefined
        ? { bareImports: input.authorities.bareImports }
        : input.authorities.projectDependencies === undefined
          ? {}
          : {
              bareImports: bareImportRuleOf(input.authorities.projectDependencies),
            }),
      analysisCache,
      // The accepted delivery material decides a reconstruction's owner roots;
      // the current delivery setting does not. The server artifact records the
      // UI carrier. The client's ecosystem roster records Helm root:
      // project source cannot import `karst/helm`, so only the generated
      // root requests it.
      acceptedDelivery: async (accepted) => {
        if (accepted.deliveryIntentId === undefined) return undefined;
        const loaded = await observedHistory.loadAcceptedRevision({
          acceptedRevisionId: accepted.acceptedRevisionId,
          acceptedRecordId: accepted.acceptedRecordId,
        });
        if (loaded.kind !== "loaded") {
          throw new TypeError("accepted reconstruction could not load its delivery material");
        }
        const intent = loaded.material.deliveryIntent;
        if (intent?.intentId !== accepted.deliveryIntentId) {
          throw new TypeError("accepted delivery material lacks its delivery intent");
        }
        const server = loaded.material.sidecars.find(
          (sidecar) => sidecar.kind === "artifact" && sidecar.id === intent.serverArtifactId,
        );
        if (server === undefined) {
          throw new TypeError("accepted delivery material lacks its server artifact");
        }
        // History verified these bytes against the accepted id; only field presence is read.
        const serverFields = acceptedServerArtifactFieldsOf(server.bytes);
        const clientModuleHash = acceptedServedClientModuleHash(
          loaded.material.sidecars,
          intent.servingContractId,
        );
        return Object.freeze({
          clientHash: intent.clientArtifactId,
          ...(clientModuleHash === null ? {} : { clientModuleHash }),
          authoredSourceMaps: accepted.admissionConfiguration.authoredSourceMaps === true,
          uiArtifact: serverFields.has("uiArtifact"),
          helmRoot:
            intent.ecosystem?.sortedRequestedSpecifiers.includes(HELM_ROOT_SPECIFIER) === true,
        });
      },
      sourceRosterHead: async (normalizedProjectRevisionId) => {
        let accepted = input.history.accepted();
        if (accepted !== null) {
          return Object.freeze({
            sessionId: accepted.head.sessionId,
            walEpoch: accepted.head.walEpoch,
            seq: accepted.head.seq + 1,
            projectId: normalizedProjectRevisionId,
          });
        }
        const attempt = await input.history.checkpoint();
        if (attempt.kind !== "checkpoint") {
          throw new TypeError(
            "client compiler could not bind the successor roster to accepted history",
          );
        }
        accepted = input.history.accepted();
        if (accepted !== null) {
          return Object.freeze({
            sessionId: accepted.head.sessionId,
            walEpoch: accepted.head.walEpoch,
            seq: accepted.head.seq + 1,
            projectId: normalizedProjectRevisionId,
          });
        }
        const { checkpoint } = attempt;
        if (checkpoint.head !== null) {
          throw new TypeError(
            "opening compiler history checkpoint unexpectedly names an accepted head",
          );
        }
        return Object.freeze({
          sessionId: checkpoint.sessionId,
          walEpoch: checkpoint.walEpoch,
          seq: 0,
          projectId: normalizedProjectRevisionId,
        });
      },
      ...(input.authorities.clientEcosystemBuilder === undefined
        ? {}
        : {
            clientEcosystemBuilder: input.authorities.clientEcosystemBuilder,
          }),
    }),
    solidCatalog: input.authorities.solidCatalog,
    style: styleProvider,
    autoRepair: input.autoRepair === true,
    autoReprint: input.autoReprint === true,
  });
  const coordinator = createProjectAuthoring({
    history: input.history,
    preparation,
    policy: input.policy,
    delivery: createHostDeliveryBuilder(preparation, input.delivery, styleProvider),
    withPreparationHistoryWork,
  });
  const bound = input.session.bindProjectAuthoring(coordinator);
  let tail: Promise<void> = Promise.resolve();
  const serialized = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = tail.then(operation);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const bindSnapshot = (snapshot: ProjectSnapshotV3): ProjectSnapshotV3 =>
    decodeProjectSnapshotV3(encodeProjectSnapshotV3(snapshot));
  type DerivedFiles = readonly Parameters<typeof normalizedSourceFileForDerivedV1>[0][];
  const normProjectOfDerived = (files: DerivedFiles): NormProject =>
    Object.freeze({
      files: Object.freeze(files.map(normalizedSourceFileForDerivedV1)),
      autofixCount: 0,
      rewrites: Object.freeze([]),
      classDegrades: Object.freeze([]),
    });
  /**
   * One frozen NF object per retained accepted derivation (its frozen `derived.files`), so a reader
   * that keys reuse on the NF object (`applicationProjectionAtV1`) finds it again at that revision.
   */
  const acceptedNorms = new WeakMap<DerivedFiles, NormProject>();
  const acceptedNormOf = (files: DerivedFiles): NormProject => {
    let project = acceptedNorms.get(files);
    if (project === undefined) acceptedNorms.set(files, (project = normProjectOfDerived(files)));
    return project;
  };
  type PreviewFactSet = Pick<CompleteColdFactsV1, "source" | "derived" | "admissionConfiguration">;
  const indexFromFacts = (facts: PreviewFactSet, snapshot: ProjectSnapshotV3): AuthoredIndex => {
    const leaves = new Map(
      facts.source.nodes.flatMap((node) =>
        node.nodeKind === "leaf" ? [[node.path, node] as const] : [],
      ),
    );
    const stylesheets = facts.source.source.files
      .filter((file) => file.kind === "stylesheet")
      .map((file) => {
        const leaf = leaves.get(file.path);
        if (
          leaf === undefined ||
          leaf.kind !== "stylesheet" ||
          leaf.byteLength !== file.bytes.byteLength
        ) {
          throw new TypeError("accepted stylesheet source does not match its retained leaf");
        }
        return Object.freeze({ path: file.path, contentId: leaf.contentId });
      });
    return buildAuthoredIndex(facts.derived, snapshot, Object.freeze(stylesheets));
  };
  const matrixFor = (facts: PreviewFactSet, snapshot: ProjectSnapshotV3) => {
    const index = indexFromFacts(facts, snapshot);
    return Object.freeze({
      index,
      matrix: phase1AuthoredImpactMatrix(
        index,
        facts.derived,
        // Off mode runs no effects analysis: signature axes report a declared limitation.
        effectsAnalysisEnabledV1(facts.admissionConfiguration)
          ? projectAuthoringImpactEffectsV1(facts.derived)
          : null,
        Object.freeze({ has: (name: string) => input.authorities.solidCatalog.hasComponent(name) }),
      ),
    });
  };
  const previewSourceRows = async (
    facts: PreviewFactSet,
  ): Promise<readonly ProjectAuthoringPreviewSourceRowV2[]> =>
    Object.freeze(
      await Promise.all(
        facts.source.source.files.map(async (file) =>
          Object.freeze({
            path: file.path,
            bytes: Uint8Array.from(file.bytes),
            contentHash: await sourceContentHash(file.bytes),
          }),
        ),
      ),
    );
  const inspectAccepted = (snapshot: ProjectSnapshotV3): ProjectAcceptedInspectionAttemptV2 => {
    const selected = preparation.acceptedInspection(snapshot);
    if (selected.kind !== "available") return selected;
    return Object.freeze({ kind: "available" as const });
  };
  const acceptedSnapshot = (): ProjectSnapshotV3 | null => {
    return acceptedSnapshotFromHistory(input.history);
  };
  const acceptedAuthoredSiteRoster = async (
    snapshotValue?: ProjectSnapshotV3,
  ): Promise<ProjectAcceptedAuthoredSiteRosterAttemptV2> =>
    serialized(async () => {
      const snapshot = snapshotValue === undefined ? acceptedSnapshot() : snapshotValue;
      if (snapshot === null) return Object.freeze({ kind: "unbound" as const });
      let bound: ProjectSnapshotV3;
      try {
        bound = bindSnapshot(snapshot);
      } catch {
        return Object.freeze({ kind: "stale" as const });
      }
      const selected = preparation.acceptedInspection(bound);
      if (selected.kind !== "available") return selected;
      const project = acceptedNormOf(selected.basis.derived.files);
      const sourceComments = project.files.map((file) => {
        const table = authenticatedSourceCommentsOf(file);
        if (table === null || table.path !== file.path) {
          throw new TypeError(
            `accepted comment projection has no authentic source for ${file.path}`,
          );
        }
        return table;
      });
      const filePages = selected.basis.filePages(input.producers.projectId);
      return Object.freeze({
        kind: "available" as const,
        snapshot: selected.snapshot,
        // The gate derived this roster from the same retained carrier at the same head.
        roster: factAuthoredSiteRosterV1(selected.basis.derived, selected.snapshot.head),
        sourceComments: Object.freeze(sourceComments),
        project,
        ...(filePages === undefined ? {} : { filePages }),
      });
    });
  // The lifecycle queue protects disposable compiler state. The bound commit
  // still obtains the sole accepted-head writer authority from Session's FIFO.
  const authoring = Object.freeze<ProjectAuthoring>({
    configureOperations: (service) => bound.configureOperations!(service),
    assess: (request, signal) => serialized(() => bound.assess(request, signal)),
    commit: (candidate, confirmation, signal, origin, revisionMetadata, invocation, overlap) =>
      serialized(() =>
        bound.commit(
          candidate,
          confirmation,
          signal,
          origin,
          revisionMetadata,
          invocation,
          overlap,
        ),
      ),
  });
  bindProjectAuthoringAttemptLifecycleV1(authoring, bound, serialized);
  return Object.freeze({
    authoring,
    preparedPreviewMaterial: (candidate: Parameters<ProjectAuthoring["commit"]>[0]) =>
      preparation.preparedHandoff(candidate.prepared),
    // A synchronous read of the retained handoff: it never enters `serialized`, so a caller that
    // holds the lifecycle queue (a preview, a save) may read it.
    admissionReasonSubjects: (candidate: Parameters<ProjectAuthoring["commit"]>[0]) => {
      if (candidate.gate.kind !== "confirmation-required") return Object.freeze([]);
      const policy = preparation.preparedHandoff(candidate.prepared)?.policy;
      return policy === undefined
        ? undefined
        : admissionReasonSubjectsV1(policy, candidate.gate.assessment.reasons);
    },
    acceptedAttachmentSupport: (accepted: AcceptedProjectRevisionV3) =>
      preparation.acceptedAttachmentSupport(accepted),
    recovery: Object.freeze<ProjectAuthoringHostV2["recovery"]>({
      recoverAccepted: (request, signal) =>
        serialized(() => coordinator.recoverAccepted(request, signal)),
      recoverNative: (request, signal) =>
        serialized(() => coordinator.recoverNative(request, signal)),
    }),
    inspection: (snapshotValue: ProjectSnapshotV3) => {
      let snapshot: ProjectSnapshotV3;
      try {
        snapshot = bindSnapshot(snapshotValue);
      } catch {
        return serialized(async () => Object.freeze({ kind: "stale" as const }));
      }
      return serialized(async () => inspectAccepted(snapshot));
    },
    // Known gap: no host-level test; if the page record's ids stopped matching the head's, the
    // location would vanish silently (never misplace). Covered only through a fake host.
    acceptedStatementLines: (
      accepted: Pick<AcceptedProjectRevisionV3, "acceptedRevisionId" | "acceptedRecordId">,
      modulePath: string,
      statement: number,
    ) => {
      const snapshot = acceptedSnapshot();
      if (
        snapshot === null ||
        snapshot.accepted.acceptedRevisionId !== accepted.acceptedRevisionId ||
        snapshot.accepted.acceptedRecordId !== accepted.acceptedRecordId
      )
        return undefined;
      const selected = preparation.acceptedInspection(snapshot);
      if (selected.kind !== "available") return undefined;
      const file = acceptedNormOf(selected.basis.derived.files).files.find(
        (row) => row.path === modulePath,
      );
      return file === undefined ? undefined : nfStatementLinesV1(file, statement);
    },
    acceptedComponentPaths: (acceptedRecordId: string, paths: readonly string[]) => {
      const snapshot = acceptedSnapshot();
      if (snapshot === null || snapshot.accepted.acceptedRecordId !== acceptedRecordId)
        return undefined;
      const selected = preparation.acceptedInspection(snapshot);
      if (selected.kind !== "available") return undefined;
      const declaring = new Set(
        selected.basis.derived.files.flatMap((file) =>
          file.module.componentNodes.size > 0 ? [file.path] : [],
        ),
      );
      return paths.filter((path) => declaring.has(path));
    },
    acceptedFilePages: (acceptedRecordId: string) => {
      const snapshot = acceptedSnapshot();
      if (snapshot === null || snapshot.accepted.acceptedRecordId !== acceptedRecordId)
        return undefined;
      const selected = preparation.acceptedInspection(snapshot);
      return selected.kind === "available"
        ? selected.basis.filePages(input.producers.projectId)
        : undefined;
    },
    acceptedNormProject: (snapshotValue: ProjectSnapshotV3) => {
      let snapshot: ProjectSnapshotV3;
      try {
        snapshot = bindSnapshot(snapshotValue);
      } catch {
        return serialized(async () => Object.freeze({ kind: "stale" as const }));
      }
      return serialized(async () => {
        const selected = preparation.acceptedInspection(snapshot);
        if (selected.kind !== "available") return selected;
        return Object.freeze({
          kind: "available" as const,
          snapshot: selected.snapshot,
          project: acceptedNormOf(selected.basis.derived.files),
        });
      });
    },
    draftNormProject: (
      change: DraftDerivedFilesRequest["change"],
      derivationContext: DraftDerivedFilesRequest["derivationContext"],
      reportSystemFaults: DraftDerivedFilesParameters[2],
    ) =>
      serialized(async () => {
        const files = await preparation.draftDerivedFiles(
          { kind: "project-source", change, derivationContext },
          new AbortController().signal,
          reportSystemFaults,
        );
        return files === null ? null : normProjectOfDerived(files);
      }),
    // Package-private caller already holds the lifecycle queue through settleDecision.
    // Keeping this projection outside `serialized` avoids re-entering that same FIFO.
    previewFacts: async (
      subject: Parameters<ProjectAuthoring["commit"]>[0] | ProjectSnapshotV3,
    ) => {
      const candidate = "prepared" in subject ? subject : undefined;
      const snapshot =
        candidate === undefined
          ? bindSnapshot(subject as ProjectSnapshotV3)
          : bindSnapshot(
              candidate.request.kind === "project-source"
                ? candidate.request.change.basis
                : (() => {
                    throw new TypeError("preview candidate is not a project change");
                  })(),
            );
      let beforeFacts: PreviewFactSet;
      let afterFacts: PreviewFactSet;
      let diagnostics: readonly GateDiagnostic[] = Object.freeze([]);
      let confirmation: ProjectAuthoringPreviewFactsV2["confirmation"] = Object.freeze({
        required: false,
      });
      if (candidate === undefined) {
        const selected = preparation.acceptedInspection(snapshot);
        if (selected.kind !== "available")
          throw new TypeError(`preview basis facts are ${selected.kind}`);
        beforeFacts = selected.basis;
        afterFacts = selected.basis;
      } else {
        const handoff = preparation.preparedHandoff(candidate.prepared);
        if (handoff === undefined || handoff.acceptedFacts === undefined) {
          throw new TypeError("preview candidate lacks its authentic prepared handoff");
        }
        beforeFacts = handoff.acceptedFacts;
        afterFacts = handoff.facts;
        diagnostics = Object.freeze(
          candidate.gate.assessment.diagnostics.map((row) =>
            Object.freeze({
              code: row.code,
              fault: row.fault,
              message: `authoring assessment ${row.code}`,
              repair: Object.freeze({
                id: row.repairId,
                params: Object.freeze(
                  Object.fromEntries(row.params.map((param) => [param.key, param.value])),
                ),
              }),
            }),
          ),
        );
        if (candidate.gate.kind === "confirmation-required") {
          confirmation = Object.freeze({
            required: true,
            reasons: Object.freeze([...candidate.gate.assessment.reasons]) as readonly [
              string,
              ...string[],
            ],
          });
        }
      }
      const rows = async () => ({
        snapshot,
        before: await previewSourceRows(beforeFacts),
        after: await previewSourceRows(afterFacts),
      });
      // No consumer reads a dry run's impact; it is computed only on request.
      if (input.previewImpact !== true) {
        return Object.freeze({ ...(await rows()), diagnostics, confirmation });
      }
      const beforeModel = matrixFor(beforeFacts, snapshot);
      const afterModel = matrixFor(afterFacts, snapshot);
      const impactRequest: ImpactRequestV1 = Object.freeze({
        snapshot,
        roots: Object.freeze([{ kind: "project" as const }]),
        direction: "both",
        depth: "transitive",
        axes: Object.freeze([
          "references",
          "imports",
          "calls",
          "instantiations",
          "bindings",
          "reads",
          "writes",
          "queries",
          "effects",
          "policy",
        ] as const),
      });
      const beforeImpact = analyzeAuthoredImpact(
        beforeModel.index,
        beforeModel.matrix,
        impactRequest,
      );
      const afterImpact = analyzeAuthoredImpact(afterModel.index, afterModel.matrix, impactRequest);
      if (beforeImpact.kind !== "report" || afterImpact.kind !== "report") {
        throw new TypeError("preview impact model did not produce complete reports");
      }
      return Object.freeze({
        ...(await rows()),
        impact: serveImpactDelta(authoredImpactDelta(beforeImpact, afterImpact)),
        diagnostics,
        confirmation,
      });
    },
    acceptedSnapshot,
    acceptedAuthoredSiteRoster,
    ...(input.installedPackageTypes === undefined
      ? {}
      : { installedPackageTypes: input.installedPackageTypes }),
    settleDecision: <T>(operation: (snapshot: ProjectSnapshotV3 | null) => Promise<T>) =>
      serialized(() => operation(acceptedSnapshot())),
    flushAnalysisSnapshot: () => preparation.flushAnalysisSnapshot(),
    // In the host queue: a running preparation finishes first, and the next one waits for it.
    // The join discards its core on a failed retention, so nothing is left to report here.
    settleAcceptedRetention: () =>
      void serialized(async () => preparation.settleAcceptedRetention()).catch(() => undefined),
    openAcceptedChecker: (signal: AbortSignal) => preparation.openAcceptedChecker(signal),
    materializeServerAnalysisParts: (signal: AbortSignal) =>
      preparation.materializeServerAnalysisParts(signal),
  });
}
