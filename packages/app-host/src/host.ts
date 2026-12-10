// Serve-time ingress: user assertion → pin → resolveRoute → perimeter →
// checkArgs → handler → [write]/read → record → JSON. No ambient
// authority: capabilities are injected onto the narrowed ctx. Bearer
// failure is a pre-frame 401 transport sentinel, not a diagnostic pipeline code.

import { AsyncResource } from "node:async_hooks";

import { isDeepFrozenData } from "./frozen-artifact.js";
import {
  routeMayWriteDatabase,
  routeShapeEntities,
  routeUsesDatabase,
  routeWritesNothing,
} from "./route-database-authority.js";
import {
  httpBodyTooLarge,
  httpCapabilityLifetime,
  httpEntryFaultRepair,
  httpEntryPublicOrigin,
  httpEntryRequestHeaders,
  httpEntryResponseHeaders,
  httpEntryRoute,
  httpRequestTransactionAborted,
  httpRouteNotFound,
  isDocumentNavigation,
  httpEntrySecretScanner,
  immediateHttpEntryTransaction,
  lazyHttpEntryTransaction,
  matchHttpEntry,
  publicOriginHeader,
  type HttpEntrySecretScanner,
  type HttpEntryStreamFault,
  type HttpEntryTransaction,
} from "./http-entry.js";
import {
  HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER,
  HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER,
  HTTP_ENTRY_PUBLIC_ORIGIN_HEADER,
} from "./http-entry-protocol.js";
import { isReservedHostPath } from "./reserved-host-paths.js";
import { types } from "node:util";
import { join } from "node:path";

import { Pool } from "pg";

import { SINGLE_FLIGHT_HEADER } from "@solidjs/web/server-functions/server";
import { type Signature } from "@karst/nf-effects";
import { constantTimeEqual } from "@karst/crypto";
import { canonicalJsonEqual } from "@karst/crypto/canonical-json";
import { workCount, workEnd, workMark, workObserved, workStart } from "@karst/crypto/work";
import type { HttpEndpoints, HttpServing } from "@karst/os";
import { nodeHttpEndpoints } from "@karst/os/node";
import { InterpError, runtimeErrorOrigin } from "@karst/nf-interpreter/evaluator";
import { serverRoutePathOf, type EntityStatement } from "@karst/nf-core";
import type { SigningKeyStore } from "./storage/signing-key.js";
import {
  boundNativeSolidDataOperationsOf,
  isClientModuleUrlOf,
  type NfRecordId,
  type NfUnitId,
  type ReleaseImageId,
} from "@karst/atlas";
import {
  decodeTransportTupleJson,
  handlerRejectDiagnostic,
  encodeTransportJson,
  MSG_DATA_KST_PREVIEW_BLOCKS_DATA_ACCESS,
  PARTIAL_PREVIEW_HEADER,
  REDIRECT_RESULT_HEADER,
  REQUESTER_HEADER,
  TRANSPORT_CODEC_HEADER,
  TRANSPORT_CODEC_REVISION,
  UNIT_RESULT_HEADER,
  validateTransportTuple,
  validateTransportValue,
  type OperationRedirect,
} from "@karst/server-operation";
import { systemFault4723 } from "@karst/server-operation/host";
import {
  createQueryResponseMetadataV3,
  decodeQueryCoverageRequest,
  QUERY_COVERAGE_HEADER,
  queryVersionId,
  type QueryCoverageRequestV1,
  type QueryResponseMetadataV3,
  type QueryVersionId,
} from "@karst/server-operation/query";
import type { AccessContext } from "@karst/db/collection-access";
import {
  shapeRenamesKey,
  shapeRowRulesKey,
  type ShapeProjection,
  type SubstrateTxn,
} from "@karst/db/shape";

import {
  createApplicationDatabaseBindingCache,
  type ApplicationDatabaseBindingCache,
} from "./application-database-binding.js";
import { invokeApplicationDatabaseWorker } from "./application-database-error-roundtrip.js";
import { publishInstalledMeasurement } from "./installed-measurement.js";
import {
  createApplicationWriteStage,
  type ApplicationWriteStage,
} from "./application-write-stage.js";
import {
  createApplicationTransactionRunner,
  type ApplicationRequestRecord,
  type ApplicationStorageReads,
  type ApplicationTransaction,
  type ApplicationTransactionRunner,
} from "./application-transaction.js";
import { createQuerySnapshotRunner } from "./query-snapshot.js";
import {
  createPreviewDatabaseBinding,
  previewInProgress,
  previewUploadRefused,
  type PreviewDatabaseBinding,
} from "./preview-database-binding.js";
import {
  createQuerySnapshotAssembly,
  type QuerySnapshotAssembly,
  type QuerySnapshotAttemptAuthority,
  type QuerySnapshotExecutionFault,
  type QuerySnapshotProducer,
  type QueryReadUnions,
} from "./query-snapshot-producer.js";
import {
  queryBindingCarryDecision,
  type QueryBindingFenceReason,
  type QueryBindingImageFacts,
} from "./query-binding-carry.js";
import {
  createQueryRefreshBindingRegistry,
  type QueryRefreshBindingRecord,
  type QueryRefreshBindingSessionMove,
} from "./query-refresh-binding.js";
import {
  QUERY_REFRESH_DISCONNECT_GRACE_MS,
  QUERY_REFRESH_RECOVERY_POLL_INTERVAL_MS,
  QUERY_REFRESH_RETRY_DELAY_MS,
  type QueryRefreshRecovery,
} from "./query-refresh-recovery.js";
import {
  ownQueryBindingCloseRequestV1,
  QUERY_BINDING_CLOSE_PATH_V1,
  QUERY_BINDING_CLOSE_REQUEST_BYTES_V1,
  type QueryBindingCloseRequestV1,
} from "./user-assertion-protocol.js";
import {
  ownReplayInvokeRequestV1,
  REPLAY_INVOKE_PATH_V1,
  REPLAY_INVOKE_REQUEST_BYTES_V1,
  type ReplayInvokeRequestV1,
  type ReplayInvokeResultV1,
} from "./replay-invoke-protocol.js";
import { QUERY_REFRESH_BINDING_HEADER } from "./query-refresh-binding.js";
import {
  operationPinsOf,
  type ArtifactPins,
  type AssetEntry,
  type HttpEntryV1,
  type RouteEntry,
  type VersionArtifact,
} from "./artifact.js";
import { isClientModuleAssetPath, isClientModuleRequestPath } from "./artifact-image.js";
import { FsArtifactStore, readArtifactRegularFile } from "./artifact-store.js";
import { entityContentIdsFromArtifact } from "./accepted-artifact-codec.js";
import { serverModuleOutputPathOf } from "./server-module-artifact-digest.js";
import {
  applicationRouteMatches,
  applicationRoutePathnames,
  isServerFunctionPathname,
  serverFunctionIdFromPathname,
  type ApplicationRouteRequest,
} from "./application-route-classification.js";
import {
  MAX_JSON_BODY_BYTES,
  isJsonBodyTooLargeError,
  readBodyBytes,
  readBoundedBody,
  readJsonBody,
} from "./json-body.js";
import { serveHostExchange, type HostRequest, type HostResponse } from "./http-exchange.js";
import {
  ANONYMOUS_REQUEST_USER,
  failedAssertionDiagnostic,
  FailedAssertionError,
  assertedRolesOf,
  currentUserOf,
  invocationAccessOf,
  requestUserOf,
  verifiedAssertionUser,
  type CtxMe,
  type CurrentUser,
  type InvocationAccess,
  type RequestUser,
} from "./me-stage.js";
import type { UserAssertionVerifier } from "./user-assertion.js";
import {
  assertCapabilityEnvelopePath,
  assertCapabilityImportPath,
  CapabilityDeniedError,
  narrowCtx,
} from "./narrow.js";
import {
  environmentApplyFailure,
  isModuleExecutorRefusal,
  ModuleExecutor,
  moduleUncodedFailureText,
  type ExecutorEnvironmentApply,
  type ModuleBundlerProvider,
  type ModuleCapabilityCall,
  type ModuleCapabilityCallScope,
  type EarlyServerExecution,
  type ModuleExecutionDisposition,
  type ModuleExecutionPurpose,
  type PreparedVersionExecution,
  type ModuleHttpRequest,
  type ModuleHttpBody,
  type ModuleHttpEntryResponse,
  type ModuleHttpResponse,
  type ProgramInvokeOptions,
  type ProvisionalAbortOutcome,
  type ProvisionalEndReason,
  type ProvisionalRefusal,
  type ProvisionalSavedImage,
} from "./module-executor.js";
import {
  ModuleUnavailableError,
  type ModuleInvocationContextMode,
} from "./module-executor-contract.js";
import {
  NO_PREVIEW_SHAPE,
  PREVIEW_EXECUTOR_HELD_REASONS,
  ServerPreviewHeld,
  type PreviewHeldReason,
  type ProjectServiceHostChildPreviewShape,
} from "./project-service-child-channels.js";
import {
  productionHostBootFromProof,
  SERVER_SUCCESSOR_FILE,
  type VerifiedProductionHostBootProof,
} from "./production-host-boot.js";
import type { NfInvocationResult } from "./nf-worker-runtime.js";
import {
  InterpretedClosureMissingError,
  InterpretedUnitStore,
  admitServerSuccessor,
  interpretedServerRoutesOf,
  retainIssuedRecordIn,
  retainStoredServerSuccessorIn,
  type InterpretedServerRecord,
  type IssuedServerRecord,
} from "./interpreted-install.js";
import {
  createModuleInsertPreparation,
  isModuleDatabasePath,
  moduleDatabaseCapabilityCall,
  type ModuleDatabaseQueryCall,
  type ModuleInsertPreparation,
} from "./module-database.js";
import { stagedModuleDatabaseQuery } from "./module-database-stage.js";
import {
  readTrustedApplicationDatabaseError,
  type ApplicationPhysicalDatabaseBinder,
} from "./physical-database.js";
import { type DatabasePort } from "./database-port.js";
import {
  type OperationInvocationFailure,
  type OperationInvocationResponse,
  type OperationInvocationService,
  type OperationInvocationSuccess,
} from "./operation-ingress.js";
import {
  admittedDirectQueryRecord,
  DIRECT_QUERY_KEY_HEADER,
  prepareNativeSingleFlight,
  type NativeSingleFlightCollection,
} from "./native-single-flight.js";
import {
  decodeInvocationCorrelationHeader,
  INVOCATION_CORRELATION_HEADER,
  INVOCATION_CORRELATION_RESOLVE_HEADER,
  INVOCATION_CORRELATION_STATE_HEADER,
} from "./operation-ingress.js";
import type {
  HandlerFailureReport,
  RuntimeInvocationStorage,
  RuntimeServing,
} from "./server-operation-runtime.js";
import {
  canPin,
  keepForever,
  noFloor,
  type PinRefusal,
  type RetentionSource,
  type ShapeFloorSource,
} from "./pin-floor.js";
import { admitPinPolicy, parsePinPolicy, resolvePinTarget, type PinPolicy } from "./pin-policy.js";
import { storeResolver, type VersionResolver } from "./resolver.js";
import {
  argsHash,
  checkArgs,
  codedRejectError,
  invalidArgsReject,
  resolveRoute,
  transportArgsReject,
  unknownRouteReject,
  type CodedReject,
  type RequestCtx,
} from "./pipeline.js";
import { isAbortOutcome } from "./record-grammar.js";
import { type Meters, type RequestPin, type RequestRecord } from "./record.js";
import { moduleInvocationArguments } from "./residue-arguments.js";
import {
  DEFAULT_AUTHZ_FETCH_ROW,
  entityMapFromArtifact,
  INTERP_FAULT,
  makeNowPin,
  pinsOf,
  type NowPin,
} from "./serve-helpers.js";
import { runMutationServe } from "./serve-runner.js";
import {
  PinImageNotLiveError,
  PinSetFullError,
  selectedImageIdOf,
  ServingState,
  type PinnedVersion,
  type VersionMaterialization,
} from "./serving-state.js";
import { UiBootstrapHost } from "./ui-bootstrap.js";
import { UiFrameDeliveryHost } from "./ui-frame-delivery.js";
import {
  isUiDeliveryHostPathname,
  decodeUiCoverageContinuationV1,
  UI_COVERAGE_CONTINUATION_HEADER,
  UI_COVERAGE_CREDENTIAL_HEADER,
  uiCoverageCredentialV1,
} from "./ui-delivery-host-protocol.js";
import type { UiBootstrapLease } from "./ui-bootstrap-lease.js";
import { isProgramServerHostPathname } from "./program-server-host-protocol.js";
import { handleProgramServerHostRoute } from "./program-server-host-routes.js";
import { programNativeQueryCallableOf } from "./program-native-query.js";
import {
  programActivationUnavailable,
  programValueNotJson,
  operationTransportPathOf,
  ProgramServerRuntimeError,
} from "./program-server-diagnostics.js";
import {
  UI_BOOTSTRAP_ATTEMPT_HEADER,
  isUiBootstrapPathname,
  uiBootstrapAttemptRefused,
  uiBootstrapRefusalBody,
} from "./ui-bootstrap-protocol.js";
import type {
  UiFrameRefreshRequestV1,
  UiFrameRenderPortV1,
  UiRenderPortV1,
  UiRenderRequestV1,
} from "./ui-render-port.js";
import { createUiRenderWorkerPortV1, type UiRenderHostReadV1 } from "./ui-render-worker-port.js";
import type { UiRenderReadCallV1 } from "@karst/client-compiler/ui-render";
import {
  admitSelectedArtifactForServing,
  selectedArtifactExecutionSlotOf,
  versionArtifactReadViewForServing,
  type AdmittedSelectedArtifact,
} from "./selected-artifact-admission.js";
import { type HostBudgets, RequestMeter } from "./metering.js";
import {
  defaultMembraneAllows,
  extractGrantToken,
  handleStorageServeHash,
  handleStorageUpload,
  headerOne,
  isStoragePostPath,
  parseStorageHashPath,
  refusal as storageRefusal,
  storageSystemFailure,
  STORAGE_HARDENING_HEADERS,
  type StorageJsonBody,
  type StorageLaneDeps,
  type StorageLaneResult,
  type StorageQuotaConfig,
} from "./storage-lane.js";
import {
  mintStorageGrant,
  uploadGrantPolicy,
  StorageGrantPolicyError,
  STORAGE_GRANT_REFUSAL_REASONS,
  type UploadGrantPolicy,
} from "./storage-grant-policy.js";
import {
  ANONYMOUS_REFUSAL_ENVELOPE,
  classifyAnonymousRequest,
  createAnonymousSessionIncarnationProducer,
  mintAnonymousContext,
  rejectAnonymousAttachmentClaims,
  scanAnonymousSurface,
  validateAnonymousPerimeterConfig,
  type AnonymousAttachmentRefusal,
  type AnonymousContextMintRefusal,
  type AnonymousPerimeterContextRecord,
  type AnonymousPerimeterInternalDiagnostic,
  type AnonymousPerimeterRecordSink,
  type AnonymousPerimeterProfile,
  type AnonymousRequestContext,
  type AnonymousRefusalCause,
  type AnonymousRequestDescriptor,
  type AnonymousSecretRefusal,
  type AnonymousServingDescriptor,
  type AnonymousSessionIncarnationProducer,
  type PlatformMount,
} from "./local-anonymous-perimeter.js";
import { mintQueryScope, queryScopeForSession, type QueryScopeHostFault } from "./query-scope.js";
import {
  failQueryWireAfterHeaders,
  isQueryWireJsonContentType,
  openQueryWire,
  parseQueryWireRequest,
  queryTransportFailure,
  reportQueryWireIngressRefusal,
  type QueryRefreshWirePort,
  type QueryWireIngressRefusalDiscriminator,
  type QueryWireOpenReport,
  type QueryWireController,
} from "./query-wire.js";
import type { AnonymousSessionIncarnation } from "./server-operation-transport.js";
import {
  PgByteaStorageProvider,
  StorageTransactionCoordinator,
  isContentHash,
  selectObjectByHash,
  selectRefsByHash,
  type ContentHash,
  type StorageObjectRow,
  type StorageProvider,
  type StorageTxn,
} from "./storage/index.js";

/**
 * Client-facing system-fault envelope message for KST_DATABASE_EXECUTION_FAILED and other
 * system-fault diagnostics at the HTTP serialization boundary. Raw detail stays on the
 * thrown/internal diagnostic only.
 */
const HOST_SYSTEM_FAULT_MESSAGE = "system fault";

export type HostInternalDiagnostic = AnonymousPerimeterInternalDiagnostic | QueryWireOpenReport;

export type HostInternalDiagnosticSink = (diagnostic: HostInternalDiagnostic) => void;

export interface ServerHostActivationReceiptV1 {
  readonly revision: 2;
  readonly versionId: string;
  readonly releaseImageId: ReleaseImageId;
  readonly hostIncarnation: string;
  readonly execution: ModuleExecutionDisposition;
  /**
   * Opaque; equal across two activations of this host only when the second one's server side
   * answers every request as the first one's does: the same execution image and instance (or the
   * same image re-imported again) and the same interpreted server record, with no environment or
   * server preview applied between them. The execution image commits to the entity declarations
   * (its collection generation) and the route authority (its route envelopes); the record, to its
   * units' authority. Any other activation gets a value no earlier one had. The page compares it,
   * never reads it.
   */
  readonly serverSide: string;
  readonly acceptedSelector?: Readonly<{
    readonly head: Readonly<{
      readonly sessionId: string;
      readonly walEpoch: string;
      readonly seq: number;
      readonly projectId: string;
    }>;
    readonly acceptedRevisionId: string;
    readonly acceptedRecordId: string;
  }>;
}

/** A project environment change for {@link ServerHost.applyEnvironment}. */
export interface EnvironmentApplyInput {
  /** Effective values to set in the host's environment: a string sets the name, null deletes it. Only names whose effective value changed. */
  readonly changes: readonly (readonly [name: string, value: string | null])[];
  /** The `.env` entry names after the change: the list the interpreted `process.env` row is narrowed to. */
  readonly names: readonly string[];
}

/**
 * {@link ServerHost.applyEnvironment}'s answer. `in-place`: the serving generation took the change
 * and kept its state. `generation`: a new generation serves the image. `no-server-code`: the image
 * has no server code to restart. `serverSide`: the serving image's renewed server-side value, now
 * its activation receipt's (absent with no server code or no receipt of that image). `failed`:
 * `code` is a `KST_` code, `reason` a lowercase hyphenated token; neither holds a value.
 */
export type EnvironmentApplyResult =
  | {
      readonly outcome: "in-place" | "generation" | "no-server-code";
      readonly serverSide?: string;
    }
  | { readonly outcome: "failed"; readonly code: string; readonly reason: string };

/** Authenticated, already-selected successor command. Package-private. */
export interface VerifiedRuntimeSuccessorV1 {
  readonly proof: VerifiedProductionHostBootProof;
  readonly preparedImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  /**
   * The server successor message (`NfSuccessorV1`, projection `server`) of an image that
   * names a server NF record; its bytes are bound by the signed activation.
   */
  readonly serverSuccessor?: Uint8Array;
}

/**
 * An image admitted for serving and not yet activated. Admission reads no database state, so a
 * caller admits before it commits the image's shape and activates after. Package-private.
 */
export interface ServerHostAdmittedImageV1 {
  readonly v: string;
  readonly preparedImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  readonly artifactPins: ArtifactPins | undefined;
  readonly acceptedSelector?: ServerHostActivationReceiptV1["acceptedSelector"];
  readonly selected: Awaited<ReturnType<typeof admitSelectedArtifactForServing>>;
  readonly slot: NonNullable<ReturnType<typeof selectedArtifactExecutionSlotOf>>;
  /** An early generation of the image the activation adopts when its decision matches. */
  readonly early?: EarlyServerExecution;
}

/**
 * A candidate image prepared before its activation is proved ({@link ServerHost.prepareEarly}):
 * selected-image admission and asset scan with `artifactPins`, and a new generation booted to its
 * import permit when activating it on `predecessorKey` would start one.
 */
export interface EarlyHostPreparationV1 {
  readonly preparedImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  readonly artifactPins: ArtifactPins | undefined;
  readonly admission: Pick<ServerHostAdmittedImageV1, "selected" | "slot">;
  /** The anonymous perimeter the admission's asset scan ran under; an attach since sets another. */
  readonly anonymousPerimeter: HostConfig["anonymousPerimeter"];
  readonly execution: EarlyServerExecution | undefined;
  /** Terminates an unadopted early generation. */
  discard(reason: string): Promise<void>;
}

/**
 * The preview a provisional image belongs to, and the saved state its candidate was computed on:
 * the saved image and the interpreted record it runs, null when it runs none.
 */
export interface ServerHostPreviewBindingV1 {
  readonly epoch: string;
  readonly callId: string;
  readonly basis: { readonly recordId: string | null; readonly releaseImageId: string };
}

/**
 * A candidate admitted under its provisional key (`preview:<epoch>:<k>`, never a release image
 * id), outside ServingState. Its tables live until it has ended and its last pin released.
 */
interface ProvisionalImage {
  readonly key: ReleaseImageId;
  readonly epoch: string;
  /** The saved image it applies over: while applied, every request pin of it maps to the key. */
  readonly saved: ReleaseImageId;
  /** What a pin of the key carries, as a ServingState pin carries its image's. */
  readonly pinned: Omit<PinnedVersion, "release">;
  /** The executor runs the key's update; false while applying and once ended. */
  applied: boolean;
  ended: boolean;
  /** Settles when it ends (`#endPreviewImage`): a saved call the key lacks waits for it. */
  readonly whenEnded: Promise<void>;
  readonly settleEnded: () => void;
  /** The executor's reason when it ended the update on its own. */
  endedBy?: ProvisionalEndReason;
  /** The image whose activation committed the update, as the executor reports it (`onCommitted`). */
  committedTo?: ReleaseImageId;
  pins: number;
  /** Its database binding: queries read the candidate's shape, other data use refuses. */
  database?: PreviewDatabaseBinding;
  /** Its tables' drop, once it has ended and no pin holds it. */
  dropped?: Promise<void>;
  /** What it was applied from: a same-epoch replace the executor refuses applies it again. */
  readonly input: PreviewApplyInput;
}

/** An `applyPreview`'s arguments. */
type PreviewApplyInput = Readonly<{
  binding: ServerHostPreviewBindingV1;
  candidate: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  interpreted: Pick<IssuedServerRecord, "id" | "record"> & {
    readonly units: ReadonlyMap<NfUnitId, unknown>;
  };
  artifactPins: ArtifactPins | undefined;
  /** Its renames and row rules, which its views lower: a re-apply reads through the same views. */
  shape: ProjectServiceHostChildPreviewShape;
}>;

/**
 * An `applyPreview`'s answer: the key now applied; `reverted`, a same-epoch replace that applied
 * neither the candidate nor the preview it replaced again (the saved record runs); undefined, the
 * server already runs the candidate (the saved record with nothing applied, or the applied
 * preview of its epoch), and nothing changed.
 */
export type ServerHostPreviewApplyAnswerV1 =
  | Readonly<{ key: string }>
  | Readonly<{ reverted: true }>
  | undefined;

/**
 * The hold for an executor refusal, which the executor counted: its own reason when the held reasons
 * name it (`initialization-threw` with `detail` KST_SERVER_MODULE_INIT_FAILED), else `not-in-place` with the
 * executor's reason in `detail`.
 */
function previewRefusalOf(refusal: ProvisionalRefusal): Error {
  if (refusal.reason === "initialization-threw")
    return new ServerPreviewHeld(
      refusal.reason,
      refusal.detail,
      "KST_SERVER_MODULE_INIT_FAILED",
      refusal.cause,
    );
  return (PREVIEW_EXECUTOR_HELD_REASONS as readonly string[]).includes(refusal.reason)
    ? new ServerPreviewHeld(refusal.reason as PreviewHeldReason, refusal.detail)
    : new ServerPreviewHeld("not-in-place", refusal.detail, refusal.reason);
}

/**
 * Whether two images declare the same entities, so the same server code reads the same shape in
 * both. Declarations that canonical JSON refuses are taken as different.
 */
function sameEntities(left: VersionArtifact, right: VersionArtifact): boolean {
  if (left.entities === right.entities) return true;
  try {
    return canonicalJsonEqual(left.entities ?? [], right.entities ?? []);
  } catch {
    return false;
  }
}

/** A provisional image's tables failed to drop after its end had answered; nothing waits on it. */
function reportProvisionalDropFault(error: unknown): void {
  console.error("a provisional image's tables did not drop", error);
}

let previewPinOf: (host: ServerHost, key: string) => PinnedVersion;
let imageTableKeysOf: (host: ServerHost) => Readonly<Record<string, readonly string[]>>;

/** @internal Source-only seam: a request pin of the host's applied provisional key. */
export function previewPinForHost(host: ServerHost, key: string): PinnedVersion {
  return previewPinOf(host, key);
}

/**
 * @internal Source-only proof seam: the keys of each per-image table the host drops at an image's
 * end, and the provisional images it holds.
 */
export function imageTableKeysForHost(
  host: ServerHost,
): Readonly<Record<string, readonly string[]>> {
  return imageTableKeysOf(host);
}

/** Host configuration. `pg` is a connection descriptor; secrets are parsed from
 *  env by `main.ts`, never sourced and never logged (ENVIRONMENT.md). */
export interface HostConfig {
  readonly tenantId: string;
  readonly artifactRoot: string;
  /** The root lives only as long as this process; see `FsArtifactStoreEnvironment.durable`. */
  readonly processScopedArtifactRoot?: true;
  readonly port: number;
  /** Local project-service children bind only their owned loopback endpoint. */
  readonly bindAddress?: "127.0.0.1";
  /** Where `listen` serves the host application; defaults to node:http (`nodeHttpEndpoints`). */
  readonly httpEndpoints?: HttpEndpoints;
  readonly pg: { host: string; port: number; user: string; password: string; database: string };
  /** V1 skeleton single shared bearer. Real JWKS auth is residual #3. */
  readonly authToken: string;
  readonly budgets: HostBudgets;
  /** Trusted authoring epoch supplied by the local launcher, never artifact data. */
  readonly artifactPins?: ArtifactPins;
  /** Verified installed package graph/material epoch for Worker reuse. */
  readonly runtimePackageMaterialIdentity?: string;
  /** Selected browser profile's wasm bundler; absent on the ordinary Node host. */
  readonly bundlerProvider?: ModuleBundlerProvider;
  /** The selected browser image's prebuilt executor runtime groups; absent on the ordinary Node host. */
  readonly prebuiltRuntimeRoot?: string;
  /** Invocation context propagation selected by the authenticated runtime profile. */
  readonly contextMode?: ModuleInvocationContextMode;
  /**
   * Keep one spare server Worker (`ModuleExecutorOptions.spareWorker`). Default on; `false` only
   * for tests that read an image's generation directories, where a taken spare's lies elsewhere.
   */
  readonly spareWorker?: boolean;
  /** Binds the image's UI plan at admission; without a render port documents remain CSR. */
  readonly enableUiPlanBinding?: boolean;
  /** The admitted UI render worker. Absent: SSR bootstrap opens answer KST_SSR_BOOTSTRAP_UNAVAILABLE. */
  readonly uiRenderPort?: UiRenderPortV1;

  /**
   * The validated local anonymous perimeter profile. Absent by default; absence
   * preserves the established bearer-perimeter behavior on every host path.
   */
  readonly anonymousPerimeter?: AnonymousPerimeterProfile;
  /**
   * Pre-dispatch audit sink for anonymous refusal causes and host-minted
   * contexts. Unlike RequestRecord, a refusal's serving version is optional
   * because pre-ready and unknown-route requests have no truthful version
   * identity to record.
   */
  readonly anonymousPerimeterRecordSink?: AnonymousPerimeterRecordSink;
  /** Internal-only rail for anonymous perimeter and query-open diagnostics. */
  readonly anonymousPerimeterDiagnosticSink?: HostInternalDiagnosticSink;
  /**
   * Receives the attributed diagnostic of an HTTP entry body that failed after its head was sent.
   * Absent, the host writes it to stderr as one JSON line.
   */
  readonly httpEntryStreamFaultSink?: (fault: HttpEntryStreamFault) => void;

  /** An HTTP entry's own uncoded error: its answer is KST_UNCODED_INTERNAL_ERROR, so its text goes here. */
  readonly reportHandlerFailure?: (failure: HandlerFailureReport) => void;

  /**
   * Executes an already-authorized pg-proxy packet. The adapter must preserve
   * row arrays for `method:"all"`; worker-local Drizzle maps those arrays back
   * into authored result objects. No table or expression objects cross here.
   */
  readonly moduleDatabaseQuery?: ModuleDatabaseQueryCall;

  /** One process-shared application database vehicle; production injects direct Postgres. */
  readonly applicationDatabasePort?: DatabasePort;

  /** The engine of that database, which selects the Workers' collection dialect. Default: `postgres`. */
  readonly databaseEngine?: "postgres" | "sqlite";

  /**
   * Shape activation owns the application database: every image binds its
   * entities' shape content ids, and its writes refuse with KST_SHAPE_CHANGED_DURING_WRITE once
   * activation has changed one of them. Set by the production boot, which runs
   * shape activation before serving; a host without it never checks.
   */
  readonly imageShapeGuard?: true;

  // ── TEST SEAMS (optional; a production host leaves them all unset) ───────────
  /** Extra capabilities merged onto the injected `ctx` root (e.g. a drain gate). */
  readonly ctxCaps?: Readonly<Record<string, unknown>>;
  /**
   * The HOST's injected row read for server `ctx` reads. An injected value always wins. When unset,
   * a host with an application database reads through the pinned image's
   * application transaction; a host without one uses the KST_DATABASE_ADAPTER_MISSING thrower
   * ({@link DEFAULT_AUTHZ_FETCH_ROW}).
   */
  readonly authzFetchRow?: (entity: string, id: string) => Promise<Record<string, unknown> | null>;
  /** `now` source for the request NowPin (docs/specs/data.md#request-records-and-pins). Injectable so a test can
   *  pin the sampled value; defaults to `Date.now`. */
  readonly nowSource?: () => number;
  /**
   * Interpreted-lane interlock. When `false`, an interpreted handler answers
   * a coded 501. Defaults to `true`; `main.ts` sets it from `RPC_SHELL_ENABLED`.
   */
  readonly rpcShellEnabled?: boolean;
  /**
   * How long disposal lets IN-FLIGHT requests finish before their connections
   * are force-closed. Defaults to {@link SHUTDOWN_DRAIN_MS}.
   *
   * Injectable so the conformance suite can pin the SHAPE (bounded, and bounded
   * BY this budget) instead of a wall-clock constant that would flake on a
   * loaded machine. It is deliberately NOT an environment knob: a value larger
   * than the container's stop grace silently reintroduces the SIGKILL this
   * bound exists to prevent, and that misuse would be invisible.
   */
  readonly shutdownDrainMs?: number;

  /**
   * Present only with auth enabled: how the host checks the project gateway's assertion. A request
   * carrying a verified assertion acts as its user; one whose assertion fails is refused KST_USER_ASSERTION_INVALID.
   * Absent, every request is anonymous (`me: null`).
   */
  readonly userAssertion?: UserAssertionVerifier;

  /**
   * Preview surface. When true, GET/HEAD `/` and `/assets/<path>` serve
   * artifact-carried static assets. Default false. Activation-time
   * admission ({@link admitPreviewArtifact}) runs in BOTH flag states.
   */
  readonly previewEnabled?: boolean;
  /**
   * Pinned serving. Gates only the NEW
   * selection surface — the `platform/pin-policy` mount. The [pin] resolution
   * machinery is always on; with no policy applied it
   * reduces to today's `pin()` (the degenerate case), so flag-off serving is
   * byte-identical to unpinned behavior. Default false; go-live is a separate
   * deliberate act (posture). Requires a non-empty {@link authToken}
   * (the mount rides the operator perimeter) — refused at construction.
   */
  readonly pinPolicyEnabled?: boolean;
  /**
   * Blob storage surface. When true, GET|HEAD `/storage/<hash>`
   * and POST `/storage` are mounted (letter-(i) shadowing). Upload grants are
   * minted only by `Storage.grantUpload` in server code.
   * Default false — flag-off serving is byte-identical to pre-storage hosts.
   * Grants authorize uploads without a principal.
   */
  readonly storageEnabled?: boolean;
  /**
   * A local project host composed without a project database. The project has never stored
   * anything, so the reserved `/storage` namespace and program `Storage` calls answer coded
   * refusals: an object is unknown (KST_STORAGE_ACCESS_DENIED) and a grant or upload refuses KST_STORAGE_REQUEST_INVALID
   * `no-project-database`. Exclusive with {@link storageEnabled}.
   */
  readonly storageUnprovisioned?: true;
  /** HTTP-neutral admitted native server-function service. Absent means no native mount. */
  readonly operationInvocation?: OperationInvocationService;
  /**
   * Test-only refresh-attachment override. Production uses the image-bound
   * snapshot producer; a caller-supplied port is refused at production admission.
   */
  readonly queryRefresh?: QueryRefreshWirePort;
  /**
   * Source-only pending-attachment and reconnect grace. Production omits this
   * and uses {@link QUERY_REFRESH_DISCONNECT_GRACE_MS}. Not authored or
   * client-selected.
   */
  readonly queryRefreshDisconnectGraceMs?: number;
  /**
   * The interval at which bindings poll for commits a wake missed. Production omits this and uses
   * {@link QUERY_REFRESH_RECOVERY_POLL_INTERVAL_MS}; tests that wait one cycle shorten it
   * (`KARST_QUERY_REFRESH_POLL_MS`). Not authored or client-selected.
   */
  readonly queryRefreshPollIntervalMs?: number;
  /**
   * Source-only delay before repeating `refresh` to a still-dirty binding. Production omits this
   * and uses {@link QUERY_REFRESH_RETRY_DELAY_MS}. Not authored or client-selected.
   */
  readonly queryRefreshRetryDelayMs?: number;
  /**
   * Quota + TTL knobs required when {@link storageEnabled} is true.
   * No baked defaults — missing keys at enable are a boot refusal.
   */
  readonly storageQuota?: StorageQuotaConfig;
  /**
   * Injected JTI/entropy source for grant mint. Required when
   * {@link storageEnabled} — no ambient `randomUUID` in the storage lane.
   * configFromEnv supplies `randomUUID` at the composition root.
   */
  readonly storageNewJti?: () => string;
  /** Signing material for storage without enabling request authentication. */
  readonly storageSigning?: { readonly store: SigningKeyStore; readonly secret: string };
  /**
   * Replaces the default membrane's read of a referencing row under its collection's read rule.
   * Tests may inject {@link storageMembraneAllows} to bypass the default entirely.
   */
  readonly storageCanReadReferencingRow?: (entity: string, rowId: string) => Promise<boolean>;
  /**
   * Test-injectable byte provider; production uses PgBytea on the record sink.
   */
  readonly storageProvider?: StorageProvider;
  /** The port of package-owned storage transactions. Required when {@link storageEnabled}. */
  readonly storageDatabase?: DatabasePort;
  /** Reads share the project database used by uploads and reference accounting. */
  readonly storageReadClient?: StorageTxn;
  /** Test-injectable byte read; production: provider.get. */
  readonly storageGetBytes?: (hash: ContentHash) => Promise<Uint8Array | null>;
  /**
   * Membrane scan for private serve authz. Production: first-pass-wins over
   * storage_ref → row read. Tests inject a pure predicate.
   */
  readonly storageMembraneAllows?: (hash: ContentHash) => Promise<boolean>;
  /** Live-pin set width W — bounds POLICY ADDS only; activation
   *  is never refused. Default 4 = current + draining headroom + 2 policy slots. */
  readonly livePinWidth?: number;
  /**
   * `canPin` sources — INJECTED, never discovered. V1
   * defaults: {@link noFloor} + {@link keepForever} + no activation-LSN reader
   * (the predicate is structurally true: no shape floor exists).
   * Tests inject a floor/retention to exercise its refusals.
   */
  readonly pinSources?: {
    readonly floor?: ShapeFloorSource;
    readonly retention?: RetentionSource;
    /** `karst.version_activations` reader; only consulted under a non-null floor. */
    readonly activationLsnOf?: (v: string) => Promise<string | null>;
  };
}

/**
 * Strict CSP for `text/html` preview assets (no unsafe-eval/inline). Images load from
 * any host, `data:` and `blob:`: authored pages and catalog Markdown/Image show third-party images.
 */
const PREVIEW_HTML_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src * data: blob:; frame-ancestors 'none'; base-uri 'none'";

/** Content-addressed client modules. Preview assets stay no-store. */
const CLIENT_MODULE_CACHE_CONTROL = "public, max-age=31536000, immutable";

function sameArtifactPins(
  left: ArtifactPins | undefined,
  right: ArtifactPins | undefined,
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.programId === right.programId &&
      left.activationId === right.activationId)
  );
}

function soleApplicationRoutePath(id: "pin-policy"): string {
  const pathnames = applicationRoutePathnames(id);
  if (pathnames.length !== 1) {
    throw new Error(`application route ${id} must own exactly one pathname`);
  }
  return pathnames[0]!.slice(1);
}

const PIN_POLICY_ROUTE_PATH = soleApplicationRoutePath("pin-policy");

/** Per-request mutable state threaded through the handler + record sites. A write
 *  records INSIDE its own transaction, so the [write] path reads `pins` off here
 *  rather than re-deriving them. */
interface WriteState {
  wrote: boolean;
  txn: SubstrateTxn | undefined;
  error: unknown;
  /** Pin provenance resolved at [pin] — the in-txn write record carries it. */
  pin: RequestPin;
  /** The `now` sampled for this request, if any — recorded on the request record
   *  (sampled ⇔ recorded). */
  pins?: RequestRecord["pins"];
  /** Every async storage operation started by residue, including discarded promises. */
  pendingStorage: Promise<unknown>[];
  /**
   * Where `Storage.metadata` reads run: the request's application transaction once it began, else
   * their own. Absent, they read through the host's storage client.
   */
  storageTransaction?: ApplicationStorageReads;
}

/** Uniform response body shape. Codes ride the body; HTTP status is transport
 *  convenience only. */
type ResponseBody =
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false;
      readonly code: string;
      readonly fault: string;
      readonly message?: string;
      /** Typed repair (#75) — present only when the diagnostic carried one. */
      readonly repair?: unknown;
      /** Display-string projection of an uncaught authored throw (KST_UNCAUGHT_THROW).
       *  Own field — `message` stays the code. */
      readonly thrown?: string;
    };

/**
 * Disposal's in-flight drain budget (ms), before remaining connections are
 * force-closed. Must stay comfortably BELOW any container stop grace, because
 * total disposal is this drain plus `pool.end()`.
 */
export const SHUTDOWN_DRAIN_MS = 2_000;

const SERVED_SURFACE_ADMITTED_METHOD = "POST";
const SOLID_JSON_RESPONSE_HEADERS = Object.freeze({
  "x-server-function-format": "8",
});
const SOLID_JSON_ERROR_RESPONSE_HEADERS = Object.freeze({
  ...SOLID_JSON_RESPONSE_HEADERS,
  "x-server-function-error": "true",
});
const KARST_INVOCATION_ID_HEADER = "x-karst-invocation-id";

/** Zero-placeholder meters — production requests use `RequestMeter`.
 *  When it does, (m) is its design input: per-handler data-plane budgets
 *  (rows/bytes read, writes) as an enforced axis beside fuel — fuel meters compute,
 *  this meters DB I/O (third pass). */
const ZERO_METERS: Meters = { fuelUsed: 0, allocUnits: 0, wallMs: 0 };

/**
 * Security boundary for ctx.storage.grantUpload after the authored policy has
 * been validated. Every nondeterministic input is explicit, and the
 * token is recorded only after the production signer succeeds.
 */
export async function mintStorageUploadGrant(input: {
  readonly tenantId: string;
  readonly principal: string | null;
  readonly policy: UploadGrantPolicy;
  readonly quota: StorageQuotaConfig;
  readonly nowMs: number;
  readonly jti: string;
  readonly rows: Parameters<typeof mintStorageGrant>[0]["rows"];
  readonly secret: string;
  readonly recordGrant: (token: string) => void;
}): Promise<string> {
  const { token } = await mintStorageGrant({
    tenantId: input.tenantId,
    principal: input.principal,
    policy: input.policy,
    quota: input.quota,
    nowMs: input.nowMs,
    jti: input.jti,
    rows: input.rows,
    secret: input.secret,
  });
  input.recordGrant(token);
  return token;
}

/** The client percent-encodes the file name; malformed encoding drops it, so an
 * extension-based accept rule fails closed. */
function decodeStorageFilename(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  try {
    return decodeURIComponent(header);
  } catch {
    return undefined;
  }
}

function storageDiagnostic(
  code: "KST_STORAGE_PROVIDER_INCONSISTENT",
  fault: "system",
): Error & { readonly code: string; readonly fault: "system" } {
  return Object.assign(new Error(code), { code, fault });
}

/** A `Storage.metadata` refusal authored code can repair; its repair crosses to the client. */
function storageMetadataRefusal(
  code: "KST_STORAGE_ACCESS_DENIED" | "KST_STORAGE_REQUEST_INVALID",
  id: "check-storage-authorization" | "correct-storage-request",
  reason: "bad-request" | "not-found",
): Error & { readonly code: string; readonly fault: "user" } {
  return Object.assign(new Error(code), {
    code,
    fault: "user" as const,
    repair: { id, params: { reason } },
  });
}

/**
 * A Worker's capability call arrives outside the attempt's rollback boundary, so each read binds
 * back to the invocation's own context.
 */
function boundStorageReads(reads: ApplicationStorageReads): ApplicationStorageReads {
  return {
    storage: {
      lookupObject: AsyncResource.bind(reads.storage.lookupObject),
      lookupRefs: AsyncResource.bind(reads.storage.lookupRefs),
    },
    project: { readable: AsyncResource.bind(reads.project.readable) },
  };
}

/**
 * `Storage.metadata`'s reads through `read`, which runs each inside the invocation's begun
 * transaction or, before one began, in its own.
 */
function storageReadsThrough(
  read: <R>(work: (transaction: ApplicationTransaction) => Promise<R>) => Promise<R>,
): ApplicationStorageReads {
  return {
    storage: {
      lookupObject: (hash) => read((transaction) => transaction.storage.lookupObject(hash)),
      lookupRefs: (hash) => read((transaction) => transaction.storage.lookupRefs(hash)),
    },
    project: {
      readable: (entity, id, context) =>
        read((transaction) => transaction.project.readable(entity, id, context)),
    },
  };
}

/** KST_CAPABILITY_USED_OUTSIDE_REQUEST: a module route's or program's database or storage use after its invocation settled. */
function invocationDatabaseLifetime(): Error {
  return Object.assign(
    new Error("KST_CAPABILITY_USED_OUTSIDE_REQUEST: database work outlived the invocation"),
    {
      code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST" as const,
      fault: "user" as const,
    },
  );
}

/** The image whose collections' read rules decide a storage read. */
type StorageRuleImage = Pick<PinnedVersion, "artifact" | "releaseImageId">;

/** Metadata projection exposed to interpreted/residue code: ledger fields only,
 * never bytes or provider handles. */
export const STORAGE_METADATA_TAPE_ENTITY = "karst.storage_object";

export type StorageMetadata = {
  readonly size: number;
  readonly contentType: string;
  readonly state: StorageObjectRow["state"];
};

/** Pure projection shared by the live ledger lookup and replay's recorded row. */
export function storageMetadataFromRow(row: unknown): StorageMetadata {
  if (typeof row !== "object" || row === null)
    throw storageDiagnostic("KST_STORAGE_PROVIDER_INCONSISTENT", "system");
  const value = row as Partial<StorageObjectRow> & { sizeBytes?: unknown };
  const size = Number(value.sizeBytes);
  if (
    !Number.isSafeInteger(size) ||
    size < 0 ||
    typeof value.contentType !== "string" ||
    (value.state !== "pending" && value.state !== "attached" && value.state !== "orphaned")
  ) {
    throw storageDiagnostic("KST_STORAGE_PROVIDER_INCONSISTENT", "system");
  }
  return {
    size,
    contentType: value.contentType,
    state: value.state,
  };
}

function storageContentHashOf(value: unknown): ContentHash {
  let candidate: unknown = value;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const blob = value as Record<string, unknown>;
    const keys = Object.keys(blob);
    const canonical =
      Object.getPrototypeOf(value) === Object.prototype &&
      keys.includes("ref") &&
      keys.every((key) => key === "ref" || key === "name") &&
      (!("name" in blob) || typeof blob.name === "string");
    if (!canonical) {
      throw storageMetadataRefusal(
        "KST_STORAGE_REQUEST_INVALID",
        "correct-storage-request",
        "bad-request",
      );
    }
    candidate = blob.ref;
  }
  if (typeof candidate !== "string" || !isContentHash(candidate)) {
    throw storageMetadataRefusal(
      "KST_STORAGE_REQUEST_INVALID",
      "correct-storage-request",
      "bad-request",
    );
  }
  return candidate;
}

/** Replay-only synchronous lookup over the recorded ledger tape (never live IO). */
export function storageMetadataFromRecordedLookup(
  value: unknown,
  lookup: (hash: ContentHash) => unknown,
): StorageMetadata {
  const hash = storageContentHashOf(value);
  const row = lookup(hash);
  if (row === null) {
    throw storageMetadataRefusal(
      "KST_STORAGE_ACCESS_DENIED",
      "check-storage-authorization",
      "not-found",
    );
  }
  return storageMetadataFromRow(row);
}

export async function storageMetadataFromLookup(
  value: unknown,
  lookup: (hash: ContentHash) => Promise<StorageObjectRow | null>,
): Promise<StorageMetadata> {
  const hash = storageContentHashOf(value);
  const row = await lookup(hash);
  if (row === null) {
    throw storageMetadataRefusal(
      "KST_STORAGE_ACCESS_DENIED",
      "check-storage-authorization",
      "not-found",
    );
  }
  return storageMetadataFromRow(row);
}

/** KST_STORAGE_REQUEST_INVALID `no-project-database`: a storage write or grant on a host without a project database. */
function storageUnprovisionedRefusal() {
  return storageRefusal(
    409,
    "no-project-database",
    "this project has no project database; declare a collection or a server function to store files",
  );
}

function storageNarrowEnvelope(envelope: Signature): Signature {
  if (!envelope.effects.some((edge) => edge.kind === "reads" && edge.subject === "storage")) {
    return envelope;
  }
  return {
    ...envelope,
    effects: envelope.effects.map((edge) =>
      edge.kind === "reads" && edge.subject === "storage"
        ? { kind: "calls" as const, subject: "storage.metadata", tier: edge.tier }
        : edge,
    ),
  };
}

/**
 * FILE (COMMENT): the token stays a live bearer credential until its upload or `exp`, here and in
 * the invocation journal's result. Reading these rows already outranks one upload's authority.
 */
function withGrantPin(
  pins: RequestRecord["pins"],
  nowPin: NowPin,
  token: string,
): NonNullable<RequestRecord["pins"]> {
  const now = nowPin.sampled();
  return {
    ...pins,
    ...(now === undefined ? {} : { now }),
    grants: [...(pins?.grants ?? []), token],
  };
}

/** A coded fault classification extracted from a thrown error. Uncoded throws
 *  (a residue crash with no `code`) surface as a system fault under KST_UNCODED_INTERNAL_ERROR —
 *  the dedicated internal-fault code minted 2026-07-06 off the earlier
 *  interim KST_VERSION_NOT_FOUND borrow. The
 *  uncoded branch's response message is GENERIC: raw error text (which may carry
 *  residue/internal detail) stays server-side on the thrown object only, never
 *  in the response body. */
/** @internal Closed parser used by the ordinary host response boundary. */
export function wireRepairOf(err: unknown): unknown {
  if (typeof err !== "object" || err === null || types.isProxy(err)) return undefined;
  const repairDescriptor = Object.getOwnPropertyDescriptor(err, "repair");
  const repair =
    repairDescriptor !== undefined && "value" in repairDescriptor
      ? repairDescriptor.value
      : undefined;
  if (typeof repair !== "object" || repair === null || types.isProxy(repair)) return undefined;
  const idDescriptor = Object.getOwnPropertyDescriptor(repair, "id");
  const paramsDescriptor = Object.getOwnPropertyDescriptor(repair, "params");
  const id = idDescriptor !== undefined && "value" in idDescriptor ? idDescriptor.value : undefined;
  const params =
    paramsDescriptor !== undefined && "value" in paramsDescriptor
      ? paramsDescriptor.value
      : undefined;
  if (typeof id !== "string" || typeof params !== "object" || params === null) return undefined;
  if (
    id === "correct-create-rows" ||
    id === "satisfy-access-rule" ||
    id === "omit-denied-field" ||
    id === "omit-owner-field" ||
    id === "reduce-iteration-or-split-node"
  ) {
    const code = Object.getOwnPropertyDescriptor(err, "code")?.value;
    const fault = Object.getOwnPropertyDescriptor(err, "fault")?.value;
    return handlerRejectDiagnostic(code, fault, repair)?.repair;
  }
  const strings = (value: unknown): value is readonly string[] =>
    Array.isArray(value) && value.every((entry) => typeof entry === "string");
  if (id === "sync-declaration") {
    const { add, remove } = params as { add?: unknown; remove?: unknown };
    return strings(add) && strings(remove)
      ? { id, params: { add: [...add], remove: [...remove] } }
      : undefined;
  }
  if (id === "correct-storage-request") {
    const { reason } = params as { reason?: unknown };
    return typeof reason === "string" && STORAGE_GRANT_REFUSAL_REASONS.has(reason)
      ? { id, params: { reason } }
      : undefined;
  }
  if (id === "fix-route") {
    const { available } = params as { available?: unknown };
    return strings(available) ? { id, params: { available: [...available] } } : undefined;
  }
  if (id === "fix-args") {
    const { issues } = params as { issues?: unknown };
    return strings(issues) ? { id, params: { issues: [...issues] } } : undefined;
  }
  if (id === "refresh-row-and-retry") {
    const coded = err as { code?: unknown; fault?: unknown };
    if (types.isProxy(repair) || types.isProxy(params) || Array.isArray(params)) return undefined;
    let candidate: Readonly<Record<string, unknown>>;
    try {
      const repairPrototype = Object.getPrototypeOf(repair);
      const paramsPrototype = Object.getPrototypeOf(params);
      const repairKeys = Reflect.ownKeys(repair);
      const paramsKeys = Reflect.ownKeys(params);
      if (
        (repairPrototype !== Object.prototype && repairPrototype !== null) ||
        (paramsPrototype !== Object.prototype && paramsPrototype !== null) ||
        repairKeys.length !== 2 ||
        !repairKeys.includes("id") ||
        !repairKeys.includes("params") ||
        paramsKeys.length !== 3 ||
        !paramsKeys.includes("op") ||
        !paramsKeys.includes("entity") ||
        !paramsKeys.includes("id") ||
        repairKeys.some((key) => {
          const descriptor = Object.getOwnPropertyDescriptor(repair, key);
          return (
            typeof key !== "string" || descriptor?.enumerable !== true || !("value" in descriptor)
          );
        }) ||
        paramsKeys.some((key) => {
          const descriptor = Object.getOwnPropertyDescriptor(params, key);
          return (
            typeof key !== "string" || descriptor?.enumerable !== true || !("value" in descriptor)
          );
        })
      )
        return undefined;
      candidate = params as Readonly<Record<string, unknown>>;
    } catch {
      return undefined;
    }
    if (
      coded.code !== "KST_WRITE_TARGET_STALE" ||
      coded.fault !== "user" ||
      (candidate.op !== "update" && candidate.op !== "delete") ||
      typeof candidate.entity !== "string" ||
      candidate.entity.length === 0 ||
      typeof candidate.id !== "string" ||
      candidate.id.length === 0
    )
      return undefined;
    return {
      id,
      params: { op: candidate.op, entity: candidate.entity, id: candidate.id },
    };
  }
  if (id === "republish-version") {
    const { version, reason, module, specifier } = params as {
      version?: unknown;
      reason?: unknown;
      module?: unknown;
      specifier?: unknown;
    };
    const reasons = new Set([
      "invalid-layout",
      "package-unavailable",
      "activation-failed",
      "worker-crashed",
      "version-not-loaded",
      "route-not-loaded",
      "disposing",
      "disposal-timeout",
    ]);
    if (
      typeof version !== "string" ||
      version.length === 0 ||
      typeof reason !== "string" ||
      !reasons.has(reason) ||
      (module !== undefined && typeof module !== "string") ||
      (specifier !== undefined && typeof specifier !== "string")
    )
      return undefined;
    return {
      id,
      params: {
        version,
        reason,
        ...(module === undefined ? {} : { module }),
        ...(specifier === undefined ? {} : { specifier }),
      },
    };
  }
  return undefined;
}

function trustedApplicationDatabaseFaultOf(err: unknown):
  | {
      readonly code:
        | "KST_UNIQUE_FIELD_CONFLICT"
        | "KST_REFERENCE_CONSTRAINT_VIOLATED"
        | "KST_DATABASE_EXECUTION_FAILED";
      readonly fault: "user" | "system";
      readonly message: string;
      readonly repair: Readonly<Record<string, unknown>>;
    }
  | undefined {
  const trusted = readTrustedApplicationDatabaseError(err);
  const repair = trusted?.repair;
  const params = repair?.params;
  if (trusted === undefined || repair === undefined || params === undefined) return undefined;
  const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

  if (
    trusted.code === "KST_UNIQUE_FIELD_CONFLICT" &&
    trusted.fault === "user" &&
    repair.id === "deduplicate-values-and-retry" &&
    text(params.entity) &&
    text(params.field)
  ) {
    return {
      code: trusted.code,
      fault: trusted.fault,
      message: trusted.message,
      repair: {
        id: repair.id,
        params: { entity: params.entity, field: params.field },
      },
    };
  }
  if (
    trusted.code === "KST_REFERENCE_CONSTRAINT_VIOLATED" &&
    trusted.fault === "user" &&
    repair.id === "resolve-reference-constraint" &&
    (params.reason === "missing-target" || params.reason === "restrict-delete") &&
    text(params.sourceEntity) &&
    text(params.field) &&
    text(params.targetEntity) &&
    text(params.targetId)
  ) {
    return {
      code: trusted.code,
      fault: trusted.fault,
      message: trusted.message,
      repair: {
        id: repair.id,
        params: {
          reason: params.reason,
          sourceEntity: params.sourceEntity,
          field: params.field,
          targetEntity: params.targetEntity,
          targetId: params.targetId,
        },
      },
    };
  }
  const phases = new Set(["bind", "execute", "translate", "decode-result", "session-scope"]);
  const reasons = new Set([
    "primary-key-collision",
    "unresolved-constraint",
    "malformed-wrapper",
    "unbranded-cause",
    "vehicle-failure",
    "malformed-write-values",
    "malformed-result",
    "malformed-affected-count",
    "session-refusal",
    "change-journal-uninitialized",
    "change-journal-incarnation-mismatch",
    "change-journal-corrupt",
    "change-journal-compaction-refused",
    "change-journal-already-appended",
    "canonical-database-realized",
    "collection-dialect-mismatch",
  ]);
  if (
    trusted.code === "KST_DATABASE_EXECUTION_FAILED" &&
    trusted.fault === "system" &&
    repair.id === "report-system-fault" &&
    params.component === "physical-database" &&
    text(params.phase) &&
    phases.has(params.phase) &&
    text(params.reason) &&
    reasons.has(params.reason)
  ) {
    return {
      code: trusted.code,
      fault: trusted.fault,
      message: trusted.message,
      repair: {
        id: repair.id,
        params: {
          component: params.component,
          phase: params.phase,
          reason: params.reason,
        },
      },
    };
  }
  return undefined;
}

function faultOf(err: unknown): {
  code: string;
  fault: "user" | "system";
  message: string;
  repair?: unknown;
} {
  const trustedApplicationDatabaseFault = trustedApplicationDatabaseFaultOf(err);
  if (trustedApplicationDatabaseFault !== undefined) {
    return trustedApplicationDatabaseFault;
  }
  // A relaxed interpreter-raised error leaves as a realm error; its origin carries the code.
  const origin = runtimeErrorOrigin(err);
  if (origin !== undefined) {
    return {
      code: origin.code,
      fault: INTERP_FAULT[origin.code] ?? "system",
      message: origin.code,
    };
  }
  if (
    typeof err === "object" &&
    err !== null &&
    typeof (err as { code?: unknown }).code === "string"
  ) {
    const e = err as { code: string; fault?: unknown; message?: string };
    // Self-carrying fault first (MeterAbort, CapabilityDeniedError).
    if (e.fault === "user" || e.fault === "system") {
      const repair = wireRepairOf(err);
      return {
        code: e.code,
        fault: e.fault,
        message: e.message ?? e.code,
        ...(repair !== undefined ? { repair } : {}),
      };
    }
    // InterpError carries code but no fault — classify from the same INTERP_FAULT
    // registry the handler vehicle uses.
    if (err instanceof InterpError) {
      return { code: e.code, fault: INTERP_FAULT[e.code] ?? "system", message: e.code };
    }
  }
  return { code: "KST_UNCODED_INTERNAL_ERROR", fault: "system", message: "internal error" };
}

const MODULE_CAPABILITY_RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
/** The image a request runs on: its pin, its provenance and the id the pin policy hashed. */
interface RequestImageSelection {
  readonly requestId: string;
  readonly pinned: PinnedVersion;
  readonly requestPin: RequestPin;
}

/** Statuses whose response carries no body (Fetch "null body status"). */
const HTTP_NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

const MODULE_EVENT_CREDENTIAL_HEADERS = new Set([
  "authorization",
  "cookie",
  "x-api-key",
  "x-karst-user",
  HTTP_ENTRY_PUBLIC_ORIGIN_HEADER,
  HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER,
]);

/**
 * Fetch-shaped request data for Solid's request event; authority stays in the port closure.
 * Behind the project gateway the origin is the public one the client requested, as for HTTP
 * entries: the URL, `host`, `origin` and a same-origin `referer` all name it, so native
 * single-flight's same-origin Referer check holds. `secret` is the host token that proves
 * the gateway's carrier.
 */
function moduleRequestEvent(
  req: HostRequest,
  secret: string,
): {
  readonly url: string;
  readonly method: string;
  readonly headers: readonly (readonly [string, string])[];
} {
  const internalOrigin = requestEventOrigin(req.headers.host);
  const publicOrigin = httpEntryPublicOrigin(req.headers, secret);
  const forwarded = publicOrigin === undefined ? undefined : { publicOrigin, internalOrigin };
  const headers: [string, string][] = [];
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || MODULE_EVENT_CREDENTIAL_HEADERS.has(name)) continue;
    headers.push([
      name,
      forwarded === undefined ? value : publicOriginHeader(name, value, forwarded),
    ]);
  }
  return {
    url: `${publicOrigin ?? internalOrigin}${req.url}`,
    method: req.method ?? "POST",
    headers,
  };
}

/** The request event's URL: the request's own, under the caller's public origin. */
function moduleRequestUrl(req: HostRequest, secret: string): string {
  const origin = httpEntryPublicOrigin(req.headers, secret) ?? requestEventOrigin(req.headers.host);
  return `${origin}${req.url}`;
}

/**
 * The request event's origin from `Host`. A Host that is not exactly one authority (a repeated
 * field arrives joined as `a, b`) names no URL: the caller's request is refused as a user fault,
 * never failed as a system fault.
 */
function requestEventOrigin(host: string | undefined): string {
  if (host === undefined) return "http://karst.invalid";
  try {
    const url = new URL(`http://${host}`);
    if (
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === "" &&
      url.username === "" &&
      url.password === ""
    )
      return url.origin;
  } catch {
    // Refused below.
  }
  throw Object.assign(new Error("request Host header does not name exactly one authority"), {
    code: "host-header-invalid" as const,
    fault: "user" as const,
  });
}

interface SolidModuleCall {
  readonly id: string;
  readonly args: readonly unknown[];
  readonly request: ModuleHttpRequest;
}

function solidFunctionId(req: HostRequest): string | undefined {
  const url = new URL(req.url ?? "/_server", "http://karst.invalid");
  return serverFunctionIdFromPathname(url.pathname);
}

/** One RPC decode point: roster, then envelope, then the already-narrowed request ctx. */
export function moduleCapabilityCall(
  ctx: unknown,
  input: {
    readonly version: string;
    readonly route: RouteEntry;
    readonly serverTableEntities: Readonly<Record<string, string>> | undefined;
    readonly moduleAuthority?: ApplicationPhysicalDatabaseBinder["moduleAuthority"];
    readonly insertPreparation?: ModuleInsertPreparation;
    readonly collectionGeneration?: string;
    readonly databaseQuery: ModuleDatabaseQueryCall | undefined;
  },
): ModuleCapabilityCall {
  const callDatabase = moduleDatabaseCapabilityCall({
    version: input.version,
    route: input.route,
    serverTableEntities: input.serverTableEntities,
    ...(input.moduleAuthority === undefined ? {} : { moduleAuthority: input.moduleAuthority }),
    ...(input.insertPreparation === undefined
      ? {}
      : { insertPreparation: input.insertPreparation }),
    ...(input.collectionGeneration === undefined
      ? {}
      : { collectionGeneration: input.collectionGeneration }),
    ...(input.databaseQuery === undefined ? {} : { query: input.databaseQuery }),
  });
  return (path, args, call): unknown => {
    if (isModuleDatabasePath(path) && routeUsesDatabase(input.route, input.serverTableEntities)) {
      return callDatabase(path, args);
    }
    assertCapabilityImportPath(path, input.route.capabilityImports);
    if (isModuleDatabasePath(path)) return callDatabase(path, args);
    if (path.length === 0) {
      throw new CapabilityDeniedError("ctx", null);
    }
    if (path[0] === "db") {
      assertCapabilityEnvelopePath(path, input.route.envelope);
    }
    let value = ctx;
    let receiver: unknown;
    for (const part of path) {
      if (MODULE_CAPABILITY_RESERVED_KEYS.has(part)) {
        throw new CapabilityDeniedError(`ctx.${path.join(".")}`, null);
      }
      receiver = value;
      // Own members only: an inherited `call`, `apply` or `bind` would run a capability with a path
      // and arguments that `storageCallArguments` never sees.
      value = Object.hasOwn(Object(value), part) ? Reflect.get(Object(value), part) : undefined;
    }
    // `karst/auth` exposes request identity as `currentUser()`. The narrowed
    // host root keeps identity as data for authorization; this one exact call
    // shape is the module bridge from the accessor to that data.
    if (path.length === 1 && path[0] === "me" && args.length === 0) return value;
    if (typeof value !== "function") {
      throw new CapabilityDeniedError(`ctx.${path.join(".")}`, null);
    }
    return Reflect.apply(value, receiver, storageCallArguments(path, args, call));
  };
}

/**
 * `Storage.metadata` on the host takes the blob and the Worker's system flag. The flag comes only from
 * the capability message, so an authored second argument never reaches it.
 */
function storageCallArguments(
  path: readonly string[],
  args: readonly unknown[],
  call: ModuleCapabilityCallScope | undefined,
): readonly unknown[] {
  return path.length === 2 && path[0] === "storage" && path[1] === "metadata"
    ? [args[0], call?.system === true]
    : args;
}

/** Project request identity only for the route that admitted `karst/auth`. */
function moduleCurrentUserOption(
  route: RouteEntry,
  me: CtxMe | null,
): { readonly currentUser?: CurrentUser | null } {
  const imported =
    route.capabilityImports?.some(
      (binding) => binding.path.length === 1 && binding.path[0] === "me",
    ) ?? false;
  return imported ? { currentUser: currentUserOf(me) } : {};
}

/**
 * Release-image-owned database bindings are intentionally held outside the
 * public host object shape. This source-only accessor is the narrow seam used
 * by application transaction composition; it is absent from the package
 * barrel and grants no session or database operation by itself.
 */
const APPLICATION_DATABASE_BINDINGS = new WeakMap<ServerHost, ApplicationDatabaseBindingCache>();
const APPLICATION_WRITE_STAGES = new WeakMap<
  ServerHost,
  Map<ReleaseImageId, ApplicationWriteStage>
>();
const APPLICATION_TRANSACTION_RUNNERS = new WeakMap<
  ServerHost,
  Map<ReleaseImageId, ApplicationTransactionRunner>
>();
/** Anonymous-perimeter scans of retained deeply frozen asset entries; `null` admits. */
const PERIMETER_ASSET_SCANS = new WeakMap<
  AssetEntry,
  NonNullable<ReturnType<typeof scanAnonymousSurface>> | null
>();

const QUERY_SNAPSHOT_ASSEMBLIES = new WeakMap<
  ServerHost,
  Map<ReleaseImageId, QuerySnapshotAssembly>
>();

/** What a switch compares of the image an assembly answers for (`queryBindingCarryDecision`). */
interface QueryBindingImageSource {
  readonly artifact: VersionArtifact;
  readonly selected: AdmittedSelectedArtifact | undefined;
  readonly projection: ShapeProjection;
  readonly journalTable: (entity: string) => string | undefined;
  readonly presented: () => ReadonlySet<string>;
  /** Each served query version's source reference, read at the first switch that needs it. */
  queries?: ReadonlyMap<QueryVersionId, string>;
}
const QUERY_BINDING_IMAGES = new WeakMap<QuerySnapshotAssembly, QueryBindingImageSource>();
const NO_PRESENTED_TABLES: ReadonlySet<string> = Object.freeze(new Set<string>());
const noJournalTable = (): undefined => undefined;

/** Each query version `selected` serves, with its source server reference; none when unreadable. */
function servedQueriesOf(
  selected: AdmittedSelectedArtifact | undefined,
): ReadonlyMap<QueryVersionId, string> {
  const queries = new Map<QueryVersionId, string>();
  const bound = selected?.nativeSolidDataOperations;
  if (bound === undefined) return queries;
  try {
    for (const row of boundNativeSolidDataOperationsOf(bound).operations.queries)
      queries.set(queryVersionId(row.queryVersion), row.sourceServerReferenceId);
  } catch {
    queries.clear();
  }
  return queries;
}

function applicationDatabaseBindings(host: ServerHost): ApplicationDatabaseBindingCache {
  let bindings = APPLICATION_DATABASE_BINDINGS.get(host);
  if (bindings === undefined) {
    bindings = createApplicationDatabaseBindingCache();
    APPLICATION_DATABASE_BINDINGS.set(host, bindings);
  }
  return bindings;
}

/** @internal Package-private transaction-composition lookup. */
export function applicationPhysicalDatabaseBinderForHost(
  host: ServerHost,
  releaseImageId: ReleaseImageId,
): ApplicationPhysicalDatabaseBinder | undefined {
  return APPLICATION_DATABASE_BINDINGS.get(host)?.get(releaseImageId)?.binder;
}

/** @internal Source-only exact-image projection lifecycle proof seam. */
function applicationDatabaseProjectionForHost(
  host: ServerHost,
  releaseImageId: ReleaseImageId,
): ShapeProjection | undefined {
  return applicationDatabaseBindingForHost(host, releaseImageId)?.projection;
}

function applicationDatabaseBindingForHost(host: ServerHost, releaseImageId: ReleaseImageId) {
  return APPLICATION_DATABASE_BINDINGS.get(host)?.get(releaseImageId);
}

/** @internal Source-only proof seam for image-bound writer lifecycle tests. */
export function applicationWriteStageForHost(
  host: ServerHost,
  releaseImageId: ReleaseImageId,
): ApplicationWriteStage | undefined {
  return APPLICATION_WRITE_STAGES.get(host)?.get(releaseImageId);
}

/** @internal Source-only proof seam for exact-image transaction-runner lifecycle tests. */
export function applicationTransactionRunnerForHost(
  host: ServerHost,
  releaseImageId: ReleaseImageId,
): ApplicationTransactionRunner | undefined {
  return APPLICATION_TRANSACTION_RUNNERS.get(host)?.get(releaseImageId);
}

/** @internal Source-only proof seam for exact-image query snapshot producer tests. */
export function querySnapshotProducerForHost(
  host: ServerHost,
  releaseImageId: ReleaseImageId,
): QuerySnapshotProducer | undefined {
  return QUERY_SNAPSHOT_ASSEMBLIES.get(host)?.get(releaseImageId)?.producer;
}

/** @internal Source-only composition seam for the coordinator snapshot attempt. */
export function querySnapshotAttemptForHost(
  host: ServerHost,
  releaseImageId: ReleaseImageId,
): QuerySnapshotAttemptAuthority | undefined {
  return QUERY_SNAPSHOT_ASSEMBLIES.get(host)?.get(releaseImageId)?.attempt;
}

/** @internal Source-only crash-window recovery seam. */
export function querySnapshotRecoveryForHost(
  host: ServerHost,
  releaseImageId: ReleaseImageId,
): QueryRefreshRecovery | undefined {
  return QUERY_SNAPSHOT_ASSEMBLIES.get(host)?.get(releaseImageId)?.recovery;
}

/** @internal Source-only GET/produce failure injection. */
export function querySnapshotFaultForHost(
  host: ServerHost,
  releaseImageId: ReleaseImageId,
): QuerySnapshotExecutionFault | undefined {
  return QUERY_SNAPSHOT_ASSEMBLIES.get(host)?.get(releaseImageId)?.fault;
}

function queryRefreshWirePortForHost(
  host: ServerHost,
  releaseImageId: ReleaseImageId,
): QueryRefreshWirePort | undefined {
  const assembly = querySnapshotAssemblyForHost(host, releaseImageId);
  if (assembly === undefined) return undefined;
  return Object.freeze({
    lookup: assembly.producer.lookup,
    scanBinding: assembly.producer.scanBinding,
    carried: (handle: string) => {
      for (const [image, other] of QUERY_SNAPSHOT_ASSEMBLIES.get(host) ?? []) {
        if (image === releaseImageId) continue;
        const record = other.producer.lookup(handle);
        if (record !== undefined) return record;
      }
      return undefined;
    },
    subscribeLive: assembly.recovery.subscribe,
    unsubscribeLive: assembly.recovery.unsubscribe,
  });
}

function querySnapshotAssemblyForHost(
  host: ServerHost,
  releaseImageId: ReleaseImageId,
): QuerySnapshotAssembly | undefined {
  return QUERY_SNAPSHOT_ASSEMBLIES.get(host)?.get(releaseImageId);
}

/**
 * @internal Source-only: a live binding's read dependency made unknown, as a raw SQL read mints
 * one where the database serves `drizzle`.
 */
export function unknownQueryBindingDependencyForHost(
  host: ServerHost,
  releaseImageId: ReleaseImageId,
  handle: string,
): void {
  const assembly = querySnapshotAssemblyForHost(host, releaseImageId);
  const record = assembly?.producer.lookup(handle);
  if (assembly === undefined || record === undefined) throw new Error(`no binding ${handle}`);
  assembly.adopt({ ...record, dependency: Object.freeze({ kind: "unknown" }) }, releaseImageId, {
    leaseEndsAt: undefined,
    held: false,
    announced: undefined,
  });
}

function disposeQuerySnapshotProducers(host: ServerHost, releaseImageId?: ReleaseImageId): void {
  const assemblies = QUERY_SNAPSHOT_ASSEMBLIES.get(host);
  if (assemblies === undefined) return;
  if (releaseImageId === undefined) {
    for (const assembly of assemblies.values()) {
      assembly.recovery.dispose();
      assembly.producer.disposeAll();
    }
    QUERY_SNAPSHOT_ASSEMBLIES.delete(host);
    return;
  }
  const assembly = assemblies.get(releaseImageId);
  assembly?.recovery.dispose();
  assembly?.producer.disposeAll();
  assemblies.delete(releaseImageId);
}

/** Over every image: a page on a retained predecessor streams that image's bindings. */
function closeQueryBindingsForHost(host: ServerHost, request: QueryBindingCloseRequestV1): number {
  let closed = 0;
  for (const assembly of QUERY_SNAPSHOT_ASSEMBLIES.get(host)?.values() ?? []) {
    for (const { handle, identity } of assembly.producer.selected(request)) {
      assembly.recovery.publishTerminal(handle, queryTransportFailure(identity.generation));
      assembly.producer.dispose(handle);
      closed += 1;
    }
  }
  return closed;
}

function applicationModuleDatabaseAuthorityForHost(
  host: ServerHost,
  releaseImageId: ReleaseImageId,
): {
  readonly serverTableEntities: Readonly<Record<string, string>> | undefined;
  readonly moduleAuthority?: ApplicationPhysicalDatabaseBinder["moduleAuthority"];
  readonly collectionGeneration?: string;
} {
  const binding = applicationDatabaseBindingForHost(host, releaseImageId);
  return binding?.modulePackets === undefined
    ? Object.freeze({ serverTableEntities: undefined })
    : Object.freeze({
        serverTableEntities: binding.modulePackets.serverTableEntities,
        moduleAuthority: binding.modulePackets.moduleAuthority,
        collectionGeneration: binding.projection.collectionFacts.generation,
      });
}

function stagedModuleQueryForHost(
  host: ServerHost,
  releaseImageId: ReleaseImageId,
  transaction: ApplicationTransaction,
): ModuleDatabaseQueryCall {
  const binding = applicationDatabaseBindingForHost(host, releaseImageId);
  const writeStage = applicationWriteStageForHost(host, releaseImageId);
  if (binding?.modulePackets?.moduleAuthority === undefined || writeStage === undefined) {
    throw Object.assign(new Error("module database stage is unavailable"), {
      code: "KST_DATABASE_ADAPTER_MISSING" as const,
      fault: "system" as const,
    });
  }
  return stagedModuleDatabaseQuery({
    transaction,
    authority: binding.modulePackets.moduleAuthority,
    projection: binding.projection,
    writeStage,
  });
}

/** The image's entity declarations for the named entities, in declaration order. */
function entityDeclarationsNamed(
  artifact: VersionArtifact,
  names: Iterable<string>,
): readonly EntityStatement[] {
  const wanted = new Set(names);
  return (artifact.entities ?? []).filter((entity) => wanted.has(entity.name));
}

export class ServerHost {
  static {
    previewPinOf = (host, key) => host.#pinPreview(key);
    imageTableKeysOf = (host) =>
      Object.freeze({
        writeStages: [...(APPLICATION_WRITE_STAGES.get(host)?.keys() ?? [])],
        transactionRunners: [...(APPLICATION_TRANSACTION_RUNNERS.get(host)?.keys() ?? [])],
        querySnapshots: [...(QUERY_SNAPSHOT_ASSEMBLIES.get(host)?.keys() ?? [])],
        entityMaps: [...host.#entityMaps.keys()],
        queryReadUnions: [...host.#queryReadUnions.keys()],
        provisionalImages: [...host.#provisionalImages.keys()],
      });
  }

  /** Replaced once, by `attachDatabase`; every other field is fixed at construction. */
  #cfg: HostConfig;
  readonly #hostIncarnation = globalThis.crypto.randomUUID();
  #activationReceipt: ServerHostActivationReceiptV1 | undefined;
  /**
   * What the last activation's `serverSide` value was decided by; undefined before the first one
   * and after a server preview apply, so the next activation gets a fresh value. An environment
   * apply renews it at once (`applyEnvironment`).
   */
  #serverSide:
    | Readonly<{ value: string; execution: string; record: string | undefined }>
    | undefined;
  readonly #store: FsArtifactStore;
  readonly #serving: ServingState;
  /** SSR bootstrap leases (host half of `UiDelivery.bootstrap`); see `ui-bootstrap.ts`. */
  /** Built once at construction; absent with auth disabled. */
  readonly #verifyUserAssertion: UserAssertionVerifier | undefined;
  readonly #uiBootstrap: UiBootstrapHost;
  readonly #uiFrameDelivery: UiFrameDeliveryHost;
  /** The live bootstrap lease an attempt-scoped request resolved to, for its whole async extent. */
  readonly #attemptLeases = new WeakMap<HostResponse, UiBootstrapLease>();
  readonly #modules: ModuleExecutor;
  /**
   * Live queries' read unions per Worker generation (its `instanceId`), so a `reused` or `updated`
   * image keeps them with the module state an author cache lives in, and a `created` one starts
   * empty. Keyed by the image id when no Worker serves it. Dropped when no live image uses them.
   */
  readonly #queryReadUnions = new Map<string, QueryReadUnions>();
  /** Interpreted server records and units held for live images. */
  readonly #interpreted = new InterpretedUnitStore();
  /** Holder ordinal of each early preparation's interpreted record. */
  #earlyHolds = 0;
  /**
   * Release activations from their admission's entry until their activation settles, and
   * environment applies from their call until their answer: a preview refuses meanwhile.
   */
  #activationsPending = 0;
  /** Each release activation from its `#activateExact` call until that settles. */
  readonly #activationsRunning = new Set<Promise<unknown>>();
  /** Settles when serving stops or the host closes: a wait on an activation stops waiting. */
  readonly #stopped: Promise<"stopped">;
  #stop!: () => void;
  /** Admissions whose pending count their `activateAdmitted` takes over. */
  readonly #pendingAdmissions = new WeakSet<ServerHostAdmittedImageV1>();
  /** The provisional image applying or applied; cleared where its key stops being applied. */
  #preview: ProvisionalImage | undefined;
  /** Every provisional image whose tables exist: the applied one and ended ones still pinned. */
  readonly #provisionalImages = new Map<string, ProvisionalImage>();
  /** The last apply's epoch and its `k`. */
  #previewOrdinal: { readonly epoch: string; readonly k: number } | undefined;
  /** Serializes `applyPreview` and `abortPreview`. */
  #previewTail: Promise<unknown> = Promise.resolve();
  /**
   * Settles when the apply or abort in progress has answered: from an apply's hold, and from an
   * abort's start, the executor refuses calls under the saved image, so requests wait for it.
   */
  #previewTransition: Promise<void> | undefined;
  /** `operationServingAuthority().onRetire` listeners, which a provisional key's drop also calls. */
  readonly #operationRetireListeners: ((
    version: string,
    releaseImageId: ReleaseImageId,
  ) => void | Promise<void>)[] = [];
  readonly #previewEndedListeners: ((epoch: string, reason: ProvisionalEndReason) => void)[] = [];
  /** Interpreted-lane interlock: interp lane serves only
   *  when true (default). `main.ts` defaults it ON post-verdict (2026-07-06); `RPC_SHELL_ENABLED=0` is the kill-switch. */
  readonly #rpcShellEnabled: boolean;
  /** One entity-name map per served version — converted once from
   *  `artifact.entities`, never from host config. Dropped on retire. */
  readonly #entityMaps = new Map<string, ReadonlyMap<string, EntityStatement>>();

  /** The APPLIED pin policy — an in-memory pointer the
   *  `platform/pin-policy` mount swaps atomically after the transactional
   *  apply commits. `null` ⇒ every request resolves to the default pin
   *  (today's path, the degenerate case). The stored policy is the deep-frozen
   *  `parsePinPolicy` product, so `resolvePinTarget`'s ref cache applies. */
  #appliedPolicy: { readonly policy: PinPolicy; readonly ref: string } | null = null;
  /** The named resolver seam — policy admission resolves members
   *  through it. The INSTALLED instance is still backed solely by
   *  {@link #materializeVersion} inside ServingState's queue (one admitted
   *  read); this pre-flight read is advisory, never what serves. */
  readonly #resolver: VersionResolver;

  /** `canPin` over the injected sources — V1 defaults (noFloor +
   *  keepForever + no activation reader) make it structurally true; tests
   *  inject `cfg.pinSources` to exercise its refusals. */
  #canPin = (v: string): Promise<PinRefusal | null> =>
    canPin(v, this.#cfg.pinSources?.activationLsnOf ?? (() => Promise.resolve(null)), {
      floor: this.#cfg.pinSources?.floor ?? noFloor,
      retention: this.#cfg.pinSources?.retention ?? keepForever,
    });

  /** The activated version reported by the pre-bearer `/health` liveness route —
   *  `null` until the first successful `activate`. Serving-truthfully honest: set
   *  ONLY on `activate`'s success path (after the residue loads and the serving
   *  pointer flips), never eagerly. */
  #activeVersion: string | null = null;
  /** The fault that stopped the serving state; set once and never cleared. */
  #servingStopFault: unknown;
  /** Exact verified image selected by the last successful ordinary activation. */
  #activeReleaseImageId: PinnedVersion["releaseImageId"] | null = null;
  /**
   * One process-owned anonymous session source, present only with the named
   * profile. Successful activation advances it; request material never reaches
   * this producer.
   */
  #anonymousSessionProducer: AnonymousSessionIncarnationProducer | undefined;

  #http: HttpServing | undefined;
  /** Per-request marker consumed only by the shared JSON serialization boundary. */
  readonly #anonymousResponses = new WeakSet<HostResponse>();
  /** Streaming failure carrier used by #fail after query headers commit. */
  readonly #queryStreams = new WeakMap<HostResponse, QueryWireController>();
  /** Strong live-set so `close()` can fence refresh streams before serving retirement. */
  readonly #liveQueryStreams = new Set<QueryWireController>();
  /** HTTP entry requests in flight, with the cancel of their streamed body; shutdown drains them. */
  readonly #httpEntryRequests = new Map<Promise<void>, { cancel: () => void }>();
  #pool: Pool | undefined;
  #recordSink: Pool | undefined;
  constructor(cfg: HostConfig) {
    this.#stopped = new Promise((resolve) => (this.#stop = () => resolve("stopped")));
    if (cfg.anonymousPerimeter !== undefined) {
      const checked = validateAnonymousPerimeterConfig(cfg.anonymousPerimeter, {
        tenantId: cfg.tenantId,
      });
      if ("refusal" in checked) {
        throw Object.assign(new Error(checked.refusal.message), checked.refusal);
      }
      if (cfg.anonymousPerimeterRecordSink === undefined) {
        throw Object.assign(new Error("anonymous perimeter record sink is required"), {
          code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN" as const,
          fault: "system" as const,
          repair: {
            id: "report-system-fault" as const,
            params: {
              phase: "route-separation" as const,
              reason: "record-sink-missing" as const,
            },
          },
        });
      }
      cfg = { ...cfg, anonymousPerimeter: checked.ok };
    }
    this.#cfg = cfg;
    this.#anonymousSessionProducer =
      cfg.anonymousPerimeter === undefined
        ? undefined
        : createAnonymousSessionIncarnationProducer(
            `anonymous-session:${globalThis.crypto.randomUUID()}`,
          );
    this.#verifyUserAssertion = cfg.userAssertion;
    // Boot-refuse cross-check: the pin-policy mount authenticates
    // against the operator perimeter, so enabling it with an empty
    // authToken would compose an unauthenticatable surface. configFromEnv makes
    // this unreachable (SERVER_HOST_AUTH_TOKEN is reqEnv'd); direct embedders
    // get the same refusal here.
    if (cfg.pinPolicyEnabled === true && cfg.authToken === "") {
      throw new Error(
        "ServerHost: pinPolicyEnabled requires a non-empty authToken (platform perimeter key)",
      );
    }
    // Blob storage: enable requires quota knobs (no baked defaults) +
    // grant signing + injected clock/jti + the database port of the
    // one-txn upload path.
    if (cfg.storageEnabled === true && cfg.storageUnprovisioned === true) {
      throw new Error("ServerHost: storageEnabled and storageUnprovisioned are exclusive");
    }
    if (cfg.storageEnabled === true) {
      if (cfg.storageQuota === undefined) {
        throw new Error(
          "ServerHost: storageEnabled requires storageQuota (quota keys at enable act)",
        );
      }
      if (cfg.nowSource === undefined) {
        throw new Error(
          "ServerHost: storageEnabled requires nowSource (injected clock — no ambient Date.now)",
        );
      }
      if (cfg.storageNewJti === undefined) {
        throw new Error(
          "ServerHost: storageEnabled requires storageNewJti (injected entropy — no ambient randomUUID)",
        );
      }
      if (cfg.storageDatabase === undefined) {
        throw new Error("ServerHost: storageEnabled requires storageDatabase (the upload port)");
      }
    }
    this.#store = new FsArtifactStore(cfg.artifactRoot, {
      durable: cfg.processScopedArtifactRoot !== true,
    });
    this.#serving = new ServingState(this.#store, cfg.tenantId, {
      ...(cfg.livePinWidth !== undefined ? { width: cfg.livePinWidth } : {}),
      ...(cfg.artifactPins === undefined ? {} : { artifactPins: cfg.artifactPins }),
      retired: (image) => this.#modules.retired(image),
    });
    this.#uiBootstrap = new UiBootstrapHost({
      tenantId: cfg.tenantId,
      serving: {
        releaseImageIdFor: (versionId) => this.#serving.releaseImageIdFor(versionId),
        pinImage: (releaseImageId) => this.#serving.pinImage(releaseImageId),
        currentReleaseImageId: () => this.#serving.currentReleaseImageId(),
      },
      currentSession: () => this.#anonymousSessionProducer?.current(),
      scopeSource: (pinned) =>
        (pinned.artifact.serverOperations ?? []).length === 0
          ? { kind: "none" }
          : { kind: "operations", pins: this.#anonymousArtifactPins(pinned.artifact) },
      retainPending: (releaseImageId, handle) => {
        const assembly = this.#bindingAssemblyFor(releaseImageId, handle);
        if (assembly === undefined) {
          throw new Error(
            `no query snapshot producer for ${releaseImageId}; the binding cannot be retained`,
          );
        }
        return assembly.recovery.retainPending(handle);
      },
      // Production renders in the image's module-executor Worker; tests may inject a port.
      renderPort: cfg.uiRenderPort ?? this.uiRenderWorkerPort(),
    });
    this.#uiFrameDelivery = new UiFrameDeliveryHost({
      tenantId: cfg.tenantId,
      bootstrap: this.#uiBootstrap,
      serving: {
        pinImage: (releaseImageId) => this.#serving.pinImage(releaseImageId),
        releaseImageIdFor: (versionId) => this.#serving.releaseImageIdFor(versionId),
      },
      scopeSource: (pinned) =>
        (pinned.artifact.serverOperations ?? []).length === 0
          ? { kind: "none" }
          : { kind: "operations", pins: this.#anonymousArtifactPins(pinned.artifact) },
      retainPending: (releaseImageId, handle) => {
        const assembly = this.#bindingAssemblyFor(releaseImageId, handle);
        if (assembly === undefined) throw new Error("query snapshot binding unavailable");
        return assembly.recovery.retainPending(handle);
      },
      renderPort:
        cfg.uiRenderPort !== undefined && "refreshFrame" in cfg.uiRenderPort
          ? (cfg.uiRenderPort as UiFrameRenderPortV1)
          : this.uiRenderWorkerPort(),
      acceptHead: async (pinned) => {
        if ((pinned.selected?.uiPlan?.plan.queryUseSiteIds.length ?? 0) === 0) return null;
        const producer = querySnapshotProducerForHost(this, pinned.releaseImageId);
        const attempt = querySnapshotAttemptForHost(this, pinned.releaseImageId);
        if (producer === undefined || attempt === undefined)
          throw new Error("Frame journal snapshot unavailable");
        await producer.initialize();
        const captured = await attempt.transactQuerySnapshotAttempt(async (ops) => {
          await ops.readHead();
          return null;
        });
        if (captured.head === undefined) throw new Error("Frame journal head unavailable");
        return captured.head;
      },
    });
    this.#resolver = storeResolver(this.#store, cfg.tenantId, cfg.artifactPins);
    this.#modules = new ModuleExecutor({
      artifactRoot: cfg.artifactRoot,
      tenantId: cfg.tenantId,
      deadlineMs: cfg.budgets.residueDeadlineMs,
      ...(cfg.databaseEngine === undefined ? {} : { databaseEngine: cfg.databaseEngine }),
      disposeWaitMs: cfg.shutdownDrainMs ?? SHUTDOWN_DRAIN_MS,
      bundlerProvider: cfg.bundlerProvider,
      ...(cfg.prebuiltRuntimeRoot === undefined
        ? {}
        : { prebuiltRuntimeRoot: cfg.prebuiltRuntimeRoot }),
      contextMode: cfg.contextMode,
      spareWorker: cfg.spareWorker !== false,
      // `userAssertion` is present exactly with auth enabled.
      authEnabled: cfg.userAssertion !== undefined,
      // A live program activation holds its exact source image, so application
      // retirement cannot dispose its Worker while clients still call it.
      // Retiring the activation releases it.
      holdProgramSource: (sourceReleaseImageId) => {
        try {
          return this.#serving.pinImage(sourceReleaseImageId as ReleaseImageId);
        } catch (error) {
          // Only "not live" refuses the activation coded; a machine fault propagates.
          if (error instanceof PinImageNotLiveError) return undefined;
          throw error;
        }
      },
    });
    this.#rpcShellEnabled = cfg.rpcShellEnabled ?? true;
    // A retired version's ModuleExecutor generation is disposed the instant it
    // drains; its compiled predicate closures AND its interp handler closures
    // retire with it.
    // ServingState calls this only after its request pin count reaches zero.
    // The executor still performs its own bounded pending-call drain before
    // terminating, covering calls admitted immediately before that boundary.
    this.#serving.onRetire((_v, releaseImageId) => this.#dropImageTables(releaseImageId));
    this.#serving.onCurrent((image, prior) => this.#madeCurrent(image, prior));
    // A stopped serving state serves no version, so `/health` names none from that instant.
    this.#serving.onStop((fault) => {
      this.#servingStopFault = fault;
      this.#stop();
      this.#activeVersion = null;
    });
  }

  /**
   * Drop every per-image table of `key` (a release image or a provisional key): its data binding,
   * write stage, runner and snapshot producers, its executor alias, its interpreted record hold,
   * its entity map, and the read unions no live image uses.
   */
  async #dropImageTables(key: ReleaseImageId): Promise<void> {
    // Before the executor drops the key's alias, which the carry compares.
    this.#carryQueryBindings(key, this.#queryBindingSuccessor());
    APPLICATION_DATABASE_BINDINGS.get(this)?.retire(key);
    APPLICATION_WRITE_STAGES.get(this)?.delete(key);
    APPLICATION_TRANSACTION_RUNNERS.get(this)?.delete(key);
    disposeQuerySnapshotProducers(this, key);
    this.#entityMaps.delete(key);
    try {
      await this.#modules.disposeVersion(key);
    } finally {
      // After the disposal settles, so a generation the key's alias kept still maps its read
      // unions; a failed disposal leaves no record hold or read union behind.
      this.#interpreted.release(key);
      this.#dropUnusedQueryReadUnions();
    }
  }

  /** The image requests pin now: the applied preview's key, else the serving image. */
  #queryBindingSuccessor(): ReleaseImageId | undefined {
    if (this.#preview?.applied === true) return this.#preview.key;
    return this.#serving.currentReleaseImageId() ?? undefined;
  }

  /** What a switch compares of `key`; undefined when it has no tables. */
  #queryBindingFacts(key: ReleaseImageId): QueryBindingImageFacts | undefined {
    const assembly = querySnapshotAssemblyForHost(this, key);
    const source = assembly === undefined ? undefined : QUERY_BINDING_IMAGES.get(assembly);
    if (source === undefined) return undefined;
    source.queries ??= servedQueriesOf(source.selected);
    const pins = this.#anonymousArtifactPins(source.artifact);
    return Object.freeze({
      session: this.#anonymousSessionProducer?.current(),
      instance: this.#modules.executionIdentityFor(key),
      programId: pins?.programId ?? "",
      activationId: pins?.activationId ?? "",
      serverRecord: source.artifact.serverRecordId,
      queries: source.queries,
      projection: source.projection,
      journalTable: source.journalTable,
      presented: source.presented(),
    });
  }

  /**
   * An image switch for the live bindings of `from`: each one the successor `to` answers the same
   * is carried there whole, and its streams get `disconnect`, on which the page attaches the same
   * handle to `to`; every other one is fenced (`queryBindingCarryDecision`), every one when `to`
   * has no tables. `advance`, for a release: the session requests presented to `from` and the
   * incarnation requests present to `to`; a carried binding, which the decision requires to be
   * under `advance.from`, is rewritten in this turn to `advance.to` with its query scope under it.
   * Without one, requests present the current session to both. `preview`: a preview's apply, or
   * its replacement by the next candidate's; every other switch carries only an answer read under
   * `to`'s interpreted server record.
   */
  #carryQueryBindings(
    from: ReleaseImageId,
    to: ReleaseImageId | undefined,
    advance?: {
      readonly from: AnonymousSessionIncarnation;
      readonly to: AnonymousSessionIncarnation;
    },
    preview = false,
  ): void {
    // With no image to move to the host is stopping: its bindings drop with no frame, so each
    // stream ends with its response and the page reads again from the next host.
    if (to === undefined || to === from) return;
    const source = querySnapshotAssemblyForHost(this, from);
    if (source === undefined) return;
    const target = querySnapshotAssemblyForHost(this, to);
    let decide:
      | ((record: QueryRefreshBindingRecord) => QueryBindingFenceReason | undefined)
      | undefined;
    const moved = new Map<string, QueryRefreshBindingSessionMove>();
    source.recovery.handOver(
      (record) => {
        if (decide === undefined) {
          let before = target === undefined ? undefined : this.#queryBindingFacts(from);
          let after = before === undefined ? undefined : this.#queryBindingFacts(to);
          if (advance !== undefined && before !== undefined && after !== undefined) {
            before = { ...before, session: advance.from };
            after = { ...after, session: advance.to };
          }
          decide =
            before === undefined || after === undefined
              ? (fenced) => (fenced.fenced === true ? "shape" : "no-successor")
              : queryBindingCarryDecision(before, after, preview);
        }
        const fence = decide(record);
        if (fence !== undefined || advance === undefined) return fence;
        const scope = queryScopeForSession(record.identity.query.scope, advance.to);
        if (scope === undefined) return "session";
        moved.set(record.handle, Object.freeze({ session: advance.to, scope }));
        return undefined;
      },
      (record, carried) => target!.adopt(record, to, carried, moved.get(record.handle)),
    );
  }

  /**
   * In the turn ServingState makes `image` current, every activation's flip: the anonymous
   * session advances, and the live bindings of the image requests pinned until now move to the
   * image they pin from here under the new incarnation, or are fenced. No request can pin `image`
   * or present the new incarnation before this turn, so none finds a binding half moved, and a
   * request that presents the old incarnation attaches none of them after it. A binding minted
   * under an earlier incarnation, or on `image` itself before it was current, is not moved.
   */
  #madeCurrent(image: ReleaseImageId, prior: ReleaseImageId | null): void {
    const producer = this.#anonymousSessionProducer;
    const from = producer?.current();
    const to = producer?.advanceActivation();
    if (prior === null || prior === image) return;
    this.#carryQueryBindings(
      prior,
      this.#queryBindingSuccessor(),
      from === undefined || to === undefined ? undefined : { from, to },
    );
  }

  /** Drop the read unions no live image maps to: a dropped image's, a replaced generation's. */
  #dropUnusedQueryReadUnions(): void {
    const live = new Set(
      [...(QUERY_SNAPSHOT_ASSEMBLIES.get(this)?.keys() ?? [])].map((image) =>
        this.#queryReadUnionKey(image),
      ),
    );
    for (const unions of this.#queryReadUnions.keys()) {
      if (!live.has(unions)) this.#queryReadUnions.delete(unions);
    }
  }

  /**
   * Every open live query of this host reads again, for a change no commit records. The
   * environment apply calls it once, after the new values serve: in place after the Worker's
   * update committed, on the generation path after the successor serves the image key. Every
   * binding of every image is marked dirty (`QueryRefreshRecovery.markAllDirty`): an attached one
   * gets `refresh`, one awaiting attachment answers `refresh` when it attaches, and one minted from
   * a read that began before this call is minted dirty, so the call waits for no read in flight.
   * It also drops the read unions of a generation that no longer serves an image; its successor
   * under the same image key starts its own.
   */
  refreshLiveQueries(): void {
    for (const assembly of QUERY_SNAPSHOT_ASSEMBLIES.get(this)?.values() ?? [])
      assembly.recovery.markAllDirty();
    this.#dropUnusedQueryReadUnions();
  }

  /** The Worker generation serving `releaseImageId` once it is published; else the image itself. */
  #queryReadUnionKey(releaseImageId: ReleaseImageId): string {
    const execution = this.#modules.dispositionFor(releaseImageId);
    return execution === undefined || execution.kind === "none"
      ? releaseImageId
      : execution.instanceId;
  }

  #queryReadUnionsFor(releaseImageId: ReleaseImageId): QueryReadUnions {
    const key = this.#queryReadUnionKey(releaseImageId);
    let unions = this.#queryReadUnions.get(key);
    if (unions === undefined) {
      unions = new Map();
      this.#queryReadUnions.set(key, unions);
    }
    return unions;
  }

  /**
   * Runs `cb` when the serving state stops: a version's disposal failed, every later request and
   * activation throws that fault, and this host can serve nothing more.
   */
  onServingStopped(cb: (fault: unknown) => void): void {
    this.#serving.onStop(cb);
  }

  /**
   * Retire every program activation of the non-current image whose activation
   * is oldest, releasing that image's holds; false when there is none.
   */
  async #shedOldestProgramActivationImage(): Promise<boolean> {
    const current = this.#serving.currentReleaseImageId();
    const activations = this.#modules.programActivations();
    const image = activations.find(
      (activation) => activation.sourceReleaseImageId !== current,
    )?.sourceReleaseImageId;
    if (image === undefined) return false;
    await Promise.all(
      activations
        .filter((activation) => activation.sourceReleaseImageId === image)
        .map((activation) =>
          this.#modules
            .retireProgram(activation.activationId, { reason: "pin-width-shed" })
            .catch(() => undefined),
        ),
    );
    return true;
  }

  /**
   * Attach the project database to a host constructed without one (`storageUnprovisioned`, no
   * `applicationDatabasePort`), once. Validates everything before changing anything, then swaps
   * the configuration in one synchronous step: a request reads `#cfg` per branch, so one that
   * straddles the attach is served under either wiring. Storage's sweeper is not started.
   *
   * FILE (COMMENT): the anonymous perimeter's asset scan runs when an image is admitted
   * (`#admitForServing`; an early admission made before the attach is scanned when adopted), so
   * the image serving at this attach serves its assets under the perimeter unscanned until the
   * next activation admits an image.
   */
  attachDatabase(
    attachment: Readonly<{ applicationDatabasePort: DatabasePort }> &
      Pick<
        HostConfig,
        | "imageShapeGuard"
        | "storageDatabase"
        | "storageReadClient"
        | "storageEnabled"
        | "storageQuota"
        | "storageSigning"
        | "storageNewJti"
        | "nowSource"
        | "operationInvocation"
        | "anonymousPerimeter"
        | "anonymousPerimeterRecordSink"
        | "databaseEngine"
      >,
  ): void {
    const cfg = this.#cfg;
    if (cfg.applicationDatabasePort !== undefined || cfg.storageUnprovisioned !== true)
      throw new Error("ServerHost: this host already has a database");
    if (
      attachment.storageEnabled !== true ||
      attachment.storageDatabase === undefined ||
      attachment.storageQuota === undefined ||
      attachment.storageSigning === undefined ||
      attachment.storageNewJti === undefined ||
      attachment.nowSource === undefined
    )
      throw new Error("ServerHost: an attached database brings enabled, complete storage");
    if (cfg.databaseEngine === "sqlite" && attachment.databaseEngine !== "sqlite")
      throw new Error("ServerHost: a host constructed for SQLite attaches SQLite");
    let anonymousPerimeter: AnonymousPerimeterProfile | undefined;
    if (attachment.anonymousPerimeter !== undefined) {
      const checked = validateAnonymousPerimeterConfig(attachment.anonymousPerimeter, {
        tenantId: cfg.tenantId,
      });
      if ("refusal" in checked)
        throw Object.assign(new Error(checked.refusal.message), checked.refusal);
      if (attachment.anonymousPerimeterRecordSink === undefined)
        throw new Error("ServerHost: anonymousPerimeter requires anonymousPerimeterRecordSink");
      anonymousPerimeter = checked.ok;
    }
    // Later generations boot on this engine's collection dialect; none boots before the attach
    // with collections, and the spare Worker loads nothing engine-specific.
    if (attachment.databaseEngine === "sqlite" && cfg.databaseEngine !== "sqlite")
      this.#modules.attachDatabaseEngine("sqlite");
    const { storageUnprovisioned: _unprovisioned, ...rest } = cfg;
    this.#cfg = {
      ...rest,
      ...attachment,
      ...(anonymousPerimeter === undefined ? {} : { anonymousPerimeter }),
    };
    if (anonymousPerimeter !== undefined && this.#anonymousSessionProducer === undefined)
      this.#anonymousSessionProducer = createAnonymousSessionIncarnationProducer(
        `anonymous-session:${globalThis.crypto.randomUUID()}`,
      );
  }

  /** Start listening. This pool serves only explicit private storage adapters. */
  async listen(): Promise<void> {
    this.#pool = new Pool({ ...this.#cfg.pg, max: 8 });
    this.#recordSink = this.#pool;
    this.#http = await (this.#cfg.httpEndpoints ?? nodeHttpEndpoints).serve(
      {
        ...(this.#cfg.bindAddress === undefined ? {} : { host: this.#cfg.bindAddress }),
        port: this.#cfg.port,
      },
      (request) => this.handle(request),
    );
  }

  /**
   * The host application as a fetch-style handler. `listen` serves it on
   * the configured HTTP endpoints; an in-runtime caller may invoke it directly.
   */
  handle(request: Request): Promise<Response> {
    return serveHostExchange(
      request,
      (req, res) => this.#handle(req, res),
      (res, error) => this.#fail(res, error),
    );
  }

  /** The bound port (resolves an ephemeral `port: 0`). */
  port(): number {
    if (this.#http === undefined) throw new Error("ServerHost.port(): not listening");
    return this.#http.port;
  }

  /**
   * Admit `v`, load its native modules, THEN flip the serving pointer so a
   * request can never pin a version that has not materialized. A failed
   * `store.get` (unknown version) throws KST_VERSION_NOT_FOUND without flipping.
   * Preview admission runs before any side effect — a coded refusal
   * leaves serving pointer / `#activeVersion` untouched in both flag
   * states (so a later `PREVIEW_ENABLED` flip cannot serve unvetted content).
   */
  async activate(
    v: string,
    preparedImage?: Awaited<ReturnType<FsArtifactStore["getImage"]>>,
    serverSuccessor?: Uint8Array,
  ): Promise<ServerHostActivationReceiptV1> {
    if (preparedImage === undefined) {
      if (serverSuccessor !== undefined)
        throw new Error("a server successor requires its prepared image");
      this.#activationsPending += 1;
      try {
        return await this.#running(this.#activateExact(v, undefined, this.#cfg.artifactPins));
      } finally {
        this.#activationsPending -= 1;
      }
    }
    return this.activateAdmitted(await this.admit(v, preparedImage, serverSuccessor));
  }

  /** {@link activate}'s admission of a prepared image, without activating it. */
  async admit(
    v: string,
    preparedImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>,
    serverSuccessor?: Uint8Array,
  ): Promise<ServerHostAdmittedImageV1> {
    return this.#admitting(async () => {
      if (serverSuccessor !== undefined)
        this.#admitServerSuccessor(serverSuccessor, preparedImage, undefined);
      const admission = await this.#admitForServing(preparedImage, this.#cfg.artifactPins);
      return Object.freeze({
        v,
        preparedImage,
        artifactPins: this.#cfg.artifactPins,
        ...admission,
      });
    });
  }

  /**
   * Count a release activation pending from its admission's entry; a refused admission ends the
   * count, a successful one hands it to {@link activateAdmitted}.
   */
  async #admitting(
    admit: () => Promise<ServerHostAdmittedImageV1>,
  ): Promise<ServerHostAdmittedImageV1> {
    this.#activationsPending += 1;
    try {
      const admitted = await admit();
      this.#pendingAdmissions.add(admitted);
      return admitted;
    } catch (error) {
      this.#activationsPending -= 1;
      throw error;
    }
  }

  /**
   * Activate an image this host admitted; refusals that need no database state already ran.
   * With `publishAfter`, the server execution is prepared at once (a new Worker loads its modules
   * while the caller commits the image's shape) and published only once `publishAfter` resolves;
   * its rejection discards the prepared execution, publishes nothing and is this call's rejection.
   */
  async activateAdmitted(
    admitted: ServerHostAdmittedImageV1,
    publishAfter?: Promise<unknown>,
  ): Promise<ServerHostActivationReceiptV1> {
    if (!this.#pendingAdmissions.delete(admitted)) this.#activationsPending += 1;
    try {
      if (this.#servingStopFault !== undefined) throw this.#servingStopFault;
      return await this.#running(
        this.#activateExact(
          admitted.v,
          admitted.preparedImage,
          admitted.artifactPins,
          admitted.acceptedSelector,
          admitted,
          publishAfter,
        ),
      );
    } finally {
      this.#activationsPending -= 1;
    }
  }

  /**
   * Hold the server successor's record and units for `preparedImage`. Refuses
   * KST_EXECUTION_UNIT_UNDECODABLE `malformed` (`binding.*`, `record.id`) for a message naming another image, selector or
   * record than the authenticated activation, before anything is held; KST_SERVER_SUCCESSOR_BASIS_MISMATCH when the message
   * was computed against a record other than the one this host runs; KST_HISTORY_INTEGRITY_FAILED when received plus
   * retained units do not cover the record.
   */
  #admitServerSuccessor(
    bytes: Uint8Array,
    preparedImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>,
    acceptedSelector: ServerHostActivationReceiptV1["acceptedSelector"] | undefined,
  ): void {
    const current = this.#serving.currentReleaseImageId();
    const running =
      current === null
        ? null
        : (this.#interpreted.recordOfImage(current as ReleaseImageId) ?? null);
    admitServerSuccessor({
      store: this.#interpreted,
      bytes,
      runningRecordId: running,
      reason: "application",
      expected: {
        sourceReleaseImageId: preparedImage.releaseImageId,
        recordId: preparedImage.artifact.serverRecordId,
        ...(acceptedSelector === undefined ? {} : { acceptedSelector }),
      },
    });
  }

  /** Last successful activation, including initial boot; package-private. */
  currentActivationReceipt(): ServerHostActivationReceiptV1 | undefined {
    return this.#activationReceipt;
  }

  /**
   * Apply a project environment change to the running host
   * ({@link ModuleExecutor.applyEnvironment}): the host's own environment and the executor's name
   * list change first, an applied preview ends (`previewEnded` `environment`), and the serving
   * image's server code then runs with the new values, in place or on a new generation; every
   * other live generation is retired, and an applied pin policy is applied again so its images
   * boot on the new values. It runs in the activation order ({@link ServingState}): after
   * every activation called before it and before every one called after, and never beside another
   * apply; a preview apply refuses `activation-pending` meanwhile. It never rejects for a failure
   * of the apply: it answers `failed`. A stopped host, or a serving image whose load inputs are
   * not held, fails before anything changed. A later failure in the executor (a successor that
   * cannot boot) has ended the preview and nothing else: the host's environment and name list are
   * the previous ones again and the generations keep serving on the previous values, so whatever
   * boots next agrees with them, and the caller applies the change again. One exception: a
   * preview whose abort could not drain retired the serving image's generation, so when the
   * successor fails to boot the serving image refuses KST_SERVER_MODULE_UNAVAILABLE until the next apply or its next
   * activation boots it again. A failure after the executor applied (the live query refresh)
   * leaves the new values serving; the same change applied again changes nothing.
   */
  async applyEnvironment(input: EnvironmentApplyInput): Promise<EnvironmentApplyResult> {
    this.#activationsPending += 1;
    try {
      const answer = await this.#serving.serialized(async (): Promise<EnvironmentApplyResult> => {
        if (this.#servingStopFault !== undefined) throw this.#servingStopFault;
        const current = this.#serving.currentReleaseImageId();
        const applied = await this.#modules.applyEnvironment({
          changes: input.changes,
          names: input.names,
          active: current === null ? undefined : this.#environmentApplyImage(current),
        });
        if (applied.outcome === "failed") return applied;
        // The receipt names the generation serving its image, and read unions are per generation.
        let receipt = this.#activationReceipt;
        if (applied.outcome === "generation" && receipt?.releaseImageId === current)
          receipt = this.#activationReceipt = Object.freeze({
            ...receipt,
            execution: applied.disposition,
          });
        // The server side changed under the serving image: its receipt takes a new value, which
        // pages take as a switch, and the next activation of an equal identity keeps it.
        this.#serverSide = undefined;
        let serverSide: string | undefined;
        if (applied.outcome !== "no-server-code" && receipt?.releaseImageId === current) {
          serverSide = this.#nextServerSide(receipt.releaseImageId);
          this.#activationReceipt = Object.freeze({ ...receipt, serverSide });
        }
        // The new values serve: every open live query reads again, and a replaced generation's
        // read unions go.
        this.refreshLiveQueries();
        return Object.freeze({
          outcome: applied.outcome,
          ...(serverSide === undefined ? {} : { serverSide }),
        });
      });
      // The apply retired every generation but the serving image's, a pin policy's images among
      // them: the policy is applied again, which boots each on the new values. One that cannot
      // boot keeps refusing KST_SERVER_MODULE_UNAVAILABLE until the policy is next applied; the apply's answer stands.
      const policy = this.#appliedPolicy?.policy;
      if (answer.outcome !== "failed" && policy !== undefined) {
        await this.applyPinPolicy([
          ...policy.pins.map((pin) => pin.v),
          ...(policy.holds ?? []),
        ]).catch(() => undefined);
      }
      return answer;
    } catch (error) {
      return environmentApplyFailure(error);
    } finally {
      this.#activationsPending -= 1;
    }
  }

  /** The serving image's load inputs, as its activation gave them to the executor. */
  #environmentApplyImage(current: ReleaseImageId): NonNullable<ExecutorEnvironmentApply["active"]> {
    const pin = this.#serving.pin();
    pin.release();
    const artifact =
      pin.selected === undefined
        ? undefined
        : selectedArtifactExecutionSlotOf(pin.selected)?.artifact;
    if (artifact === undefined)
      throw Object.assign(new Error("the serving image has no admitted execution slot"), {
        code: "KST_UNCODED_INTERNAL_ERROR" as const,
        fault: "system" as const,
      });
    const recordId = this.#interpreted.recordOfImage(current) ?? undefined;
    const interpreted =
      recordId === undefined ? undefined : this.#interpreted.installable(recordId);
    if (recordId !== undefined && interpreted === undefined)
      throw new InterpretedClosureMissingError(recordId, null);
    return {
      imageKey: current,
      serverModules: artifact.serverModules,
      routes: artifact.routes,
      serverPackages: artifact.serverPackages ?? [],
      logicalVersion: artifact.v,
      interpreted,
      selectedArtifact: pin.selected,
    };
  }

  /**
   * Prepare a candidate image before its activation is proved: the admission
   * {@link admitVerifiedRuntimeSuccessor} runs, with `artifactPins`, and the executor's early
   * preparation against the current image ({@link ModuleExecutor.prepareEarly}). An image that
   * names an interpreted record needs `interpreted`, its record and the units its line's server
   * successor message carries, the others held by this host; they are held for this preparation
   * until it is discarded, without moving the record a successor names as its basis or any image's
   * record. Reads no database state, publishes and binds nothing, and runs no code the image
   * supplies.
   */
  async prepareEarly(
    preparedImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>,
    artifactPins: ArtifactPins | undefined,
    interpreted?: Pick<IssuedServerRecord, "id" | "record"> & {
      readonly units: ReadonlyMap<NfUnitId, unknown>;
    },
  ): Promise<EarlyHostPreparationV1> {
    if (this.#servingStopFault !== undefined) throw this.#servingStopFault;
    const anonymousPerimeter = this.#cfg.anonymousPerimeter;
    const admission = await this.#admitForServing(preparedImage, artifactPins);
    const artifact = admission.slot.artifact;
    const recordId = artifact.serverRecordId;
    const holder = `early:${String(++this.#earlyHolds)}`;
    let execution: EarlyServerExecution | undefined;
    try {
      if (recordId !== undefined) {
        if (interpreted?.id !== recordId) throw new InterpretedClosureMissingError(recordId, null);
        this.#interpreted.hold(holder, interpreted.id, interpreted.record, interpreted.units);
      }
      execution = await this.#modules.prepareEarly(
        preparedImage.releaseImageId,
        artifact.serverModules,
        artifact.routes,
        artifact.serverPackages ?? [],
        artifact.v,
        admission.selected,
        this.#serving.currentReleaseImageId() ?? undefined,
        recordId === undefined ? undefined : this.#interpreted.installable(recordId),
      );
    } catch (error) {
      this.#interpreted.release(holder);
      throw error;
    }
    return Object.freeze({
      preparedImage,
      artifactPins,
      admission,
      anonymousPerimeter,
      execution,
      discard: async (reason: string) => {
        try {
          await execution?.discard(reason);
        } finally {
          this.#interpreted.release(holder);
        }
      },
    });
  }

  /**
   * Prepare only the admission of a candidate whose image this host already runs (a successor
   * that changes no server image, as on a text edit): the admission
   * {@link admitVerifiedRuntimeSuccessor} would run again, with `artifactPins`. Its activation
   * keeps the running execution, so nothing else is prepared and nothing is held.
   */
  async prepareEarlyAdmission(
    preparedImage: Awaited<ReturnType<FsArtifactStore["getImage"]>>,
    artifactPins: ArtifactPins | undefined,
  ): Promise<EarlyHostPreparationV1> {
    if (this.#servingStopFault !== undefined) throw this.#servingStopFault;
    const anonymousPerimeter = this.#cfg.anonymousPerimeter;
    const admission = await this.#admitForServing(preparedImage, artifactPins);
    workCount("server-host.early.live-image");
    return Object.freeze({
      preparedImage,
      artifactPins,
      admission,
      anonymousPerimeter,
      execution: undefined,
      discard: async () => undefined,
    });
  }

  /**
   * Authenticated package-private admission used by the persistent project host. `early`, a
   * preparation of the same image object with the proof's pins, supplies the admission and the
   * early generation; any other is discarded and admission runs.
   */
  async admitVerifiedRuntimeSuccessor(
    successor: VerifiedRuntimeSuccessorV1,
    early?: EarlyHostPreparationV1,
  ): Promise<ServerHostAdmittedImageV1> {
    return this.#admitting(() => this.#admitVerifiedRuntimeSuccessor(successor, early));
  }

  async #admitVerifiedRuntimeSuccessor(
    successor: VerifiedRuntimeSuccessorV1,
    early: EarlyHostPreparationV1 | undefined,
  ): Promise<ServerHostAdmittedImageV1> {
    // A stopped host refuses with its own fault; the predecessor it no longer names would
    // otherwise refuse the successor uncoded.
    if (this.#servingStopFault !== undefined) throw this.#servingStopFault;
    const { proof, preparedImage } = successor;
    const verified = productionHostBootFromProof(proof);
    if (
      verified.activationInput.tenantId !== this.#cfg.tenantId ||
      verified.activationInput.moduleId !== preparedImage.artifact.v ||
      verified.publication.releaseImageId !== preparedImage.releaseImageId
    ) {
      throw new Error("authenticated runtime successor differs from the selected host image");
    }
    // The interpreted server code arrives beside the image; its basis must be the record this
    // host runs (KST_SERVER_SUCCESSOR_BASIS_MISMATCH).
    if (successor.serverSuccessor !== undefined) {
      this.#admitServerSuccessor(
        successor.serverSuccessor,
        preparedImage,
        verified.activationInput.acceptedSelector,
      );
    }
    // Early admission was of this exact image object, so only its pins can differ from the proof's.
    const adopted =
      early !== undefined &&
      early.preparedImage === preparedImage &&
      sameArtifactPins(early.artifactPins, verified.artifactPins);
    if (early !== undefined && !adopted) await early.discard("pins");
    // A database attached since the early admission brought a perimeter its scan did not run under.
    if (adopted && early.anonymousPerimeter !== this.#cfg.anonymousPerimeter) {
      try {
        this.#scanPerimeter(early.admission.slot);
      } catch (error) {
        await early.discard("perimeter");
        throw error;
      }
    }
    const admission = adopted
      ? early.admission
      : await this.#admitForServing(preparedImage, verified.artifactPins);
    return Object.freeze({
      v: preparedImage.artifact.v,
      preparedImage,
      artifactPins: verified.artifactPins,
      acceptedSelector: verified.activationInput.acceptedSelector,
      ...admission,
      ...(adopted && early.execution !== undefined ? { early: early.execution } : {}),
    });
  }

  /**
   * Apply `candidate`'s interpreted server record as a provisional update of the running
   * generation under its own key `preview:<epoch>:<k>` (`docs/specs/execution.md`, In-place
   * interpreted server update). The key holds the candidate's admission, entity map, route caches,
   * record and preview binding (`#installPreviewDatabase`): its queries read the candidate's shape
   * through views, and every other use of project data refuses KST_PREVIEW_BLOCKS_DATA_ACCESS before any statement.
   * ServingState never holds it and no request routes to it. Its first step decides the candidate
   * against the saved state as the executor's prepare would (`provisionalDecision`), changing
   * nothing: a refusal throws `ServerPreviewHeld` with the candidate's own reason, even while another preview
   * is applied, and a candidate the server already runs (the saved record and server execution
   * with nothing applied, or the applied preview of its own epoch) answers undefined with nothing
   * changed. While another epoch's preview is applied it refuses `preview-applied`; while its own
   * epoch's (N) is, it replaces it: aborts N, then applies the candidate under the next key, and on
   * a failure after the abort applies N again from its input under the key after that and refuses
   * with the candidate's reason, or answers `reverted` when that fails too. Requests wait from the abort until the replace answers. Throws `ServerPreviewHeld` with nothing
   * held, or a stopped host's fault. Ordered after every earlier `applyPreview` and
   * `abortPreview`. `artifactPins` are the candidate's operation pins as its issuer supplies them,
   * as an activation's are; absent only for a candidate with no operation rows, whose admission
   * reads none. `shape` holds the candidate's renames and row rules, which its preview views lower
   * as activation would.
   */
  applyPreview(
    binding: ServerHostPreviewBindingV1,
    candidate: Awaited<ReturnType<FsArtifactStore["getImage"]>>,
    interpreted: Pick<IssuedServerRecord, "id" | "record"> & {
      readonly units: ReadonlyMap<NfUnitId, unknown>;
    },
    artifactPins?: ArtifactPins,
    shape: ProjectServiceHostChildPreviewShape = NO_PREVIEW_SHAPE,
  ): Promise<ServerHostPreviewApplyAnswerV1> {
    return this.#inPreviewOrder(() =>
      this.#applyPreview(Object.freeze({ binding, candidate, interpreted, artifactPins, shape })),
    );
  }

  /**
   * Abort the preview of `epoch`: the saved record runs again, in place or, when the generation
   * cannot abort in place, on a new generation (`fallback`, this call's answer). The key stops being
   * applied when this answers; its tables drop once its last pin releases. An unknown, ended or
   * committed epoch answers `aborted` and does nothing.
   */
  abortPreview(epoch: string): Promise<ProvisionalAbortOutcome> {
    return this.#inPreviewOrder(async (): Promise<ProvisionalAbortOutcome> => {
      const image = this.#preview;
      if (image?.epoch !== epoch) return Object.freeze({ kind: "aborted" });
      // No new pin from here; the key's running calls drain in the executor's abort, and requests
      // wait for it, then run on the saved image.
      const endTransition = this.#beginPreviewTransition();
      image.applied = false;
      try {
        return await this.#modules.abortProvisional(image.key);
      } finally {
        const dropped = this.#endPreviewImage(image);
        endTransition();
        await dropped.catch(reportProvisionalDropFault);
      }
    });
  }

  /** The applied preview's epoch, until an abort, an executor-started end or a commit clears it. */
  appliedPreviewEpoch(): string | undefined {
    return this.#preview?.epoch;
  }

  /**
   * `listener` runs when the executor ends the applied preview on its own: another image's
   * activation aborted it first (`activation`) or its Worker died (`worker-lost`). Never for an end
   * an `applyPreview` or `abortPreview` answers.
   */
  onPreviewEnded(listener: (epoch: string, reason: ProvisionalEndReason) => void): void {
    this.#previewEndedListeners.push(listener);
  }

  /**
   * Start a {@link #previewTransition}; the returned function ends it. Inside one already started
   * (a replace's re-apply), the outer one ends it.
   */
  #beginPreviewTransition(): () => void {
    if (this.#previewTransition !== undefined) return () => undefined;
    let end!: () => void;
    const transition = new Promise<void>((resolve) => {
      end = resolve;
    });
    this.#previewTransition = transition;
    return () => {
      if (this.#previewTransition === transition) this.#previewTransition = undefined;
      end();
    };
  }

  #inPreviewOrder<T>(run: () => Promise<T>): Promise<T> {
    const turn = this.#previewTail.then(run);
    this.#previewTail = turn.catch(() => undefined);
    return turn;
  }

  /**
   * {@link applyPreview}: the candidate's apply, and when it replaced its epoch's applied preview
   * and then failed, that preview's apply again.
   */
  async #applyPreview(input: PreviewApplyInput): Promise<ServerHostPreviewApplyAnswerV1> {
    const replace: { replaced?: ProvisionalImage; end?: () => void } = {};
    try {
      return await this.#applyCandidate(input, (image) => {
        replace.replaced = image;
        replace.end = this.#beginPreviewTransition();
      });
    } catch (refusal) {
      const replaced = replace.replaced;
      // Held before the abort: the applied preview stays applied.
      if (replaced === undefined) throw refusal;
      // The aborted preview applies again under a fresh key; its module state starts again from
      // the saved values (a preview's cells are not durable).
      let again: ServerHostPreviewApplyAnswerV1;
      try {
        again = await this.#applyCandidate(replaced.input);
      } catch (error) {
        console.error("a replaced preview did not apply again", error);
      }
      if (again !== undefined && "key" in again) {
        workCount("server-host.preview.replace.reapplied");
        throw refusal;
      }
      workCount("server-host.preview.replace.reverted");
      // The replacement moved the preview's bindings to the saved image uncompared, and no preview
      // applies again: every binding there reads again before any request attaches one.
      querySnapshotAssemblyForHost(this, replaced.saved)?.recovery.markAllDirty();
      return Object.freeze({ reverted: true });
    } finally {
      replace.end?.();
    }
  }

  /**
   * One candidate's apply. `replacing` is called with the same epoch's applied preview just before
   * this apply aborts it, once the candidate's own decision admits it.
   */
  async #applyCandidate(
    input: PreviewApplyInput,
    replacing?: (image: ProvisionalImage) => void,
  ): Promise<ServerHostPreviewApplyAnswerV1> {
    const { binding, candidate, interpreted, artifactPins } = input;
    const held = (reason: PreviewHeldReason, message: string, detail?: string): never => {
      workCount(`server-host.preview.refused.${reason}`);
      throw new ServerPreviewHeld(reason, message, detail);
    };
    // Checked again after admission, which awaits: the saved image the basis names, its record
    // (null: it runs none, and the candidate boots as a provisional generation). An applied
    // preview is checked after the candidate's own decision.
    const savedState = (): { current: ReleaseImageId; running: NfRecordId | null } => {
      if (this.#servingStopFault !== undefined) throw this.#servingStopFault;
      if (this.#activationsPending > 0)
        held("activation-pending", "a release activation is pending");
      if (this.#appliedPolicy !== null) held("pin-policy", "a pin policy is applied");
      const current = this.#serving.currentReleaseImageId();
      const running = current === null ? null : (this.#interpreted.recordOfImage(current) ?? null);
      if (
        current === null ||
        binding.basis.releaseImageId !== current ||
        binding.basis.recordId !== running
      )
        return held(
          "basis-moved",
          `the candidate's basis is record ${binding.basis.recordId ?? "none"} of ${binding.basis.releaseImageId}; the saved image is ${current ?? "none"} with record ${running ?? "none"}`,
        );
      return { current, running };
    };
    const recordId = candidate.artifact.serverRecordId as NfRecordId | undefined;
    if (recordId === undefined)
      held("executor", "the candidate has no interpreted server record", "no-interpreted-record");
    if (interpreted.id !== recordId)
      throw new Error(
        `the candidate's interpreted record ${interpreted.id} is not the record ${recordId!} its image names`,
      );
    const admission = await this.#admitForServing(candidate, artifactPins);
    const { current, running } = savedState();
    const key = this.#nextPreviewKey(binding.epoch);
    const artifact = admission.slot.artifact;
    this.#interpreted.hold(key, interpreted.id, interpreted.record, interpreted.units);
    let image: ProvisionalImage | undefined;
    let refusal: unknown;
    let endTransition: (() => void) | undefined;
    try {
      const record = this.#interpreted.installable(recordId!)!;
      // The candidate's own decision against the saved state comes first, touching no executor
      // state: a held candidate reports its own reason and leaves an applied preview applied.
      const decision = this.#modules.provisionalDecision({
        provisionalKey: key,
        savedKey: current,
        savedRecordId: running,
        serverModules: artifact.serverModules,
        routes: artifact.routes,
        logicalVersion: artifact.v,
        interpreted: record,
        selectedArtifact: admission.selected,
      });
      if (typeof decision !== "string") throw previewRefusalOf(decision);
      // A provisional generation's data reads need the host's database: the parent attaches it
      // before the apply, and a browser store, which attaches none, launches anew at the save.
      if (
        (decision === "generation" || decision === "advance") &&
        this.#cfg.applicationDatabasePort === undefined
      )
        held("database-unprovisioned", "this host has no application database yet");
      const previous = this.#preview;
      // Another epoch's preview, or the saved server while one is applied (delivery aborts that
      // preview itself), is never replaced.
      if (
        previous !== undefined &&
        (previous.epoch !== binding.epoch || replacing === undefined || decision === "unchanged")
      )
        held("preview-applied", `the provisional image ${previous.key} is applied`);
      // The applied update's record with other renames or row rules reads other views: replaced.
      const sameShape =
        previous === undefined ||
        (shapeRenamesKey(previous.input.shape.renames) === shapeRenamesKey(input.shape.renames) &&
          shapeRowRulesKey(previous.input.shape.rowRules) ===
            shapeRowRulesKey(input.shape.rowRules));
      if (decision === "unchanged" || (decision === "current" && sameShape)) {
        // `current` without an applied preview: an update the executor runs that the host no
        // longer names (committed meanwhile); nothing is replaced.
        if (decision === "current" && previous === undefined)
          held("preview-applied", "another provisional update is applied");
        this.#interpreted.release(key);
        workCount(`server-host.preview.${decision}`);
        return undefined;
      }
      // Its own epoch's applied generation, when it takes the candidate in place, stays applied
      // until the candidate's apply answers; any other applied preview is aborted first.
      const abortPrevious = async (): Promise<void> => {
        if (previous === undefined) return;
        // From here requests wait until the replace answers, then pin what it leaves applied.
        replacing!(previous);
        previous.applied = false;
        try {
          // A fallback runs the saved image on a new generation, where the candidate applies.
          await this.#modules.abortProvisional(previous.key);
        } finally {
          // The key stops being applied, and its bindings close, in the abort's answer turn.
          void this.#endPreviewImage(previous, "replaced").catch(reportProvisionalDropFault);
        }
      };
      const advance = decision === "advance" && previous !== undefined;
      if (!advance) await abortPrevious();
      // The saved image's load inputs, from which an in-place abort that cannot drain rebuilds it.
      // A provisional generation has none: its end disposes it.
      const savedPin = this.#serving.pin();
      savedPin.release();
      const savedArtifact =
        savedPin.selected === undefined
          ? undefined
          : selectedArtifactExecutionSlotOf(savedPin.selected)?.artifact;
      let fallback: ProvisionalSavedImage | undefined;
      if (running !== null) {
        const savedRecord = this.#interpreted.installable(running);
        if (savedArtifact === undefined)
          throw Object.assign(new Error("the saved image has no admitted execution slot"), {
            code: "KST_UNCODED_INTERNAL_ERROR" as const,
            fault: "system" as const,
          });
        if (savedRecord === undefined) throw new InterpretedClosureMissingError(running, null);
        fallback = {
          serverModules: savedArtifact.serverModules,
          routes: savedArtifact.routes,
          serverPackages: savedArtifact.serverPackages ?? [],
          logicalVersion: savedArtifact.v,
          interpreted: savedRecord,
          selectedArtifact: savedPin.selected,
        };
      }
      const interpretedRoutes = interpretedServerRoutesOf(record);
      let settleEnded!: () => void;
      const whenEnded = new Promise<void>((resolve) => {
        settleEnded = resolve;
      });
      image = {
        key,
        epoch: binding.epoch,
        saved: current,
        pinned: Object.freeze({
          v: artifact.v,
          releaseImageId: key,
          artifact: versionArtifactReadViewForServing(artifact, interpretedRoutes),
          selected: admission.selected,
          ...(admission.selected === undefined
            ? {}
            : { selectedImageId: admission.selected.releaseImageId }),
        }),
        applied: false,
        ended: false,
        whenEnded,
        settleEnded,
        pins: 0,
        input,
      };
      this.#provisionalImages.set(key, image);
      await this.#installPreviewDatabase(
        image,
        artifact,
        savedArtifact?.entities ?? [],
        current,
        input.shape,
      );
      this.#prepVersionCaches({
        v: artifact.v,
        releaseImageId: key,
        artifact: Object.freeze({
          ...artifact,
          routes: Object.freeze([...artifact.routes, ...interpretedRoutes]),
        }),
        release(): void {},
      });
      const provisional = Object.freeze({
        provisionalKey: key,
        savedKey: current,
        savedRecordId: running,
        serverModules: artifact.serverModules,
        routes: artifact.routes,
        serverPackages: artifact.serverPackages ?? [],
        logicalVersion: artifact.v,
        interpreted: record,
        selectedArtifact: admission.selected,
        fallback,
        onEnded: (provisionalKey: string, reason: ProvisionalEndReason) =>
          this.#previewEndedByExecutor(provisionalKey, reason),
        onCommitted: (provisionalKey: string, imageKey: string) => {
          const committed = this.#provisionalImages.get(provisionalKey);
          if (committed !== undefined) committed.committedTo = imageKey as ReleaseImageId;
        },
      });
      let prepared = await this.#modules.prepareProvisional(provisional);
      // An advance its generation could not prepare is replaced as any other candidate.
      if (advance && "refused" in prepared) {
        await abortPrevious();
        prepared = await this.#modules.prepareProvisional(provisional);
      }
      // From the apply's hold the executor refuses calls under the saved image: requests wait for
      // the answer and then pin the key it leaves applied, or the saved image.
      if (!("refused" in prepared)) endTransition = this.#beginPreviewTransition();
      const applied = "refused" in prepared ? prepared : await prepared.apply();
      // An advance moved its generation off the previous key in the apply's turn, whatever ended
      // the generation since.
      if (advance && applied === "applied" && previous!.applied)
        void this.#endPreviewImage(previous!, "replaced").catch(reportProvisionalDropFault);
      if (applied !== "applied") {
        refusal = previewRefusalOf(applied);
      } else if (image.ended) {
        // The executor ended it before this answer (another image's activation, the Worker's loss).
        refusal = new ServerPreviewHeld(
          "not-in-place",
          `the provisional update ended before its apply answered (${image.endedBy ?? "ended"})`,
          image.endedBy,
        );
        workCount("server-host.preview.refused.not-in-place");
      } else {
        image.applied = true;
        this.#preview = image;
        // Requests that pin the saved image run on the key from here, so a page that reads under
        // the saved image's value may hold the preview's answer: the next activation's is new.
        this.#serverSide = undefined;
        this.#interpreted.bind(key, recordId!);
        // Requests pin the key from here: the saved image's bindings move to it or are fenced.
        this.#carryQueryBindings(current, key, undefined, true);
        endTransition?.();
        return Object.freeze({ key });
      }
    } catch (error) {
      refusal = error;
    }
    endTransition?.();
    // Nothing applied: everything built under the key drops before the refusal answers.
    if (image === undefined) this.#interpreted.release(key);
    else await this.#endPreviewImage(image).catch(reportProvisionalDropFault);
    throw refusal;
  }

  /**
   * The key's per-image data tables from the preview binding (`preview-database-binding.ts`): its
   * queries read the candidate's shape through views over the saved tables, and every other use of
   * project data or a storage write refuses KST_PREVIEW_BLOCKS_DATA_ACCESS before any statement. A transition
   * the save would refuse (KST_FIELD_TYPE_CHANGE_UNSUPPORTED, KST_RETAINED_FIELD_COLLISION, KST_SHAPE_ROW_RULE_INVALID, KST_DATABASE_EXECUTION_FAILED `default-not-prepared`) refuses
   * the apply. The views lower the candidate's renames and row rules as activation would.
   */
  async #installPreviewDatabase(
    image: ProvisionalImage,
    artifact: VersionArtifact,
    savedEntities: readonly EntityStatement[],
    saved: ReleaseImageId,
    shape: ProjectServiceHostChildPreviewShape,
  ): Promise<void> {
    const port = this.#cfg.applicationDatabasePort;
    if (port === undefined) return;
    const { key } = image;
    // The accepted record the saved image activated; none without an accepted history, and then a
    // database that holds an activation refuses KST_SHAPE_CHANGED_DURING_WRITE.
    const receipt = this.#activationReceipt;
    const bound = await createPreviewDatabaseBinding({
      port,
      tenantId: this.#cfg.tenantId,
      saved: {
        entities: savedEntities,
        acceptedRecordId:
          receipt?.releaseImageId === saved
            ? (receipt.acceptedSelector?.acceptedRecordId ?? "")
            : "",
      },
      candidate: {
        releaseImageId: key,
        entities: artifact.entities ?? [],
        serverTableEntities: artifact.serverTableEntities,
      },
      ...(shape.renames.length === 0 ? {} : { renames: shape.renames }),
      ...(shape.rowRules.length === 0 ? {} : { rowRules: shape.rowRules }),
      bindings: applicationDatabaseBindings(this),
      activating: () => this.#activationsRunning.size > 0,
      assembly: {
        // Every answer the key's runs produce is read under the candidate's record.
        registry: createQueryRefreshBindingRegistry(artifact.serverRecordId),
        pollIntervalMs:
          this.#cfg.queryRefreshPollIntervalMs ?? QUERY_REFRESH_RECOVERY_POLL_INTERVAL_MS,
        disconnectGraceMs:
          this.#cfg.queryRefreshDisconnectGraceMs ?? QUERY_REFRESH_DISCONNECT_GRACE_MS,
        retryDelayMs: this.#cfg.queryRefreshRetryDelayMs ?? QUERY_REFRESH_RETRY_DELAY_MS,
        // The Worker generation's, shared with the saved image: an author cache in module state the
        // update keeps serves runs whose reads only the saved image's runs recorded.
        readUnions: () => this.#queryReadUnionsFor(key),
      },
    });
    if (!bound.ok) throw bound.refusal;
    const { binding } = bound;
    image.database = binding;
    const table = <T>(
      tables: WeakMap<ServerHost, Map<ReleaseImageId, T>>,
    ): Map<ReleaseImageId, T> => {
      let entries = tables.get(this);
      if (entries === undefined) tables.set(this, (entries = new Map()));
      return entries;
    };
    QUERY_BINDING_IMAGES.set(binding.queryAssembly, {
      artifact,
      selected: image.pinned.selected,
      projection: binding.image.projection,
      journalTable: binding.journalTable,
      presented: binding.presented,
    });
    table(QUERY_SNAPSHOT_ASSEMBLIES).set(key, binding.queryAssembly);
    table(APPLICATION_WRITE_STAGES).set(key, binding.writeStage);
    table(APPLICATION_TRANSACTION_RUNNERS).set(key, binding.runner);
  }

  /** `preview:<epoch>:<k>`, `k` counting this host's applies within the epoch, never a live key. */
  #nextPreviewKey(epoch: string): ReleaseImageId {
    let k = this.#previewOrdinal?.epoch === epoch ? this.#previewOrdinal.k : 0;
    let key: string;
    do {
      k += 1;
      key = `preview:${epoch}:${String(k)}`;
    } while (this.#provisionalImages.has(key));
    this.#previewOrdinal = Object.freeze({ epoch, k });
    // A provisional key indexes the per-image tables beside release image ids; it is never one.
    return key as ReleaseImageId;
  }

  /**
   * A request pin of the applied provisional key, carrying the candidate's admitted artifact and
   * selection; released with its request. Refuses a key that is not the applied one.
   */
  #pinPreview(key: string): PinnedVersion {
    const image = this.#preview;
    if (image?.key !== key || !image.applied)
      throw new Error(`the provisional image ${key} is not applied`);
    image.pins += 1;
    let released = false;
    return Object.freeze({
      ...image.pinned,
      release: (): void => {
        if (released) return;
        released = true;
        image.pins -= 1;
        if (image.ended) void this.#endPreviewImage(image).catch(reportProvisionalDropFault);
      },
    });
  }

  /**
   * `pinned` itself, or, while a preview is applied over its image, a pin of the preview's key in
   * its place (`pinned` released): an application request then runs the candidate's code on the
   * key's tables. Maps without waiting; {@link #requestPin} waits for an apply or abort first.
   */
  #previewPin(pinned: PinnedVersion): PinnedVersion {
    const mapped = this.#previewPinOver(pinned.releaseImageId);
    if (mapped === undefined) return pinned;
    pinned.release();
    return mapped;
  }

  /** A pin of the applied preview's key when it applies over `releaseImageId`. */
  /** Whether `pinned` is a provisional key whose saved image owns server function `solidId`. */
  #savedImageOwns(solidId: string, pinned: PinnedVersion): boolean {
    const image = this.#provisionalImages.get(pinned.releaseImageId);
    const invocation = this.#cfg.operationInvocation;
    if (image === undefined || invocation === undefined) return false;
    let saved: PinnedVersion;
    try {
      saved = this.#serving.pinImage(image.saved);
    } catch (error) {
      if (!(error instanceof PinImageNotLiveError)) throw error;
      return false;
    }
    try {
      return invocation.owns(solidId, saved);
    } finally {
      saved.release();
    }
  }

  #previewPinOver(releaseImageId: ReleaseImageId): PinnedVersion | undefined {
    const image = this.#preview;
    return image?.applied === true && image.saved === releaseImageId
      ? this.#pinPreview(image.key)
      : undefined;
  }

  /**
   * The snapshot assembly holding `handle` for a lease of `releaseImageId`: the applied preview's
   * when the binding was minted there by a render read ({@link #uiRenderRead}), else the image's.
   */
  #bindingAssemblyFor(releaseImageId: ReleaseImageId, handle: string) {
    const image = this.#preview;
    if (image?.saved === releaseImageId) {
      const preview = querySnapshotAssemblyForHost(this, image.key);
      if (preview?.producer.lookup(handle) !== undefined) return preview;
    }
    return querySnapshotAssemblyForHost(this, releaseImageId);
  }

  /** {@link #pinForRequest}, taken once no preview apply or abort is in progress. */
  async #requestPin(response: HostResponse): Promise<PinnedVersion> {
    while (this.#previewTransition !== undefined) await this.#previewTransition;
    return this.#pinForRequest(response);
  }

  /** The executor ended a provisional update on its own (`onEnded`). */
  #previewEndedByExecutor(key: string, reason: ProvisionalEndReason): void {
    const image = this.#provisionalImages.get(key);
    if (image === undefined || image.ended) return;
    // An apply not yet answered reports the end as its refusal.
    const answered = image.applied;
    image.endedBy = reason;
    void this.#endPreviewImage(image).catch(reportProvisionalDropFault);
    if (!answered) return;
    for (const listener of [...this.#previewEndedListeners]) {
      try {
        listener(image.epoch, reason);
      } catch (error) {
        console.error("a previewEnded listener threw", error);
      }
    }
  }

  /**
   * The key stops being applied: the single point an abort, an executor-started end, a replacement
   * or a commit clears {@link #preview}. `end`: `replaced` when the same epoch's next candidate
   * apply aborts it or moves its generation off it (`#applyCandidate`), `committedTo` when a save
   * committed it; absent for every other end (an abort, an executor-started end, an apply that did
   * not answer applied). Its tables drop now when no pin holds it, else at the last pin's release.
   */
  #endPreviewImage(
    image: ProvisionalImage,
    end?: "replaced" | { readonly committedTo: ReleaseImageId },
  ): Promise<void> {
    image.applied = false;
    if (!image.ended) {
      image.ended = true;
      image.settleEnded();
      if (this.#preview === image) this.#preview = undefined;
      // Its bindings move to the image requests pin next or are fenced now: a stream holds the
      // key's pin until its response ends on the frame. A save that committed it ends it in its
      // activation's publish turn, before the flip: they move straight to the image it activates,
      // under the incarnation its flip advances to, so no request attaches one before the flip.
      // Only a replacement skips the record comparison: the next candidate's apply takes them on;
      // at any other end an answer the preview's code computed fences (`server-code`).
      const committedTo = typeof end === "object" ? end.committedTo : undefined;
      const producer = this.#anonymousSessionProducer;
      const from = producer?.current();
      const to = producer?.next();
      this.#carryQueryBindings(
        image.key,
        committedTo ?? this.#queryBindingSuccessor(),
        committedTo === undefined || from === undefined || to === undefined
          ? undefined
          : { from, to },
        end === "replaced",
      );
    }
    if (image.pins === 0) image.dropped ??= this.#dropProvisionalImage(image);
    return image.dropped ?? Promise.resolve();
  }

  /**
   * In an activation's publish turn: when the applied preview is no longer applied in the executor
   * and no end was reported, the activation's equal save committed it. Its key stops being applied
   * with no `previewEnded`; the save's image `committedTo` has its own tables.
   */
  #endCommittedPreview(committedTo: ReleaseImageId): void {
    const image = this.#preview;
    if (image === undefined || this.#modules.provisionalApplied(image.key)) return;
    void this.#endPreviewImage(image, { committedTo }).catch(reportProvisionalDropFault);
  }

  /**
   * A pin of the saved image that answers in place of provisional key `key`, whose preview
   * transaction refused a query KST_SHAPE_CHANGED_DURING_WRITE because a save's activation landed first; undefined when
   * none does, and the refusal stands. Waits for every activation running (the refusal can come
   * between the save's shape commit and its publish) until each settles or the host stops; an
   * admission not yet activating is not waited on. Only an equal save qualifies: the executor
   * reported that its activation committed the key's update (`onCommitted`, which requires the same
   * server record and server execution image), both images declare the same entities, and the
   * preview's views lower no renames or row rules, whose answers the save's activation may not
   * share.
   */
  async #committedPreviewPin(key: ReleaseImageId): Promise<PinnedVersion | undefined> {
    const image = this.#provisionalImages.get(key);
    if (image === undefined) return undefined;
    while (this.#activationsRunning.size > 0)
      if (
        (await Promise.race([Promise.allSettled(this.#activationsRunning), this.#stopped])) ===
        "stopped"
      )
        return undefined;
    const saved = image.committedTo;
    const { renames, rowRules } = image.input.shape;
    if (saved === undefined || renames.length > 0 || rowRules.length > 0) return undefined;
    let pinned: PinnedVersion;
    try {
      pinned = this.#serving.pinImage(saved);
    } catch (error) {
      if (error instanceof PinImageNotLiveError) return undefined;
      throw error;
    }
    if (sameEntities(image.pinned.artifact, pinned.artifact)) return pinned;
    pinned.release();
    return undefined;
  }

  /** `activation` in {@link #activationsRunning} until it settles. */
  async #running<T>(activation: Promise<T>): Promise<T> {
    this.#activationsRunning.add(activation);
    try {
      return await activation;
    } finally {
      this.#activationsRunning.delete(activation);
    }
  }

  async #dropProvisionalImage(image: ProvisionalImage): Promise<void> {
    try {
      await this.#dropImageTables(image.key);
    } finally {
      if (this.#provisionalImages.get(image.key) === image)
        this.#provisionalImages.delete(image.key);
      // The key retires as a release image does for the operation runtime's per-image caches.
      for (const listener of this.#operationRetireListeners)
        await Promise.resolve(listener(image.pinned.v, image.key)).catch(
          reportProvisionalDropFault,
        );
    }
  }

  async #activateExact(
    v: string,
    preparedImage: Awaited<ReturnType<FsArtifactStore["getImage"]>> | undefined,
    artifactPins: ArtifactPins | undefined,
    acceptedSelector?: ServerHostActivationReceiptV1["acceptedSelector"],
    admission?: ServerHostAdmittedImageV1,
    publishAfter?: Promise<unknown>,
  ): Promise<ServerHostActivationReceiptV1> {
    // The reuse-vs-materialize decision lives INSIDE ServingState's serial
    // queue (a sweep between an outside check and the queued
    // flip could otherwise retire the instance and resurrect a residue-less
    // slot). The materializer is the ONE admitted read that backs the
    // installed instance (by construction).
    // Production boot has already authenticated this exact image and used its
    // declarations for database activation. Reopening IMAGE here would let a
    // concurrent republish replace those bytes after that check.
    let execution: ModuleExecutionDisposition | undefined;
    const activateServing = (): Promise<void> =>
      this.#serving.activate(v, (version, immediatePredecessorImageKey) => {
        return this.#materializeVersion(
          version,
          preparedImage,
          artifactPins,
          immediatePredecessorImageKey,
          (value) => {
            execution = value;
          },
          "activate",
          admission,
          publishAfter,
        );
      });
    // An issued bootstrap's exact-image pin must never block publication, nor does
    // a program activation's source-image hold. While the live-pin width is
    // exhausted, each step retires the bootstrap leases of the oldest leased image (their later
    // exchanges refuse KST_BOOTSTRAP_EXCHANGE_REFUSED `host-released`/`pin-width-shed`) and every program activation of
    // the oldest held image (later calls refuse KST_PROGRAM_DISPATCH_REFUSED `pin-width-shed`), then retries; it stops
    // only when nothing is left to shed.
    for (;;) {
      try {
        await activateServing();
        break;
      } catch (error) {
        if (!(error instanceof PinSetFullError)) throw error;
        // Shedding retires other images' pins, so it waits for the caller's precondition.
        await publishAfter;
        const shedLeases = this.#uiBootstrap.shedOldest();
        const shedActivations = await this.#shedOldestProgramActivationImage();
        if (!shedLeases && !shedActivations) throw error;
      }
    }
    // A version still pinned across an earlier switch can fail its disposal while this
    // activation runs. The pointer moved, but the stopped state serves nothing.
    if (this.#servingStopFault !== undefined) throw this.#servingStopFault;
    // Success path only: the version has materialized and the serving pointer has
    // flipped, so `/health` may now truthfully report `v` as the serving version.
    this.#activeVersion = v;
    this.#activeReleaseImageId = this.#serving.currentReleaseImageId() as
      | PinnedVersion["releaseImageId"]
      | null;
    // The flip advanced the anonymous session and moved the predecessor's bindings
    // (`#madeCurrent`).
    execution ??=
      this.#modules.dispositionFor(this.#activeReleaseImageId!) ??
      Object.freeze({ kind: "none", serverExecutionImageId: this.#activeReleaseImageId! });
    const receipt = Object.freeze({
      revision: 2,
      versionId: v,
      releaseImageId: this.#activeReleaseImageId!,
      hostIncarnation: this.#hostIncarnation,
      execution,
      serverSide: this.#nextServerSide(this.#activeReleaseImageId!),
      ...(acceptedSelector === undefined ? {} : { acceptedSelector }),
    });
    this.#activationReceipt = receipt;
    publishInstalledMeasurement(() => ({
      kind: "worker-disposition",
      tenantId: this.#cfg.tenantId,
      runtimePackageMaterialIdentity: this.#cfg.runtimePackageMaterialIdentity ?? null,
      versionId: receipt.versionId,
      releaseImageId: receipt.releaseImageId,
      hostIncarnation: receipt.hostIncarnation,
      acceptedSelector: receipt.acceptedSelector ?? null,
      execution: receipt.execution,
    }));
    return receipt;
  }

  /**
   * The activated image `key`'s `serverSide` value: the last activation's when its execution
   * identity is defined and equal and its interpreted server record is the same, else a new one.
   */
  #nextServerSide(key: ReleaseImageId): string {
    const pin = this.#serving.pin();
    pin.release();
    const artifact =
      pin.selected === undefined
        ? undefined
        : selectedArtifactExecutionSlotOf(pin.selected)?.artifact;
    const execution = this.#modules.executionIdentityFor(key);
    const last = this.#serverSide;
    if (
      last !== undefined &&
      artifact !== undefined &&
      execution !== undefined &&
      last.execution === execution &&
      last.record === artifact.serverRecordId
    )
      return last.value;
    // A random id: opaque to the page, which only compares it, and no authority anywhere.
    const value = globalThis.crypto.randomUUID();
    this.#serverSide =
      artifact === undefined || execution === undefined
        ? undefined
        : Object.freeze({ value, execution, record: artifact.serverRecordId });
    return value;
  }

  /**
   * The active image's receipt for a successor that runs it again with no activation: its
   * `serverSide` value is renewed when a server preview, or an environment apply of an image with
   * no server code, applied since the activation, as an activation's would be. An environment
   * apply of an image with server code renewed the receipt's value already (`applyEnvironment`).
   */
  reusedActivationReceipt(): ServerHostActivationReceiptV1 | undefined {
    const receipt = this.#activationReceipt;
    if (receipt === undefined) return undefined;
    const serverSide = this.#nextServerSide(receipt.releaseImageId);
    if (serverSide === receipt.serverSide) return receipt;
    this.#activationReceipt = Object.freeze({ ...receipt, serverSide });
    return this.#activationReceipt;
  }

  /**
   * Host-side session authority for the existing operation/query consumers. Inside an
   * attempt-scoped request this is the session the bootstrap lease captured, so every exchange of
   * one issued bootstrap narrows its query scope identically even after later activations.
   */
  anonymousSessionIncarnation(response?: HostResponse): AnonymousSessionIncarnation | undefined {
    const lease = response === undefined ? undefined : this.#attemptLeases.get(response);
    if (lease === undefined) return this.#anonymousSessionProducer?.current();
    // A lease released mid-request yields no session: its scope mint then refuses coded rather
    // than narrowing under the host's current session.
    return lease.live ? lease.session : undefined;
  }

  /**
   * [pin]: the image an application request runs on. An issued bootstrap's
   * exchanges keep its exact image; otherwise an applied pin policy routes by request bucket, and
   * the remainder uses the current image. While a server preview is applied over that image the
   * request runs on the preview's key instead (`preview`), and during its apply or abort it waits.
   */
  async #selectRequestImage(res: HostResponse, requestId: string): Promise<RequestImageSelection> {
    const applied = this.#appliedPolicy;
    // An issued bootstrap's exchanges run on its exact image; pin policy never redirects them.
    if (this.#attemptLeases.has(res) || applied === null) {
      // The degenerate case — today's path, untouched.
      const pinned = await this.#requestPin(res);
      return {
        requestId,
        pinned,
        requestPin: {
          source: this.#provisionalImages.has(pinned.releaseImageId) ? "preview" : "default",
        },
      };
    }
    const current = this.#serving.liveSet().current;
    if (current === null) throw new Error("no active version");
    const target = await resolvePinTarget(requestId, applied.policy, current);
    if (target.source === "policy") {
      try {
        return {
          requestId,
          pinned: this.#serving.pinTo(target.v),
          requestPin: { source: "policy", policyRef: target.policyRef! },
        };
      } catch {
        // The policy was cleared/replaced between resolution and pinTo and
        // the held slot is gone. Honest fallback: default pin, default
        // provenance (the record never claims a policy that did not serve).
      }
    }
    // Remainder bucket (or a vanished policy slot) → default = current at entry.
    return { requestId, pinned: this.#serving.pin(), requestPin: { source: "default" } };
  }

  /**
   * Request pin: the attempt lease's exact image inside an attempt-scoped request, else current;
   * the applied preview's key in place of the image it applies over ({@link #previewPin}).
   */
  #pinForRequest(response: HostResponse): PinnedVersion {
    const lease = this.#attemptLeases.get(response);
    return this.#previewPin(lease === undefined ? this.#serving.pin() : lease.pinExact());
  }

  /**
   * Narrow composition capability for the production operation runtime.
   * This is the exact authority requests pin through; callers cannot construct
   * or substitute a second ServingState through this surface.
   */
  operationServingAuthority(): RuntimeServing {
    return {
      pin: () => this.#previewPin(this.#serving.pin()),
      onRetire: (cb: Parameters<RuntimeServing["onRetire"]>[0]) => {
        this.#serving.onRetire(cb);
        this.#operationRetireListeners.push(cb);
      },
      applicationTransactionFor: (releaseImageId) => {
        const runner = applicationTransactionRunnerForHost(this, releaseImageId);
        const writeStage = applicationWriteStageForHost(this, releaseImageId);
        const projection = applicationDatabaseProjectionForHost(this, releaseImageId);
        const preview = this.#provisionalImages.has(releaseImageId);
        return runner === undefined || writeStage === undefined
          ? undefined
          : Object.freeze({
              runner,
              writeStage,
              ...(projection === undefined ? {} : { projection }),
              ...(preview ? { preview: true as const } : {}),
            });
      },
      invokeLinked: async (input): Promise<NfInvocationResult> => {
        if (input.route.handler.kind !== "nf") {
          throw new Error("server operation route is not NF");
        }
        return this.#modules.invokeLinked(
          input.releaseImageId,
          input.route.handler.id,
          input.args,
          {
            event: {
              url: input.requestUrl ?? `http://karst.invalid/${input.route.path}`,
              method: "POST",
            },
            capabilityCall: moduleCapabilityCall(input.ctx, {
              version: input.version,
              route: input.route,
              ...applicationModuleDatabaseAuthorityForHost(this, input.releaseImageId),
              ...(input.insertPreparation === undefined
                ? {}
                : { insertPreparation: input.insertPreparation }),
              databaseQuery: input.databaseQuery,
            }),
            ...moduleCurrentUserOption(input.route, input.me),
            ...this.#invocationAccessOption(input.me),
            nowMs: input.nowMs,
            requestId: input.requestId,
            ...(input.insertPreparation === undefined
              ? {}
              : { insertPreparation: input.insertPreparation }),
            ...(input.onResponse === undefined ? {} : { onResponse: input.onResponse }),
            ...(input.immediate === undefined ? {} : { immediate: input.immediate }),
            ...(input.query === undefined ? {} : { query: input.query }),
          },
        );
      },
      invokeModule: async (input): Promise<unknown> => {
        if (input.route.handler.kind !== "module") {
          throw new Error("server operation route is not a compiled module");
        }
        return this.#modules.invoke(input.releaseImageId, input.route.handler.id, input.args, {
          event: {
            url: input.requestUrl ?? `http://karst.invalid/${input.route.path}`,
            method: "POST",
          },
          capabilityCall: moduleCapabilityCall(input.ctx, {
            version: input.version,
            route: input.route,
            ...applicationModuleDatabaseAuthorityForHost(this, input.releaseImageId),
            ...(input.insertPreparation === undefined
              ? {}
              : { insertPreparation: input.insertPreparation }),
            databaseQuery: input.databaseQuery,
          }),
          ...moduleCurrentUserOption(input.route, input.me),
          ...this.#invocationAccessOption(input.me),
          nowMs: input.nowMs,
          requestId: input.requestId,
          ...(input.insertPreparation === undefined
            ? {}
            : { insertPreparation: input.insertPreparation }),
          ...(input.onResponse === undefined ? {} : { onResponse: input.onResponse }),
          ...(input.immediate === undefined ? {} : { immediate: input.immediate }),
          ...(input.query === undefined ? {} : { query: input.query }),
        });
      },
      querySnapshotFor: (releaseImageId) => {
        const assembly = querySnapshotAssemblyForHost(this, releaseImageId);
        return assembly === undefined ? undefined : Object.freeze({ producer: assembly.producer });
      },
      storageFor: (input) => this.#invocationStorage(input),
    };
  }

  /**
   * Selected-image admission and the anonymous-perimeter asset scan of one image. Reads no
   * database state, so activation runs it before committing the image's shape.
   */
  async #admitForServing(
    { artifact, releaseImageId }: Awaited<ReturnType<FsArtifactStore["getImage"]>>,
    artifactPins: ArtifactPins | undefined,
  ): Promise<Pick<ServerHostAdmittedImageV1, "selected" | "slot">> {
    const selected = await admitSelectedArtifactForServing({
      artifact,
      enableUiPlanBinding: this.#cfg.enableUiPlanBinding === true,
      authority: {
        releaseImageId,
        ...(this.#cfg.runtimePackageMaterialIdentity === undefined
          ? {}
          : {
              runtimePackageMaterialIdentity: this.#cfg.runtimePackageMaterialIdentity,
            }),
        ...(artifactPins === undefined ? {} : { artifactPins }),
      },
    });
    const slot = selectedArtifactExecutionSlotOf(selected);
    if (slot?.artifact === undefined) {
      throw new Error("selected artifact has no retained execution slot");
    }
    this.#scanPerimeter(slot);
    return Object.freeze({ selected, slot });
  }

  /** The anonymous perimeter's scan of an admitted slot's assets, when the host has a perimeter. */
  #scanPerimeter(slot: ServerHostAdmittedImageV1["slot"]): void {
    if (this.#cfg.anonymousPerimeter !== undefined) {
      const perimeterStart = workStart();
      let layoutBytes: ReadonlyMap<string, Uint8Array> | undefined;
      for (const asset of slot.artifact.assets ?? []) {
        // Host policy; scanned once per retained entry, from the admitted layout bytes.
        let rejection = PERIMETER_ASSET_SCANS.get(asset);
        if (rejection === undefined) {
          layoutBytes ??= new Map(slot.layout.map((entry) => [entry.key, entry.bytes]));
          const bytes = layoutBytes.get(`assets/${asset.path}`);
          if (bytes === undefined) throw new Error("selected asset has no admitted layout bytes");
          workCount("server-host.perimeter-asset-scan");
          workCount("server-host.perimeter-asset-scan.bytes", bytes.length);
          rejection = scanAnonymousSurface({ bytes, field: "asset-body" }) ?? null;
          if (isDeepFrozenData(asset)) PERIMETER_ASSET_SCANS.set(asset, rejection);
        }
        if (rejection !== null) {
          throw Object.assign(new Error(rejection.refusal.message), rejection.refusal);
        }
      }
      workEnd("server-host.perimeter-scan", perimeterStart);
    }
  }

  /**
   * Materialize `v` into the live-pin set WITHOUT flipping the
   * serving pointer — `activate()` minus the flip, same refuse-closed admission
   * gate. No traffic reaches a warmed version until a policy hold routes to it;
   * retirement disposal (`onRetire` → module dispose + cache drops) already
   * covers warmed versions.
   */
  /**
   * The ONE admitted read that backs an installed version instance: store →
   * selected-image admission → native module load → the
   * SAME artifact object is what ServingState installs. Only ever invoked
   * inside ServingState's serial queue, and only for versions not already
   * live (live instances reuse until retirement) or live with their generation
   * retired under them ({@link ModuleExecutor.retired}). No ambient Karst
   * authority: capabilities are injected per request.
   */
  #materializeVersion = async (
    v: string,
    preparedImage?: Awaited<ReturnType<FsArtifactStore["getImage"]>>,
    artifactPins: ArtifactPins | undefined = this.#cfg.artifactPins,
    immediatePredecessorImageKey?: string,
    observeExecution?: (value: ModuleExecutionDisposition) => void,
    // Only an activation may update the predecessor's interpreter instance in place; a warm or
    // policy materialization prepares a non-current image and never mutates the running one.
    purpose: ModuleExecutionPurpose = "warm",
    admission?: Pick<ServerHostAdmittedImageV1, "selected" | "slot" | "early">,
    publishAfter?: Promise<unknown>,
  ): Promise<VersionMaterialization> => {
    const image = preparedImage ?? (await this.#store.getImage(this.#cfg.tenantId, v));
    const { releaseImageId } = image;
    const { selected, slot } = admission ?? (await this.#admitForServing(image, artifactPins));
    const admittedArtifact = slot.artifact;
    // The image names its interpreted server code by record id; the record and units are held
    // here from a successor or from the in-process issuer. A warm or pin-policy
    // materialization also reads the version's stored successor. None: KST_HISTORY_INTEGRITY_FAILED.
    const recordId = admittedArtifact.serverRecordId as NfRecordId | undefined;
    let interpreted: InterpretedServerRecord | undefined;
    if (recordId !== undefined) {
      if (!retainIssuedRecordIn(this.#interpreted, recordId)) {
        const stored = purpose === "warm" ? await this.#storedServerSuccessor(v) : undefined;
        if (stored === undefined) throw new InterpretedClosureMissingError(recordId, null);
        retainStoredServerSuccessorIn(this.#interpreted, stored, {
          sourceReleaseImageId: releaseImageId,
          recordId,
        });
      }
      interpreted = this.#interpreted.installable(recordId);
    }
    const interpretedRoutes =
      interpreted === undefined ? Object.freeze([]) : interpretedServerRoutesOf(interpreted);
    return Object.freeze({
      artifact: admittedArtifact,
      releaseImageId,
      selected,
      ...(interpretedRoutes.length === 0 ? {} : { interpretedRoutes }),
      materialize: async (): Promise<void> => {
        let execution: PreparedVersionExecution | undefined;
        // A live image whose generation was retired under it (an environment apply) materializes
        // again: its ServingState slot and per-image tables exist and stay if this fails.
        const rematerialized = this.#modules.retired(releaseImageId);
        try {
          // This callback is the positive ServingState materialization act,
          // before any request or application transaction can run. Images with
          // no authored packet reach still get the shared project/request
          // binder; only their module-packet authority remains absent.
          const entities = admittedArtifact.entities ?? [];
          const applicationBinding = applicationDatabaseBindings(this).getOrCreate({
            releaseImageId,
            entities,
            serverTableEntities: admittedArtifact.serverTableEntities,
            // The same content ids activation records in the shape registry.
            ...(this.#cfg.imageShapeGuard === true
              ? { shapes: entityContentIdsFromArtifact(admittedArtifact) }
              : {}),
          });
          if (this.#cfg.applicationDatabasePort !== undefined) {
            let snapshots = QUERY_SNAPSHOT_ASSEMBLIES.get(this);
            if (snapshots === undefined) {
              snapshots = new Map();
              QUERY_SNAPSHOT_ASSEMBLIES.set(this, snapshots);
            }
            if (!snapshots.has(releaseImageId)) {
              const assembly = createQuerySnapshotAssembly(
                createQuerySnapshotRunner(
                  this.#cfg.applicationDatabasePort,
                  applicationBinding.snapshotBinder,
                ),
                applicationBinding,
                // Every answer this image's runs produce is read under its record.
                createQueryRefreshBindingRegistry(admittedArtifact.serverRecordId),
                this.#cfg.queryRefreshPollIntervalMs ?? QUERY_REFRESH_RECOVERY_POLL_INTERVAL_MS,
                this.#cfg.queryRefreshDisconnectGraceMs ?? QUERY_REFRESH_DISCONNECT_GRACE_MS,
                this.#cfg.queryRefreshRetryDelayMs ?? QUERY_REFRESH_RETRY_DELAY_MS,
                () => this.#queryReadUnionsFor(releaseImageId),
              );
              QUERY_BINDING_IMAGES.set(assembly, {
                artifact: admittedArtifact,
                selected,
                projection: applicationBinding.projection,
                journalTable: noJournalTable,
                presented: () => NO_PRESENTED_TABLES,
              });
              snapshots.set(releaseImageId, assembly);
            }
            const wake = snapshots.get(releaseImageId)?.recovery.wake;
            let stages = APPLICATION_WRITE_STAGES.get(this);
            if (stages === undefined) {
              stages = new Map();
              APPLICATION_WRITE_STAGES.set(this, stages);
            }
            if (!stages.has(releaseImageId)) {
              stages.set(
                releaseImageId,
                createApplicationWriteStage(
                  this.#cfg.applicationDatabasePort,
                  applicationBinding,
                  wake,
                ),
              );
            }
            let runners = APPLICATION_TRANSACTION_RUNNERS.get(this);
            if (runners === undefined) {
              runners = new Map();
              APPLICATION_TRANSACTION_RUNNERS.set(this, runners);
            }
            if (!runners.has(releaseImageId)) {
              runners.set(
                releaseImageId,
                createApplicationTransactionRunner(
                  this.#cfg.applicationDatabasePort,
                  applicationBinding.binder,
                  wake,
                ),
              );
            }
          }
          // Installation: an in-place interpreted update is prepared here and published
          // as the last step below; every fallible step between discards it, so the running
          // interpreter instance stays untouched.
          execution = await this.#modules.prepareVersion(
            releaseImageId,
            admittedArtifact.serverModules,
            admittedArtifact.routes,
            admittedArtifact.serverPackages,
            admittedArtifact.v,
            interpreted,
            selected,
            immediatePredecessorImageKey,
            purpose,
            admission?.early,
          );
          // Any route cache that can reject (notably malformed interpreted NF)
          // is constructed before ServingState commits this image or its policy
          // hold. A policy can therefore never route to a half-prepared image.
          this.#prepVersionCaches({
            v: admittedArtifact.v,
            releaseImageId,
            artifact:
              interpretedRoutes.length === 0
                ? admittedArtifact
                : Object.freeze({
                    ...admittedArtifact,
                    routes: Object.freeze([...admittedArtifact.routes, ...interpretedRoutes]),
                  }),
            release(): void {},
          });
          // The caller's precondition (a successor's shape commit) ran beside preparation. The
          // prepared Worker reaches the database only through requests, which it gets after this.
          // Two spans split the install: the wait on the commit, then the publication.
          // `server-host.worker-install` ends inside the publication, or at preparation when the
          // prepared execution has nothing left to publish (a new Worker).
          const committedStart = workStart();
          await publishAfter;
          workEnd("server-host.worker-install.shape-commit-wait", committedStart);
          // Publication: the last awaited step. An in-place update holds, drains and applies
          // here; only synchronous bookkeeping runs between its commit and the serving flip.
          const publishStart = workStart();
          const disposition = await execution.publish();
          workEnd("server-host.worker-install.publish", publishStart);
          this.#endCommittedPreview(releaseImageId);
          this.#interpreted.bind(releaseImageId, recordId ?? null);
          observeExecution?.(disposition);
        } catch (error) {
          // An unpublished in-place update is dropped in the Worker; A keeps serving.
          await execution?.discard();
          // Materialization has not installed a ServingState slot yet. Reclaim the
          // staged in-memory carrier so a coded DB refusal leaves no hollow version.
          if (!rematerialized) await this.#dropImageTables(releaseImageId);
          throw error;
        }
      },
    });
  };

  /**
   * The successor message stored beside version `v` (`server-successor.json`, written by the tenant
   * deploy), or undefined when the version has none.
   */
  async #storedServerSuccessor(v: string): Promise<Uint8Array | undefined> {
    try {
      return (await readArtifactRegularFile(
        join(this.#cfg.artifactRoot, this.#cfg.tenantId, v, SERVER_SUCCESSOR_FILE),
      )) as Buffer;
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        (error as { readonly code?: unknown }).code === "ENOENT"
      )
        return undefined;
      throw error;
    }
  }

  async warmVersion(v: string): Promise<void> {
    await this.#serving.warm(v, (version, predecessor) =>
      this.#materializeVersion(version, undefined, this.#cfg.artifactPins, predecessor),
    );
  }

  /**
   * Apply a pin-policy hold set through ServingState's
   * transactional door — width pre-check on the resulting set, materialize
   * missing members (admission refuse-closed), commit holds + idle sweep, all
   * as ONE queued act. Refusal rolls back only this apply's staging; committed
   * holds are never touched until the final synchronous commit, so overlapping
   * applies serialize and cannot erase each other.
   */
  async applyPinPolicy(vs: readonly string[]): Promise<void> {
    await this.#serving.applyPolicy(vs, (version, predecessor) =>
      this.#materializeVersion(version, undefined, this.#cfg.artifactPins, predecessor),
    );
  }

  /** The live-pin set, classified — control-plane readout. */
  livePinSet(): ReturnType<ServingState["liveSet"]> {
    return this.#serving.liveSet();
  }

  /** Artifacts backing the versions ServingState currently holds. */
  heldVersionArtifacts(): ReturnType<ServingState["heldVersionArtifacts"]> {
    return this.#serving.heldVersionArtifacts();
  }

  /** Artifact backed by the exact currently selected ReleaseImageId. */
  currentVersionArtifact(): VersionArtifact | null {
    return this.#serving.currentArtifact();
  }

  async close(): Promise<void> {
    this.#stop();
    try {
      this.#uiFrameDelivery.closeAll();
      this.#uiBootstrap.closeAll();
      for (const controller of [...this.#liveQueryStreams]) {
        try {
          await controller.closeForTransition();
        } catch {
          controller.dispose();
        }
      }
      this.#liveQueryStreams.clear();
      // A streamed HTTP entry body never ends on its own either: cut it before the drain, so its
      // request releases its image pin instead of holding the drain window.
      for (const tracked of this.#httpEntryRequests.values()) tracked.cancel();
      if (this.#http !== undefined) {
        const serving = this.#http;
        // Closing stops ACCEPTING and then waits for every established connection
        // to end. Idle keep-alives are harmless — but a live query subscription is
        // an open NDJSON response by design (`query-wire.ts` commits headers and
        // then writes a frame per event), so it NEVER ends on its own. Awaiting
        // that alone therefore means a tenant serving one live query can never
        // shut down gracefully: it burns the container's whole stop grace and dies
        // by SIGKILL, dropping in-flight work rather than draining it.
        //
        // Measured against the real tenant image before this bound existed:
        // `docker stop` took 0.202s idle, 0.298s with an idle keep-alive held, and
        // 6.220s with a single in-flight request — a 30x delay inside a 10s grace.
        //
        // So: drop idle connections at once, give genuinely in-flight requests a
        // bounded window to finish, then force the rest closed. This bounds an
        // unbounded wait; it does not shorten a deliberate one.
        await serving.close({ drainMs: this.#cfg.shutdownDrainMs ?? SHUTDOWN_DRAIN_MS });
        this.#http = undefined;
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      }
      // Every HTTP entry request releases its image pin before the images retire.
      for (const tracked of this.#httpEntryRequests.values()) tracked.cancel();
      await Promise.allSettled([...this.#httpEntryRequests.keys()]);
      // HTTP requests have drained (or were force-closed). Program activations
      // retire within the disposal wait and release their source-image holds.
      // Then retire exact serving images so residue/interp/evaluator/entity/
      // shape caches and module workers all follow the same transactional
      // retirement callbacks.
      await this.#modules.closeProgram();
      await this.#serving.disposeAll();
      this.#activeVersion = null;
      this.#activeReleaseImageId = null;
      this.#appliedPolicy = null;
      // Disposal ends an applied provisional update with its generation, unreported.
      this.#preview = undefined;
      await this.#modules.disposeAll();
      this.#provisionalImages.clear();
      if (this.#pool !== undefined) {
        await this.#pool.end();
        this.#pool = undefined;
      }
      this.#anonymousSessionProducer?.retireProcess();
    } finally {
      APPLICATION_DATABASE_BINDINGS.delete(this);
      APPLICATION_WRITE_STAGES.delete(this);
      APPLICATION_TRANSACTION_RUNNERS.delete(this);
      disposeQuerySnapshotProducers(this);
    }
  }

  // ── request handling ─────────────────────────────────────────────────────────

  /**
   * The rules' caller, on every invocation with auth enabled, unlike the route-gated `currentUser`. Absent
   * with auth disabled, and for a `me` no assertion verified, which the Worker then refuses KST_WORKER_INVOCATION_ACCESS_MISSING.
   */
  #invocationAccessOption(
    me: CtxMe | null,
    userScopeProgram = false,
  ): { readonly access?: InvocationAccess } {
    if (this.#verifyUserAssertion === undefined) return {};
    const access = invocationAccessOf(me, userScopeProgram);
    return access === undefined ? {} : { access };
  }

  /** Program calls use their activation's schema, transaction and change publisher. */
  async #invokeProgram(
    activationId: string,
    entryId: string,
    args: readonly unknown[],
    options: ProgramInvokeOptions,
  ): Promise<{ readonly value: unknown }> {
    const activation = this.#modules
      .programActivations()
      .find((row) => row.activationId === activationId);
    // Preserve the executor's precise unknown/retired activation diagnostic.
    if (activation === undefined)
      return this.#modules.invokeProgram(activationId, entryId, args, options);
    const meter = new RequestMeter(this.#cfg.budgets);
    let pinned: PinnedVersion | undefined;
    try {
      // The activation's hold may retire during an invocation; retain the exact
      // image until its database commit or rollback has also finished.
      pinned = this.#serving.pinImage(activation.sourceReleaseImageId as ReleaseImageId);
      const entities = pinned.artifact.entities ?? [];
      const storageState: Pick<WriteState, "pendingStorage" | "pins" | "storageTransaction"> = {
        pendingStorage: [],
      };
      const nowMs = options.nowMs;
      const storage =
        this.#cfg.storageEnabled === true
          ? this.#storageCapability(
              pinned,
              { tenantId: this.#cfg.tenantId },
              makeNowPin(typeof nowMs === "function" ? nowMs : () => nowMs),
              storageState,
              this.#verifyUserAssertion === undefined
                ? "off"
                : { caller: options.access?.caller ?? null },
            )
          : undefined;
      const capabilityCall =
        (databaseCall?: (path: readonly string[], args: readonly unknown[]) => unknown) =>
        (
          path: readonly string[],
          args: readonly unknown[],
          call?: ModuleCapabilityCallScope,
        ): unknown => {
          if (
            path.length === 2 &&
            path[0] === "storage" &&
            (path[1] === "metadata" || path[1] === "grantUpload") &&
            storage !== undefined
          ) {
            return Reflect.apply(
              storage[path[1]] as (...args: unknown[]) => unknown,
              storage,
              storageCallArguments(path, args, call),
            );
          }
          if (
            path.length === 2 &&
            path[0] === "storage" &&
            this.#cfg.storageUnprovisioned === true
          ) {
            // No project database exists, so no object exists and no grant can be honored.
            if (path[1] === "metadata") return storageMetadataFromLookup(args[0], async () => null);
            if (path[1] === "grantUpload") {
              return Promise.reject(new StorageGrantPolicyError("no-project-database"));
            }
          }
          if (databaseCall !== undefined) return databaseCall(path, args);
          throw new CapabilityDeniedError(`ctx.${path.join(".")}`, null);
        };
      if (entities.length === 0) {
        const result = await this.#modules.invokeProgram(activationId, entryId, args, {
          ...options,
          capabilityCall: capabilityCall(),
        });
        await Promise.all(storageState.pendingStorage);
        return result;
      }
      const runner = applicationTransactionRunnerForHost(this, pinned.releaseImageId);
      if (runner === undefined) {
        throw new ModuleUnavailableError(
          pinned.v,
          "route-not-loaded",
          "Program application database transaction is unavailable",
        );
      }
      const requestId = options.requestId ?? `program:${globalThis.crypto.randomUUID()}`;
      const insertPreparation = createModuleInsertPreparation({
        mutationId: requestId,
        entities,
        serverTableEntities: pinned.artifact.serverTableEntities,
      });
      // The relaxed program profile permits named operations on its accepted
      // collections. Exact image tables and the ordinary packet gate remain
      // authoritative; this grants neither raw SQL nor other database tables.
      const envelope: Signature = {
        name: entryId,
        effects: entities.flatMap((entity) => [
          { kind: "reads" as const, subject: entity.name, tier: "entity" as const },
          { kind: "writes" as const, subject: entity.name, tier: "entity" as const },
        ]),
      };
      const image = pinned;
      const recordOf = (result: NfInvocationResult): ApplicationRequestRecord => ({
        ...(storageState.pins === undefined ? {} : { pins: storageState.pins }),
        requestId,
        tenantId: this.#cfg.tenantId,
        route: `program:${activationId}:${entryId}`,
        v: image.v,
        meters: { ...meter.meters, ...result.meters },
        outcome: "ok",
        argsHash: argsHash(args),
        pin: { source: "default" },
      });
      const { value: result, recorded } = await this.#lazyApplicationInvocation(
        runner,
        image.releaseImageId,
        storageState,
        (databaseQuery) =>
          this.#modules.invokeProgram(activationId, entryId, args, {
            ...options,
            requestId,
            insertPreparation,
            capabilityCall: capabilityCall(
              moduleDatabaseCapabilityCall({
                version: image.v,
                route: { envelope },
                ...applicationModuleDatabaseAuthorityForHost(this, image.releaseImageId),
                insertPreparation,
                query: databaseQuery,
              }),
            ),
          }),
        recordOf,
      );
      if (!recorded) {
        // KST_REQUEST_RECORD_WRITE_FAILED, generic, as a module route's standalone record: the substrate text stays here.
        try {
          await runner.transaction((transaction) => transaction.request.append(recordOf(result)));
        } catch {
          throw Object.assign(new Error("request-record write failed"), {
            code: "KST_REQUEST_RECORD_WRITE_FAILED" as const,
            fault: "system" as const,
          });
        }
      }
      return result;
    } finally {
      pinned?.release();
    }
  }

  async #handle(req: HostRequest, res: HostResponse): Promise<void> {
    const pathname = (req.url ?? "").split("?", 1)[0] ?? "";
    // The request's one identity. A program call states its user in its body; that route verifies it.
    const user = isProgramServerHostPathname(pathname)
      ? ANONYMOUS_REQUEST_USER
      : requestUserOf(req.headers, this.#verifyUserAssertion, this.#cfg.nowSource ?? Date.now);
    if (user === undefined) {
      this.#send(res, 401, { ok: false, ...failedAssertionDiagnostic() });
      return;
    }
    // SSR bootstrap control routes: bearer-authenticated, gateway-only (the gateway refuses
    // browser traffic to this prefix).
    if (isUiBootstrapPathname(pathname)) {
      await this.#uiBootstrap.handle(req, res, this.#authOk(req), user.me);
      return;
    }
    if (isUiDeliveryHostPathname(pathname)) {
      await this.#uiFrameDelivery.handle(req, res, this.#authOk(req), user.me);
      return;
    }
    if (pathname === QUERY_BINDING_CLOSE_PATH_V1) {
      await this.#serveQueryBindingClose(req, res);
      return;
    }
    if (pathname === REPLAY_INVOKE_PATH_V1) {
      await this.#serveReplayInvoke(req, res);
      return;
    }
    // Program server control: bearer-authenticated, project-service only; the
    // browser gateway never forwards a `/__karst/` path.
    if (isProgramServerHostPathname(pathname)) {
      await handleProgramServerHostRoute(req, res, {
        authorized: this.#authOk(req),
        executor: {
          activateProgram: (bytes) => this.#modules.activateProgram(bytes),
          updateProgram: (bytes) => this.#modules.updateProgram(bytes),
          invokeProgram: (activationId, entryId, args, options) =>
            this.#invokeProgram(activationId, entryId, args, options),
          retireProgram: (activationId) => this.#modules.retireProgram(activationId),
        },
        nowMs: this.#cfg.nowSource ?? Date.now,
        accessOption: (me, userScopeProgram) => this.#invocationAccessOption(me, userScopeProgram),
        currentUser: async (request, nowMs) => {
          const verifier = this.#verifyUserAssertion;
          const token = request.userToken;
          if (verifier === undefined || token === undefined) return null;
          const me = verifiedAssertionUser(token, verifier, nowMs());
          if (me === null) throw new FailedAssertionError();
          return me;
        },
        invokeNativeQuery: (request, options) =>
          this.#modules.invokeProgramNativeQuery(
            request.activationId,
            request.querySourceId,
            request.args,
            options,
            async (source, sourceReleaseImageId, nowMs, signal) => {
              let pinned: PinnedVersion;
              try {
                pinned = this.#serving.pinImage(sourceReleaseImageId as ReleaseImageId);
              } catch (error) {
                if (!(error instanceof PinImageNotLiveError)) throw error;
                throw new ProgramServerRuntimeError(
                  programActivationUnavailable(
                    "source-image-not-loaded",
                    request.activationId,
                    sourceReleaseImageId,
                  ),
                  "Program query source image is no longer live",
                );
              }
              let handlerWork: Promise<unknown> | undefined;
              try {
                if (pinned.selected === undefined) {
                  throw new ProgramServerRuntimeError(
                    programActivationUnavailable(
                      "source-image-not-loaded",
                      request.activationId,
                      sourceReleaseImageId,
                    ),
                    "Program query source image has no selected execution authority",
                  );
                }
                const callable = programNativeQueryCallableOf(
                  pinned.selected,
                  source,
                  pinned.artifact.routes,
                );
                const validatedArgs = validateTransportTuple(request.args, callable.args);
                if (!validatedArgs.ok)
                  throw new ProgramServerRuntimeError(
                    programValueNotJson(
                      "argument-not-json",
                      request.activationId,
                      { querySourceId: request.querySourceId },
                      operationTransportPathOf(validatedArgs.failure.path),
                    ),
                    `Program query argument contract refused: ${validatedArgs.failure.reason}`,
                  );
                const attempt = querySnapshotAttemptForHost(this, pinned.releaseImageId);
                const producer = querySnapshotProducerForHost(this, pinned.releaseImageId);
                if (attempt === undefined || producer === undefined)
                  throw Object.assign(
                    new Error(
                      "KST_DATABASE_ADAPTER_MISSING: program query snapshot authority is unavailable",
                    ),
                    { code: "KST_DATABASE_ADAPTER_MISSING" as const, fault: "system" as const },
                  );
                await producer.initialize();
                // Its reads join the read union of the live query that shares its callable.
                const captured = await attempt.transactQuerySnapshotAttempt(
                  async (ops) => {
                    const route = callable.route;
                    const ctx = Object.freeze({
                      tenantId: this.#cfg.tenantId,
                      me: options.currentUser ?? null,
                      requestId: options.requestId ?? "",
                      env: Object.freeze({}),
                    });
                    const value = await (handlerWork = invokeApplicationDatabaseWorker(
                      ops.executeAuthorized,
                      (databaseQuery) => {
                        const invocationOptions = {
                          event: { url: `http://karst.invalid/${route.path}`, method: "POST" },
                          capabilityCall: moduleCapabilityCall(ctx, {
                            version: pinned.v,
                            route,
                            ...applicationModuleDatabaseAuthorityForHost(
                              this,
                              pinned.releaseImageId,
                            ),
                            databaseQuery,
                          }),
                          ...moduleCurrentUserOption(route, options.currentUser ?? null),
                          ...(options.access === undefined ? {} : { access: options.access }),
                          nowMs,
                          requestId: options.requestId,
                          signal,
                          query: route.envelope.name,
                        };
                        if (route.handler.kind === "nf") {
                          return this.#modules
                            .invokeLinked(
                              pinned.releaseImageId,
                              route.handler.id,
                              validatedArgs.value as readonly unknown[],
                              invocationOptions,
                            )
                            .then((result) => result.value);
                        }
                        if (route.handler.kind === "module") {
                          return this.#modules.invoke(
                            pinned.releaseImageId,
                            route.handler.id,
                            validatedArgs.value as readonly unknown[],
                            invocationOptions,
                          );
                        }
                        throw new ProgramServerRuntimeError(
                          programActivationUnavailable(
                            "executor-unsupported",
                            request.activationId,
                            sourceReleaseImageId,
                          ),
                          "Program query source has no application callable executor",
                        );
                      },
                    ));
                    const validatedResult = validateTransportValue(value, callable.result);
                    if (!validatedResult.ok)
                      throw new ProgramServerRuntimeError(
                        programValueNotJson(
                          "result-not-json",
                          request.activationId,
                          { querySourceId: request.querySourceId },
                          operationTransportPathOf(validatedResult.failure.path),
                        ),
                        `Program query result contract refused: ${validatedResult.failure.reason}`,
                      );
                    await ops.readHead();
                    return validatedResult.value;
                  },
                  signal,
                  callable.callableId,
                );
                return { value: captured.value };
              } finally {
                // A cancelled snapshot can detach its callback while the application
                // Worker is still unwinding. Keep this exact image pinned until
                // authored execution actually settles, even after the caller's
                // bounded deadline or the activation's retirement cutoff.
                await handlerWork?.catch(() => undefined);
                pinned.release();
              }
            },
          ),
      });
      return;
    }
    // An attempt-scoped exchange resolves only a live lease of its own user and then runs wholly
    // against its exact image and captured session; a foreign, ended or shed attempt, or another
    // user's, refuses (410) instead of falling back to the current image.
    if (!this.#attemptLeases.has(res)) {
      const attempts = this.#rawHeaderValues(req, UI_BOOTSTRAP_ATTEMPT_HEADER);
      if (attempts.length > 0) {
        const resolved =
          attempts.length === 1
            ? this.#uiBootstrap.resolveAttempt(attempts[0]!, user.me)
            : { ok: false as const, diagnostic: uiBootstrapAttemptRefused("not-issued") };
        if (!resolved.ok) {
          const body = JSON.stringify(uiBootstrapRefusalBody(resolved.diagnostic));
          res.respond(
            410,
            {
              "content-type": "application/json; charset=utf-8",
              "content-length": String(Buffer.byteLength(body)),
              "cache-control": "no-store",
            },
            body,
          );
          return;
        }
        // Bind once to this exchange; Edge has no AsyncLocalStorage propagation.
        // Retain the lease object after release so later reads refuse instead of borrowing current authority.
        this.#attemptLeases.set(res, resolved.lease);
      }
    }

    await this.#handleApplication(req, res, user);
  }

  /**
   * Gateway-only, like the UI delivery control routes: bearer-authenticated and POST alone.
   * FILE / COMMENT: chokepoint this route's bearer check. A permissive-tier ES server module can read
   * the host token from `argv` and POST here over loopback, which forces refetches for a named user
   * and exposes no data; other bearer control routes hold more.
   */
  async #serveQueryBindingClose(req: HostRequest, res: HostResponse): Promise<void> {
    if (!this.#authOk(req)) {
      this.#send(res, 401, { ok: false, code: "UNAUTHORIZED", fault: "user" });
      return;
    }
    if (req.method !== "POST") {
      this.#send(res, 405, {
        ok: false,
        code: "query-binding-close-method-refused",
        fault: "user",
      });
      return;
    }
    let request: QueryBindingCloseRequestV1;
    try {
      const bytes = await readBoundedBody(
        req,
        QUERY_BINDING_CLOSE_REQUEST_BYTES_V1,
        () => new RangeError("query binding close request too large"),
      );
      request = ownQueryBindingCloseRequestV1(JSON.parse(new TextDecoder().decode(bytes)));
    } catch {
      this.#send(res, 400, {
        ok: false,
        code: "query-binding-close-request-invalid",
        fault: "user",
      });
      return;
    }
    this.#send(res, 200, { ok: true, value: { closed: closeQueryBindingsForHost(this, request) } });
  }

  /**
   * `REPLAY_INVOKE_PATH_V1`: a replay's recorded call, run on the image requests pin now under the
   * host's anonymous session, with the recorded invocation id (`invokeRecorded`). Bearer-only: the
   * project service's replay route is its one caller. Answers the terminal kind and code the
   * invocation's journal row holds, or the refusal's code; never the result.
   */
  async #serveReplayInvoke(req: HostRequest, res: HostResponse): Promise<void> {
    if (!this.#authOk(req)) {
      this.#send(res, 401, { ok: false, code: "UNAUTHORIZED", fault: "user" });
      return;
    }
    if (req.method !== "POST") {
      this.#send(res, 405, { ok: false, code: "replay-invoke-method-refused", fault: "user" });
      return;
    }
    let request: ReplayInvokeRequestV1;
    try {
      const bytes = await readBoundedBody(
        req,
        REPLAY_INVOKE_REQUEST_BYTES_V1,
        () => new RangeError("replay invoke request too large"),
      );
      request = ownReplayInvokeRequestV1(JSON.parse(new TextDecoder().decode(bytes)));
    } catch {
      this.#send(res, 400, { ok: false, code: "replay-invoke-request-invalid", fault: "user" });
      return;
    }
    const service = this.#cfg.operationInvocation;
    if (service === undefined) {
      this.#send(res, 200, { ok: true, value: { refused: "KST_SERVER_TRANSPORT_UNAVAILABLE" } });
      return;
    }
    let pinned: PinnedVersion;
    try {
      ({ pinned } = await this.#selectRequestImage(res, globalThis.crypto.randomUUID()));
    } catch {
      this.#send(res, 200, { ok: true, value: { refused: "KST_VERSION_NOT_FOUND" } });
      return;
    }
    let answer: ReplayInvokeResultV1;
    try {
      answer = await service.invokeRecorded(request, pinned, this.anonymousSessionIncarnation());
    } finally {
      pinned.release();
    }
    this.#send(res, 200, { ok: true, value: answer });
  }

  /**
   * A field's values as presented. Repeated fields arrive joined (`a, b`), which no issued attempt
   * id matches, so a repetition still refuses.
   */
  #rawHeaderValues(req: HostRequest, name: string): readonly string[] {
    const value = req.headers[name];
    return value === undefined ? [] : [value];
  }

  async #handleApplication(req: HostRequest, res: HostResponse, user: RequestUser): Promise<void> {
    // Pre-served-request liveness (§transport). Under the named profile,
    // an anonymous or invalid carrier receives only the HEALTHCHECK contract;
    // the activation/readiness detail remains available to the coordinator's
    // valid bearer. Profile-absent response bytes remain unchanged.
    const url = (req.url ?? "").split("?", 1)[0] ?? "";
    const requestPath = this.#routePath(req.url);
    const applicationRequest: ApplicationRouteRequest = {
      method: req.method ?? "",
      pathname: url,
    };
    if (applicationRouteMatches("health", applicationRequest)) {
      if (this.#cfg.anonymousPerimeter !== undefined && !this.#authOk(req)) {
        this.#anonymousResponses.add(res);
        this.#writeJson(res, 200, { ok: true });
      } else {
        this.#writeJson(res, 200, {
          ok: true,
          tenantId: this.#cfg.tenantId,
          serving: this.#activeVersion,
        });
      }
      return;
    }

    // Named anonymous asset lane. It is independent of previewEnabled: the
    // profile remains dark by default, while a test/qualified artifact may
    // carry the initial HTML and exact declared assets. Profile-admitted HTML
    // rides #writeAsset and therefore the same strict CSP (never unsafe-eval).
    if (
      req.method === "GET" &&
      this.#cfg.anonymousPerimeter !== undefined &&
      !this.#authOk(req) &&
      (applicationRouteMatches("disabled-production-boot", applicationRequest) ||
        applicationRouteMatches("production-asset-fallback", applicationRequest))
    ) {
      await this.#serveAnonymousAsset(req, res, requestPath, user);
      return;
    }

    // Preview GET/HEAD asset lane — AFTER /health, BEFORE the 405 non-POST
    // gate. Flag-off ⇒ zero serving change (falls through to the KST_HTTP_METHOD_NOT_ALLOWED refusal).
    // `/m/` is the content-addressed lane-module prefix.
    if (
      this.#cfg.previewEnabled === true &&
      (applicationRouteMatches("disabled-production-boot", applicationRequest) ||
        applicationRouteMatches("production-asset-fallback", applicationRequest) ||
        isClientModuleRequestPath(url))
    ) {
      await this.#servePreviewAsset(req, res, url);
      return;
    }

    // Blob storage GET|HEAD /storage/<hash> — beside preview,
    // BEFORE the 405 non-POST gate. Flag-off ⇒ path falls through (no mount oracle).
    // Letter-(i) shadowing: the storage namespace takes precedence over artifacts.
    if (this.#cfg.storageEnabled === true || this.#cfg.storageUnprovisioned === true) {
      const storagePath = requestPath;
      if (applicationRouteMatches("storage-reserved-fallback", applicationRequest)) {
        // The storage lane owns its credentials: a verified grant for upload,
        // and its existing session/membrane rules for grant mint and reads.
        // The anonymous profile must not replace those with a bearer predicate.
        const storageHash = parseStorageHashPath(storagePath);
        if (storageHash !== null && this.#cfg.storageUnprovisioned === true) {
          if (req.method === "POST") {
            this.#writeStorageResult(res, storageUnprovisionedRefusal());
          } else {
            this.#writeStorageResult(
              res,
              storageRefusal(404, "not-found", "unknown storage object"),
            );
          }
          return;
        }
        if (storageHash !== null) {
          await this.#serveStorage(req, res, storageHash, user.me);
          return;
        }
        // Non-POST malformed storage object paths are absent-behaving
        // ("404-served-as-400" explicitly NOT adopted). Keep the full coded
        // storage refusal envelope while mapping through KST_STORAGE_ACCESS_DENIED.
        if (req.method !== "POST") {
          this.#writeStorageResult(res, storageRefusal(404, "not-found", "unknown storage object"));
          return;
        }
      }
    }

    // HTTP entries of the selected image: after the host's own mounts and
    // before the anonymous GET classifier and the KST_HTTP_METHOD_NOT_ALLOWED gate. Such a request acts as its verified
    // user or none; its `authorization` header belongs to the application and never reaches `#authOk`.
    // A request that continues takes the image dispatch selected to the ladder, so one request
    // never matches on one image and serves on another.
    let selectedImage: RequestImageSelection | undefined;
    if (!isReservedHostPath(url) && !isReservedHostPath(url.replace(/\/+$/u, ""))) {
      const dispatched = await this.#dispatchHttpEntry(req, res, url, requestPath, user.me);
      if (dispatched.served) return;
      selectedImage = dispatched.selection;
    }

    if (
      req.method === "GET" &&
      !isServerFunctionPathname(url) &&
      this.#cfg.anonymousPerimeter !== undefined &&
      !this.#authOk(req)
    ) {
      const decision = classifyAnonymousRequest(
        this.#cfg.anonymousPerimeter,
        this.#anonymousRequest(req, requestPath, "artifact-route"),
        { state: "not-declared" },
      );
      if ("refuse" in decision) {
        await this.#refuseAnonymous(res, requestPath, decision.cause);
        return;
      }
    }

    if (
      req.method !== "POST" &&
      !((req.method === "GET" || req.method === "HEAD") && isServerFunctionPathname(url))
    ) {
      this.#send(res, 405, {
        ok: false,
        code: "KST_HTTP_METHOD_NOT_ALLOWED",
        fault: "user",
        repair: {
          id: "use-admitted-method",
          params: {
            method: req.method,
            admitted: SERVED_SURFACE_ADMITTED_METHOD,
          },
        },
      });
      return;
    }

    // A project without a database has no storage to write to; its reserved namespace refuses.
    if (
      this.#cfg.storageUnprovisioned === true &&
      applicationRouteMatches("storage-reserved-fallback", applicationRequest)
    ) {
      this.#writeStorageResult(res, storageUnprovisionedRefusal());
      return;
    }
    // Blob storage POST /storage, flag-gated. Shadows any artifact route named storage/* when storageEnabled.
    if (this.#cfg.storageEnabled === true) {
      const storageRoutePath = requestPath;
      const postKind = isStoragePostPath(storageRoutePath);
      if (postKind === "upload") {
        await this.#serveStorageUpload(req, res, user.me);
        return;
      }
      // Letter (i): the WHOLE /storage/* namespace is platform-reserved. Any other
      // POST under it is refused here — never falling through to `resolveRoute` and
      // an artifact route — mirroring the GET/HEAD refusal above so an app cannot
      // occupy the reserved namespace. (POST `storage/<hash>` was already answered
      // 405 by the serve arm.) Flag-off, storage paths fall through unchanged.
      if (applicationRouteMatches("storage-reserved-fallback", applicationRequest)) {
        // Invalid-request family (KST_STORAGE_REQUEST_INVALID → `correct-storage-request`): an unknown
        // storage POST endpoint is a malformed request, NOT an authz miss — the
        // serve-refusal code (KST_STORAGE_ACCESS_DENIED `check-storage-authorization`) would give a
        // dishonest repair. Keep the hardened 404 no-oracle posture.
        this.#writeStorageResult(
          res,
          storageRefusal(404, "bad-request", "unknown storage endpoint"),
        );
        return;
      }
    }

    let operatorCarrier: "api-key" | "legacy" | null | undefined;
    if (this.#cfg.anonymousPerimeter !== undefined) {
      const operatorMount = this.#operatorMountForPath(requestPath);
      if (operatorMount !== undefined) {
        operatorCarrier = this.#operatorPerimeter(req);
        if (
          operatorCarrier === null &&
          (await this.#refuseAnonymousMount(req, res, requestPath, operatorMount))
        ) {
          return;
        }
      }
    }

    if (applicationRouteMatches("query-ingress", applicationRequest)) {
      const anonymousProfile = this.#cfg.anonymousPerimeter;
      const anonymousRequestId = globalThis.crypto.randomUUID();
      const uniformFailure: AnonymousRefusalCause = Object.freeze({
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN" as const,
        fault: "system" as const,
        repair: Object.freeze({
          id: "report-system-fault" as const,
          params: Object.freeze({
            phase: "route-separation" as const,
            reason: "authorization-denied" as const,
          }),
        }),
      });
      if (anonymousProfile === undefined) {
        this.#reportQueryIngressRefusal(uniformFailure, "profile-absent");
        this.#anonymousResponses.add(res);
        this.#send(res, 403, ANONYMOUS_REFUSAL_ENVELOPE);
        return;
      }

      let pinned: PinnedVersion;
      try {
        pinned = await this.#requestPin(res);
        res.onClosed(() => pinned.release());
      } catch {
        const decision = classifyAnonymousRequest(
          anonymousProfile,
          this.#anonymousRequest(req, requestPath, "query-ingress"),
          { state: "pre-ready" },
        );
        if (!("refuse" in decision)) {
          throw Object.assign(new Error("anonymous query classifier admitted without serving"), {
            code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN" as const,
            fault: "system" as const,
          });
        }
        await this.#refuseAnonymousQuery(
          res,
          requestPath,
          decision.cause,
          "pre-ready",
          anonymousRequestId,
        );
        return;
      }

      const decision = classifyAnonymousRequest(
        anonymousProfile,
        this.#anonymousRequest(req, requestPath, "query-ingress"),
        { state: "active" },
      );
      if ("refuse" in decision) {
        await this.#refuseAnonymousQuery(
          res,
          requestPath,
          decision.cause,
          "classifier-refused",
          anonymousRequestId,
          pinned.v,
        );
        pinned.release();
        return;
      }
      this.#anonymousResponses.add(res);

      if (!isQueryWireJsonContentType(headerOne(req.headers, "content-type"))) {
        pinned.release();
        await this.#refuseAnonymousQuery(
          res,
          requestPath,
          uniformFailure,
          "content-type",
          anonymousRequestId,
          pinned.v,
        );
        return;
      }
      let body: unknown;
      try {
        body = await this.#readArgs(req);
      } catch {
        pinned.release();
        await this.#refuseAnonymousQuery(
          res,
          requestPath,
          uniformFailure,
          "body-unparseable",
          anonymousRequestId,
          pinned.v,
        );
        return;
      }

      // Keep the general attachment-claim roster AND the query wire's exact-key
      // DTO gate. `scope` is deliberately absent from the former and is caught
      // only by the latter; `queryScope` is caught by both.
      //
      // The two report SEPARATELY ((2)). They used to share
      // `body-unparseable` with the genuine JSON parse failure above — three
      // distinct causes in one bucket, named after the one that was not
      // happening. The client's answer is the uniform failure in every arm, so
      // this discriminates for the OPERATOR without discriminating for the
      // caller; the response bytes are unchanged.
      const attachment = rejectAnonymousAttachmentClaims(
        { headers: req.headers, url: req.url, json: body },
        user.assertion,
      );
      if (attachment !== undefined) {
        pinned.release();
        await this.#refuseAnonymousQuery(
          res,
          requestPath,
          uniformFailure,
          "attachment-claim",
          anonymousRequestId,
          pinned.v,
        );
        return;
      }
      const wireRequest = parseQueryWireRequest(body);
      if (wireRequest === undefined) {
        pinned.release();
        await this.#refuseAnonymousQuery(
          res,
          requestPath,
          uniformFailure,
          "dto-shape",
          anonymousRequestId,
          pinned.v,
        );
        return;
      }

      const identity: RequestCtx = Object.freeze({
        tenantId: this.#cfg.tenantId,
        me: user.me,
        requestId: anonymousRequestId,
      });
      const context = await this.#mintAndRecordAnonymousContext(
        res,
        requestPath,
        identity,
        pinned,
        uniformFailure,
      );
      if (context === undefined) {
        pinned.release();
        this.#reportQueryIngressRefusal(uniformFailure, "context-mint-failed");
        return;
      }

      const refreshAttachment: QueryRefreshWirePort =
        this.#cfg.queryRefresh ??
        queryRefreshWirePortForHost(this, pinned.releaseImageId) ??
        Object.freeze({
          lookup: () => undefined,
          scanBinding: async () => undefined,
        });
      const opened = await openQueryWire({
        attachment: refreshAttachment,
        pinned,
        session: context.sessionIncarnation,
        userId: user.me?.id ?? null,
        callerRoles: assertedRolesOf(user.me),
        activationId: this.#anonymousArtifactPins(pinned.artifact)?.activationId ?? "",
        wireRequest,
        response: res,
        diagnosticSink: this.#cfg.anonymousPerimeterDiagnosticSink,
      });
      if (!opened.ok) {
        await this.#refuseAnonymous(res, requestPath, uniformFailure, anonymousRequestId, pinned.v);
        return;
      }
      this.#queryStreams.set(res, opened.controller);
      this.#liveQueryStreams.add(opened.controller);
      void opened.controller.closed.then(() => {
        this.#liveQueryStreams.delete(opened.controller);
      });
      return;
    }

    // Pin-policy mount. Gated
    // `pinPolicyEnabled` (false/absent for direct embedders; 's disposable
    // tenant-group profile supplies true). Flag-off falls through to the general
    // perimeter and behaves exactly as any unknown route: absent-
    // behaving, no mount oracle). Rides the operator perimeter:
    // x-api-key or legacy bearer.
    if (
      this.#cfg.pinPolicyEnabled === true &&
      applicationRouteMatches("pin-policy", applicationRequest)
    ) {
      if ((operatorCarrier ?? this.#operatorPerimeter(req)) === null) {
        this.#send(res, 401, { ok: false, code: "UNAUTHORIZED", fault: "user" });
        return;
      }
      await this.#servePinPolicy(req, res);
      return;
    }

    // RESOLVE FIRST, then require the shared perimeter bearer, so unknown and known
    // paths answer with the same uniform 401 (no route-existence oracle).
    //
    // ── [pin]: resolution order policy → default, platform-only
    // inputs (nothing here reads the request beyond its minted identity).
    // The requestId is minted BEFORE [pin] because deterministic routing hashes
    // it (bucket = blake3(requestId ":" policyRef) mod 100) — every routing
    // decision is re-derivable at audit from the record's requestId + policyRef.
    const requestId = selectedImage?.requestId ?? globalThis.crypto.randomUUID();
    let pinned;
    let requestPin: RequestPin = { source: "default" };
    try {
      ({ pinned, requestPin } = selectedImage ?? (await this.#selectRequestImage(res, requestId)));
    } catch (error) {
      const servingFault = faultOf(error);
      if (servingFault.code === "KST_SERVER_MODULE_UNAVAILABLE") {
        this.#send(res, 503, {
          ok: false,
          code: servingFault.code,
          fault: servingFault.fault,
          message: servingFault.message,
          ...(servingFault.repair === undefined ? {} : { repair: servingFault.repair }),
        });
        return;
      }
      // No active version. Under the named profile, invalid or absent bearer
      // material is anonymous and receives the uniform refusal envelope. The audit
      // record deliberately has no `v`: inventing one would forge serving
      // identity. Profile-absent and valid-bearer behavior remains unchanged.
      if (this.#cfg.anonymousPerimeter !== undefined) {
        if (!this.#authOk(req)) {
          const decision = classifyAnonymousRequest(
            this.#cfg.anonymousPerimeter,
            this.#anonymousRequest(
              req,
              requestPath,
              isServerFunctionPathname(url) && this.#cfg.operationInvocation !== undefined
                ? "operation-ingress"
                : "artifact-route",
            ),
            { state: "pre-ready" },
          );
          if ("refuse" in decision) {
            await this.#refuseAnonymous(
              res,
              requestPath,
              decision.cause,
              requestId,
              undefined,
              isServerFunctionPathname(url) ? SOLID_JSON_ERROR_RESPONSE_HEADERS : undefined,
            );
            return;
          }
        }
      } else if (!this.#authOk(req)) {
        this.#send(res, 401, { ok: false, code: "UNAUTHORIZED", fault: "user" });
        return;
      }
      this.#send(res, 503, {
        ok: false,
        code: "KST_VERSION_NOT_FOUND",
        fault: "system",
        message: "no active version",
      });
      return;
    }

    try {
      let path = requestPath;
      const solidEndpoint = isServerFunctionPathname(url);
      const solidId = solidEndpoint ? solidFunctionId(req) : undefined;
      if (solidId !== undefined) {
        // A call pinned to a preview key that arrives while a save's activation runs waits for it
        // first: on the key its transaction would hold the one-connection database ahead of the
        // save's shape commit, and the save landing refuses it (a read KST_PREVIEW_BLOCKS_DATA_ACCESS
        // `read`, a query KST_SHAPE_CHANGED_DURING_WRITE). When that save committed the preview
        // (`#committedPreviewPin`), the call runs on the saved image; otherwise on the key as before.
        if (
          this.#activationsRunning.size > 0 &&
          this.#provisionalImages.has(pinned.releaseImageId)
        ) {
          const saved = await this.#committedPreviewPin(pinned.releaseImageId);
          if (saved !== undefined) {
            workCount("server-host.preview.call-waited-saved");
            pinned.release();
            pinned = saved;
          }
        }
        let owned = this.#cfg.operationInvocation?.owns(solidId, pinned) === true;
        // A page running the saved image's code calls an entry the applied preview dropped or
        // changed: the page left the preview before the server's abort (a cancel or refusal
        // reverts the page first), or ran the saved record between two previews. It waits for that
        // preview's end, then runs on the image requests pin from there: the saved one after an
        // abort; after a save's commit its reference is stale, as after any save. A call whose
        // page went away ends unanswered.
        while (!owned && this.#savedImageOwns(solidId, pinned)) {
          const image = this.#provisionalImages.get(pinned.releaseImageId)!;
          pinned.release();
          workCount("server-host.preview.saved-call-held");
          let offClosed!: () => void;
          const closed = new Promise<"closed">((resolve) => {
            offClosed = res.onClosed(() => resolve("closed"));
          });
          let woke: "closed" | "stopped" | undefined;
          try {
            woke = await Promise.race([
              image.whenEnded.then(() => undefined),
              this.#stopped,
              closed,
            ]);
            // A save's commit ends the key before its activation flips serving to the image it
            // committed: the call pins once that activation settled.
            while (
              woke === undefined &&
              image.committedTo !== undefined &&
              this.#activationsRunning.size > 0
            )
              woke = await Promise.race([
                Promise.allSettled(this.#activationsRunning).then(() => undefined),
                this.#stopped,
                closed,
              ]);
          } finally {
            offClosed();
          }
          if (woke === "closed") return;
          if (woke === "stopped") {
            // The host stopped meanwhile: the saved code it names serves no more.
            this.#writeNativeSolidInvocationResponse(res, {
              ok: false,
              code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
              fault: "user",
              message:
                "server-operation invocation refused before acceptance: unknown-server-reference",
              repair: {
                id: "use-opaque-operation-ref",
                params: { reason: "unknown-server-reference", path: ["serverReferenceId"] },
              },
            });
            return;
          }
          ({ pinned } = await this.#selectRequestImage(res, requestId));
          owned = this.#cfg.operationInvocation?.owns(solidId, pinned) === true;
        }
        if (owned) {
          await this.#serveNativeSolidInvocation(req, res, pinned, solidId, requestId, user);
          return;
        }
      }
      const resolved = solidEndpoint
        ? unknownRouteReject(
            [],
            "unknown route: the server-function id is not in the admitted native data artifact",
          )
        : resolveRoute(pinned.artifact, path);
      if (this.#cfg.anonymousPerimeter !== undefined && !this.#authOk(req)) {
        const descriptor = this.#anonymousRequest(req, path, "artifact-route");
        const serving: AnonymousServingDescriptor = isReject(resolved)
          ? {
              state: path.startsWith("versions/") ? "inactive" : "not-declared",
            }
          : { state: "active", route: resolved };
        const decision = classifyAnonymousRequest(
          this.#cfg.anonymousPerimeter,
          descriptor,
          serving,
        );
        if ("refuse" in decision) {
          const reason = decision.cause.repair.params.reason;
          await this.#refuseAnonymous(
            res,
            path,
            decision.cause,
            requestId,
            reason === "non-exposed-route" || reason === "operator-route" ? pinned.v : undefined,
          );
          return;
        }
      }
      if (!this.#authOk(req)) {
        // Perimeter rejection: predates the served-request frame → non-diagnostic sentinel.
        // Covers: flag-off everything · unknown path · non-exposed path · pin-ok.
        this.#send(res, 401, { ok: false, code: "UNAUTHORIZED", fault: "user" });
        return;
      }

      if (isReject(resolved)) {
        // Unknown route is rejected before a served-request frame exists — no record.
        // Only perimeter-bearer requests reach here (anonymous already 401'd above).
        this.#send(res, this.#status(resolved.code, resolved.fault), {
          ok: false,
          code: resolved.code,
          fault: resolved.fault,
          message: resolved.message,
          ...(resolved.repair !== undefined ? { repair: resolved.repair } : {}),
        });
        return;
      }
      const route = resolved;
      const args = await this.#readArgs(req);
      // Like malformed JSON: a body that is no transport value (`-0`, a number overflowing to
      // `Infinity`) refuses before a served-request frame exists, so it has no record.
      const untransportable = transportArgsReject(args);
      if (untransportable !== undefined) throw codedRejectError(untransportable);
      const ah = argsHash(args);

      // [args] pre-check for module routes only. NF routes are
      // checked inside the shared runner so there is a single args site
      // for the shared grammar — never a double record on args reject.
      if (route.handler.kind !== "nf") {
        const ac = checkArgs(route, args);
        if ("code" in ac) {
          const runner = applicationTransactionRunnerForHost(this, pinned.releaseImageId);
          if (runner === undefined) {
            throw Object.assign(new Error("application transaction is unavailable"), {
              code: "KST_REQUEST_RECORD_WRITE_FAILED" as const,
              fault: "system" as const,
            });
          }
          await this.#recordReject(
            pinned.v,
            path,
            ah,
            ac.code,
            ac.fault,
            undefined,
            requestId,
            undefined,
            requestPin,
            runner,
          );
          this.#send(res, this.#status(ac.code, ac.fault), {
            ok: false,
            code: ac.code,
            fault: ac.fault,
            message: ac.message,
            ...(ac.repair !== undefined ? { repair: ac.repair } : {}),
          });
          return;
        }
      }

      // The request NowPin is hoisted HERE (once per request): the pin stays request-scoped, shared
      // by the handler `now` the lanes observe.
      // requestId was minted BEFORE [pin] (deterministic pin routing hashes it).
      const nowPin = makeNowPin(this.#cfg.nowSource ?? Date.now);
      const identity: RequestCtx = { tenantId: this.#cfg.tenantId, me: user.me, requestId };

      if (route.handler.kind === "nf") {
        // NF handlers run in the admitted worker generation.
        // Interlock: the DEPLOYMENT entry keeps this
        // off, reverting to the pre-wiring coded 501 (transport sentinel, non-diagnostic).
        if (!this.#rpcShellEnabled) {
          this.#send(res, 501, {
            ok: false,
            code: "NOT_IMPLEMENTED",
            fault: "system",
            message: "NF lane not enabled",
          });
          return;
        }
      }

      if (route.handler.kind === "nf") {
        await this.#serveMutation(
          req,
          res,
          pinned,
          route,
          path,
          args,
          ah,
          identity,
          nowPin,
          requestPin,
        );
        return;
      }

      if (route.handler.kind !== "module") {
        const _exhaustive: never = route.handler;
        void _exhaustive;
        throw Object.assign(new Error("compiled dispatcher received a non-compiled route"), {
          code: "KST_UNCODED_INTERNAL_ERROR" as const,
          fault: "system" as const,
        });
      }

      await this.#serveModule(
        req,
        res,
        pinned,
        route,
        path,
        args,
        ah,
        identity,
        nowPin,
        requestPin,
      );
    } finally {
      pinned.release();
    }
  }

  #queryRefreshIdentityRefusal(
    reason:
      | "query-projection-missing"
      | "query-projection-ambiguous"
      | "query-snapshot-unavailable"
      | "frame-snapshot-head-mismatch",
  ): OperationInvocationFailure {
    return Object.freeze({
      ok: false,
      code: "KST_QUERY_HOST_AUTHORITY_FAILED",
      fault: "system",
      message: `live-query query identity unavailable: ${reason}`,
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({ reason }),
      }),
    });
  }

  #admittedQuerySnapshotTarget(
    pinned: PinnedVersion,
    serverReferenceId: string,
    args: readonly unknown[],
    queryKey?: string,
  ):
    | {
        readonly kind: "refresh";
        readonly versionId: QueryVersionId;
        readonly pins: ArtifactPins;
      }
    | { readonly kind: "not-refresh" }
    | { readonly kind: "missing-projection" }
    | { readonly kind: "refuse"; readonly response: OperationInvocationFailure } {
    const bound = pinned.selected?.nativeSolidDataOperations;
    if (bound === undefined) return Object.freeze({ kind: "not-refresh" });
    let operations;
    try {
      operations = boundNativeSolidDataOperationsOf(bound);
    } catch {
      return Object.freeze({
        kind: "refuse",
        response: this.#queryRefreshIdentityRefusal("query-snapshot-unavailable"),
      });
    }
    if (operations.releaseImageId !== selectedImageIdOf(pinned)) {
      return Object.freeze({
        kind: "refuse",
        response: this.#queryRefreshIdentityRefusal("query-snapshot-unavailable"),
      });
    }
    const references = operations.operations.serverReferences.filter(
      (row) => row.serverReferenceId === serverReferenceId && row.transport === "query",
    );
    if (references.length === 0) return Object.freeze({ kind: "not-refresh" });
    if (references.length !== 1) {
      return Object.freeze({
        kind: "refuse",
        response: this.#queryRefreshIdentityRefusal("query-projection-ambiguous"),
      });
    }
    const reference = references[0]!;
    const pins = this.#anonymousArtifactPins(pinned.artifact) ?? this.#cfg.artifactPins;
    if (pins === undefined) {
      return Object.freeze({
        kind: "refuse",
        response: this.#queryRefreshIdentityRefusal("query-snapshot-unavailable"),
      });
    }
    const queries = operations.operations.queries.filter(
      (row) => row.sourceServerReferenceId === serverReferenceId,
    );
    if (queries.length === 0) return Object.freeze({ kind: "missing-projection" });
    const keyed =
      queryKey === undefined
        ? undefined
        : admittedDirectQueryRecord(pinned, serverReferenceId, args, queryKey);
    // A read with no key is one no live refresh holds (a plain `query`; a live read always sends
    // its key), so no reader attaches its binding: any record of the source reads the same value.
    // Two pages that each declare `query(source, "<own key>")` reach here with two records.
    const selectedQuery = keyed === undefined ? queries[0] : keyed.ok ? keyed.record : undefined;
    if (selectedQuery === undefined) {
      return Object.freeze({
        kind: "refuse",
        response: this.#queryRefreshIdentityRefusal("query-projection-ambiguous"),
      });
    }
    const linkedCandidates = pinned.artifact.routes.filter(
      (route) =>
        route.path === serverRoutePathOf(reference.callableId) && route.handler.kind === "nf",
    );
    const compiledModule = serverModuleOutputPathOf(reference.modulePath);
    const hasCompiledProducer =
      pinned.artifact.serverModules !== undefined &&
      Object.hasOwn(pinned.artifact.serverModules, compiledModule);
    if (linkedCandidates.length + (hasCompiledProducer ? 1 : 0) !== 1) {
      return Object.freeze({
        kind: "refuse",
        response: this.#queryRefreshIdentityRefusal("query-snapshot-unavailable"),
      });
    }
    return Object.freeze({
      kind: "refresh" as const,
      versionId: queryVersionId(selectedQuery.queryVersion),
      pins,
    });
  }

  /**
   * GET of an admitted `transport:"query"` reference with no matching
   * projection always fails closed as `query-projection-missing`, producer or
   * not. GET of a refresh route must also fail closed without a producer
   * (`requireProducer`). Single-flight collection may still use the admitted
   * query invoke when this image has no snapshot assembly.
   */
  async #invokeAdmittedQuerySnapshot(
    pinned: PinnedVersion,
    serverReferenceId: string,
    args: readonly unknown[],
    requestId: string,
    requireProducer = false,
    coverage?: QueryCoverageRequestV1,
    queryKey?: string,
    /**
     * SSR render reads run under the lease's captured session, never the host's current one, and
     * stop with their render: `signal` cancels only this read's snapshot.
     */
    captured?: {
      readonly session: AnonymousSessionIncarnation | undefined;
      readonly me: CtxMe | null;
      readonly signal?: AbortSignal;
    },
    coverageOwners?: ReadonlyMap<string, AnonymousSessionIncarnation>,
    /** The HTTP request's event URL; a render read has none. */
    requestUrl?: string,
  ): Promise<
    | {
        readonly ok: true;
        readonly response: OperationInvocationSuccess;
        readonly bindingHandle?: string;
      }
    | {
        readonly ok: false;
        readonly response: OperationInvocationFailure;
      }
    | undefined
  > {
    const target = this.#admittedQuerySnapshotTarget(pinned, serverReferenceId, args, queryKey);
    if (target.kind === "not-refresh") return undefined;
    if (target.kind === "missing-projection") {
      return {
        ok: false,
        response: this.#queryRefreshIdentityRefusal("query-projection-missing"),
      };
    }
    if (target.kind === "refuse") return { ok: false, response: target.response };
    const producer = querySnapshotProducerForHost(this, pinned.releaseImageId);
    if (producer === undefined) {
      if (!requireProducer) return undefined;
      return {
        ok: false,
        response: this.#queryRefreshIdentityRefusal("query-snapshot-unavailable"),
      };
    }
    const service = this.#cfg.operationInvocation;
    if (service === undefined) {
      return {
        ok: false,
        response: this.#queryRefreshIdentityRefusal("query-snapshot-unavailable"),
      };
    }
    // Keep this admitted request's session even if its bootstrap lease settles
    // while the producer initializes. Explicitly absent captured authority
    // remains absent rather than borrowing the host's current session.
    const session = captured === undefined ? this.anonymousSessionIncarnation() : captured.session;
    try {
      await producer.initialize();
    } catch (error) {
      const trusted = readTrustedApplicationDatabaseError(error);
      if (trusted !== undefined) {
        return {
          ok: false,
          response: Object.freeze({
            ok: false,
            code: trusted.code,
            fault: trusted.fault,
            message: trusted.message,
            ...(trusted.repair === undefined ? {} : { repair: trusted.repair }),
          }),
        };
      }
      throw error;
    }
    const response = await service.invoke(
      {
        serverReferenceId,
        transport: "query",
        args,
      },
      pinned,
      {
        versionId: target.versionId,
        pins: target.pins,
        ...(coverage === undefined ? {} : { coverage }),
        ...(coverageOwners === undefined ? {} : { coverageOwners }),
        session,
        ...(captured?.signal === undefined ? {} : { signal: captured.signal }),
      },
      undefined,
      false,
      undefined,
      requestUrl,
      captured?.me ?? null,
    );
    if (!response.ok) return { ok: false, response };
    if (response.value.outcome.kind !== "succeeded") {
      return { ok: true, response };
    }
    if (response.value.queryBindingHandle === undefined) {
      return {
        ok: false,
        response: this.#queryRefreshIdentityRefusal("query-snapshot-unavailable"),
      };
    }
    return {
      ok: true,
      bindingHandle: response.value.queryBindingHandle,
      response,
    };
  }

  /**
   * Measurement mark (`@karst/crypto/work`) for one committed query snapshot: the HTTP path that
   * ran it, its reference and the read tables its binding depends on. Separates action-response
   * collection from live-triggered GETs per query.
   */
  #markQuerySnapshot(
    path: "get" | "single-flight" | "render",
    pinned: PinnedVersion,
    serverReferenceId: string,
    snapshot: { readonly ok: boolean; readonly bindingHandle?: string } | undefined,
  ): void {
    if (!workObserved() || snapshot?.ok !== true || snapshot.bindingHandle === undefined) return;
    const dependency = querySnapshotProducerForHost(this, pinned.releaseImageId)?.lookup(
      snapshot.bindingHandle,
    )?.dependency;
    workMark("server-host.query-snapshot", {
      path,
      serverReferenceId,
      reads:
        dependency === undefined
          ? "disposed"
          : dependency.kind === "unknown"
            ? "unknown"
            : [...dependency.tables].sort().join(","),
    });
  }

  /**
   * Decode Solid's server-function wire, then hand only the admitted reference
   * and argument tuple to Karst's durable invocation authority.
   */
  async #serveNativeSolidInvocation(
    req: HostRequest,
    res: HostResponse,
    pinned: PinnedVersion,
    serverReferenceId: string,
    requestId: string,
    user: RequestUser,
  ): Promise<void> {
    const { me } = user;
    const service = this.#cfg.operationInvocation;
    if (service === undefined) {
      throw Object.assign(new Error("native invocation service is unavailable"), {
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE" as const,
        fault: "system" as const,
      });
    }

    const anonymousProfile = this.#cfg.anonymousPerimeter;
    const anonymous = anonymousProfile !== undefined && !this.#authOk(req);
    if (anonymous) {
      const decision = classifyAnonymousRequest(
        anonymousProfile,
        this.#anonymousRequest(req, "_server", "operation-ingress"),
        { state: "active" },
      );
      if ("refuse" in decision) {
        await this.#refuseAnonymous(
          res,
          "_server",
          decision.cause,
          requestId,
          pinned.v,
          SOLID_JSON_ERROR_RESPONSE_HEADERS,
        );
        return;
      }
      this.#anonymousResponses.add(res);
    }

    let call: SolidModuleCall;
    try {
      call = await this.#readSolidModuleCall(req);
    } catch (error) {
      if (this.#sendRequestBodySizeError(res, error, SOLID_JSON_ERROR_RESPONSE_HEADERS)) return;
      const fault = faultOf(error);
      this.#send(
        res,
        this.#status(fault.code, fault.fault),
        {
          ok: false,
          code: fault.code,
          fault: fault.fault,
          message: fault.message,
          ...(fault.repair === undefined ? {} : { repair: fault.repair }),
        },
        SOLID_JSON_ERROR_RESPONSE_HEADERS,
      );
      return;
    }
    if (call.id !== serverReferenceId) {
      throw Object.assign(new Error("server-function id changed during decode"), {
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE" as const,
        fault: "system" as const,
      });
    }

    const rawCorrelation = req.headers[INVOCATION_CORRELATION_HEADER];
    const correlation =
      rawCorrelation === undefined ? undefined : decodeInvocationCorrelationHeader(rawCorrelation);
    const rawResolve = req.headers[INVOCATION_CORRELATION_RESOLVE_HEADER];
    if (
      (rawCorrelation !== undefined && correlation === undefined) ||
      (rawResolve !== undefined && rawResolve !== "1") ||
      (req.method !== "POST" && (rawCorrelation !== undefined || rawResolve !== undefined)) ||
      (rawResolve !== undefined && correlation === undefined)
    ) {
      this.#writeNativeSolidInvocationResponse(res, {
        ok: false,
        code: "KST_SERVER_OPERATION_INPUT_REFUSED",
        fault: "user",
        message: "server-operation invocation refused before acceptance: invalid correlation",
        repair: { id: "correct-server-operation-input", params: { reason: "invalid-correlation" } },
      });
      return;
    }
    const rawCoverage = req.headers[QUERY_COVERAGE_HEADER];
    const decodedCoverage =
      rawCoverage === undefined ? undefined : decodeQueryCoverageRequest(rawCoverage);
    if (
      (rawCoverage !== undefined && decodedCoverage?.ok !== true) ||
      (rawCoverage !== undefined && req.method !== "GET")
    ) {
      this.#writeNativeSolidInvocationResponse(res, {
        ok: false,
        code: "KST_SERVER_OPERATION_INPUT_REFUSED",
        fault: "user",
        message: "server-operation invocation refused before acceptance: invalid coverage roster",
        repair: {
          id: "correct-server-operation-input",
          params: { reason: "invalid-coverage-roster" },
        },
      });
      return;
    }
    const directCoverage = decodedCoverage?.ok === true ? decodedCoverage.request : undefined;
    const rawContinuation = req.headers[UI_COVERAGE_CONTINUATION_HEADER];
    const rawCredential = req.headers[UI_COVERAGE_CREDENTIAL_HEADER];
    let mountedContinuationId: string | undefined;
    let coverageOwners: ReadonlyMap<string, AnonymousSessionIncarnation> | undefined;
    if (rawContinuation !== undefined || rawCredential !== undefined) {
      const credential =
        typeof rawCredential === "string" ? Buffer.from(rawCredential, "utf8") : undefined;
      const continuation = decodeUiCoverageContinuationV1(rawContinuation);
      const expected =
        continuation === undefined
          ? undefined
          : Buffer.from(uiCoverageCredentialV1(this.#cfg.authToken, continuation.mountId), "utf8");
      if (
        (req.method !== "GET" && req.method !== "POST") ||
        continuation === undefined ||
        credential === undefined ||
        expected === undefined ||
        !constantTimeEqual(credential, expected)
      ) {
        this.#writeNativeSolidInvocationResponse(res, {
          ok: false,
          code: "KST_SERVER_OPERATION_INPUT_REFUSED",
          fault: "user",
          message: "mounted query coverage continuation refused",
          repair: {
            id: "correct-server-operation-input",
            params: { reason: "invalid-coverage-roster" },
          },
        });
        return;
      }
      coverageOwners = this.#uiFrameDelivery.coverageOwnersFor(
        continuation.mountId,
        pinned.releaseImageId,
        directCoverage?.tokens ?? [],
      );
      if (coverageOwners === undefined) {
        this.#writeNativeSolidInvocationResponse(res, {
          ok: false,
          code: "KST_SERVER_OPERATION_INPUT_REFUSED",
          fault: "user",
          message: "mounted query coverage continuation refused",
          repair: {
            id: "correct-server-operation-input",
            params: { reason: "invalid-coverage-roster" },
          },
        });
        return;
      }
      mountedContinuationId = continuation.mountId;
    }
    const rawQueryKey = req.headers[DIRECT_QUERY_KEY_HEADER];
    if (
      rawQueryKey !== undefined &&
      (req.method !== "GET" ||
        typeof rawQueryKey !== "string" ||
        rawQueryKey.length === 0 ||
        rawQueryKey.length > 12_288)
    ) {
      this.#writeNativeSolidInvocationResponse(res, {
        ok: false,
        code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
        fault: "user",
        message: "managed query key is malformed",
        repair: { id: "use-opaque-query-ref", params: { reason: "query-key-invalid" } },
      });
      return;
    }
    // A key or coverage header on another method was refused above.
    const direct =
      req.method === "GET"
        ? admittedDirectQueryRecord(
            pinned,
            serverReferenceId,
            call.args,
            rawQueryKey as string | undefined,
          )
        : undefined;
    const directKey = direct?.ok === true ? direct.key : undefined;
    if (direct?.ok === false && (directCoverage !== undefined || rawQueryKey !== undefined)) {
      const { reason } = direct;
      this.#writeNativeSolidInvocationResponse(
        res,
        reason === "query-producer-missing"
          ? {
              ok: false,
              code: "KST_QUERY_HOST_AUTHORITY_FAILED",
              fault: "system",
              message: "managed query key matches no admitted producer",
              repair: { id: "report-system-fault", params: { reason } },
            }
          : {
              ok: false,
              code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
              fault: "user",
              message:
                reason === "query-producer-ambiguous"
                  ? "managed query key matches more than one admitted producer"
                  : "managed query arguments do not fit the query's contract",
              repair: { id: "use-opaque-query-ref", params: { reason } },
            },
      );
      return;
    }

    if (anonymous) {
      const rejection = rejectAnonymousAttachmentClaims(
        { headers: req.headers, url: req.url, json: call.args },
        user.assertion,
      );
      if (rejection !== undefined) {
        this.#refuseAnonymousAttachment(res, rejection.refusal, SOLID_JSON_ERROR_RESPONSE_HEADERS);
        return;
      }
      const identity: RequestCtx = Object.freeze({
        tenantId: this.#cfg.tenantId,
        me,
        requestId,
      });
      if (
        !(await this.#mintAndRecordAnonymousContext(
          res,
          "_server",
          identity,
          pinned,
          undefined,
          SOLID_JSON_ERROR_RESPONSE_HEADERS,
        ))
      )
        return;
    }

    const singleFlight = await prepareNativeSingleFlight({
      pinned,
      serverReferenceId,
      request: new Request(call.request.url, {
        method: call.request.method,
        headers:
          call.request.headers === undefined
            ? undefined
            : call.request.headers.map(([name, value]): [string, string] => [name, value]),
      }),
      invokeQuery: async (queryServerReferenceId, args, coverage, queryKey) => {
        const snapshot = await this.#invokeAdmittedQuerySnapshot(
          pinned,
          queryServerReferenceId,
          args,
          requestId,
          false,
          coverage,
          queryKey,
          { session: this.anonymousSessionIncarnation(res), me },
          coverageOwners,
          call.request.url,
        );
        this.#markQuerySnapshot("single-flight", pinned, queryServerReferenceId, snapshot);
        if (snapshot !== undefined) return snapshot.response;
        return service.invoke(
          {
            serverReferenceId: queryServerReferenceId,
            transport: "query",
            args,
          },
          pinned,
          undefined,
          undefined,
          false,
          { session: this.anonymousSessionIncarnation(res) },
          call.request.url,
          me,
        );
      },
    });
    if (singleFlight !== undefined && !singleFlight.ok) {
      this.#writeNativeSolidInvocationResponse(res, singleFlight.response);
      return;
    }

    if (req.method === "GET") {
      const read = (on: PinnedVersion) =>
        this.#invokeAdmittedQuerySnapshot(
          on,
          serverReferenceId,
          call.args,
          requestId,
          true,
          directCoverage,
          directKey,
          { session: this.anonymousSessionIncarnation(res), me },
          coverageOwners,
          call.request.url,
        );
      let answered: PinnedVersion = pinned;
      // A preview's read refused because a save landed first answers from that save's image when
      // the save committed the preview (`#committedPreviewPin`); the page sees no refusal. A GET
      // carries no single-flight reads (`prepareNativeSingleFlight` takes only a POST). One that
      // arrived while the activation ran waited for it before dispatch.
      let saved: PinnedVersion | undefined;
      let snapshot = await read(pinned);
      if (snapshot?.ok === false && snapshot.response.code === "KST_SHAPE_CHANGED_DURING_WRITE")
        saved = await this.#committedPreviewPin(pinned.releaseImageId);
      if (saved !== undefined) {
        workCount("server-host.preview.query-reread-saved");
        answered = saved;
        try {
          snapshot = await read(saved);
        } finally {
          saved.release();
        }
      }
      this.#markQuerySnapshot("get", answered, serverReferenceId, snapshot);
      if (snapshot !== undefined) {
        if (
          singleFlight !== undefined &&
          snapshot.ok &&
          snapshot.response.value.outcome.kind === "succeeded"
        ) {
          this.#writeSingleFlightAnswer(
            res,
            snapshot.response,
            await singleFlight.collect(),
            snapshot.bindingHandle,
            this.#directQueryMetadata(
              directKey,
              serverReferenceId,
              snapshot.response,
              directCoverage,
            ),
          );
          return;
        }
        this.#writeNativeSolidInvocationResponse(
          res,
          snapshot.response,
          undefined,
          snapshot.ok ? snapshot.bindingHandle : undefined,
          snapshot.ok
            ? this.#directQueryMetadata(
                directKey,
                serverReferenceId,
                snapshot.response,
                directCoverage,
              )
            : undefined,
        );
        return;
      }
    }

    const mountedOperation =
      req.method === "POST" && mountedContinuationId !== undefined
        ? this.#uiFrameDelivery.beginMountedOperation(
            mountedContinuationId,
            pinned.releaseImageId,
            correlation?.token,
          )
        : undefined;
    if (mountedOperation?.kind === "refused") {
      this.#writeNativeSolidInvocationResponse(res, {
        ok: false,
        code: "KST_MOUNTED_OPERATION_CONTINUITY_UNAVAILABLE",
        fault: "system",
        message: "mounted operation continuity unavailable",
        repair: { id: "reload-current-release", params: { reason: mountedOperation.reason } },
      });
      return;
    }
    const invocationSession = this.anonymousSessionIncarnation(res);
    let response: OperationInvocationResponse;
    try {
      response = await service.invoke(
        {
          serverReferenceId,
          transport: req.method === "GET" ? "query" : "operation",
          args: call.args,
        },
        pinned,
        undefined,
        correlation,
        rawResolve === "1",
        {
          session: invocationSession,
          ...(mountedOperation?.kind === "begun" && correlation !== undefined
            ? { onAcceptedCorrelation: mountedOperation.accepted }
            : {}),
          ...(req.headers[PARTIAL_PREVIEW_HEADER] === "1" ? { partialPreview: true } : {}),
          ...(req.headers[REQUESTER_HEADER] === "agent" ? { requester: "agent" as const } : {}),
        },
        call.request.url,
        me,
      );
      const durableInvocationId = response.ok
        ? response.value.invocationId
        : "invocationId" in response
          ? response.invocationId
          : undefined;
      if (
        mountedOperation?.kind === "begun" &&
        durableInvocationId !== undefined &&
        !mountedOperation.terminal(
          durableInvocationId,
          response.ok && response.value.outcome.kind === "succeeded",
        )
      ) {
        throw new Error("mounted durable outcome could not be retained");
      }
    } finally {
      if (mountedOperation?.kind === "begun") mountedOperation.release();
    }
    if (singleFlight !== undefined && response.ok && response.value.outcome.kind === "succeeded") {
      this.#writeSingleFlightAnswer(
        res,
        response,
        await singleFlight.collect(response.value.outcome.revalidate),
      );
      return;
    }
    this.#writeNativeSolidInvocationResponse(res, response);
  }

  /**
   * A succeeded single-flight call's answer: its result with the collected flight data, or, when
   * collection failed or its data cannot be sent, its result alone. The call's write has
   * committed, so no read after it may make it look failed; an answer without `X-Single-Flight`
   * makes the client read again, and a failed read then fails on its own read.
   */
  #writeSingleFlightAnswer(
    res: HostResponse,
    response: OperationInvocationSuccess,
    collection: NativeSingleFlightCollection,
    queryBindingHandle?: string,
    directMetadata?: QueryResponseMetadataV3,
  ): void {
    let reason: string;
    if (!collection.ok) reason = collection.reason;
    else {
      let flight: ModuleHttpResponse | undefined;
      try {
        flight = this.#nativeSolidInvocationEnvelope(
          response,
          collection.data,
          queryBindingHandle,
          directMetadata,
          collection.metadata,
        );
      } catch {
        // Left undefined: the result alone is encoded below, as for any direct answer.
      }
      if (flight === undefined) reason = "flight data cannot be encoded";
      else if (this.#anonymousSurfaceRejection(res, flight) !== undefined)
        reason = "flight data refused on the anonymous surface";
      else {
        this.#writeSolidResponse(res, flight);
        return;
      }
    }
    // The read's own failure is in the project log under its invocation; this line ties it to the
    // action whose answer went without flight data. No query key: a key holds the read's arguments.
    console.error(
      JSON.stringify({
        event: "single-flight-collection-failed",
        invocationId: response.value.invocationId,
        reason,
      }),
    );
    this.#writeNativeSolidInvocationResponse(
      res,
      response,
      undefined,
      queryBindingHandle,
      directMetadata,
    );
  }

  /**
   * A module route's or program entry's database use, in one application transaction its first
   * database statement begins: an invocation that never uses the database opens none, and one that
   * waits before its first statement holds no lock meanwhile. `Storage.metadata` reads join that
   * transaction once it began, else take their own. After the invocation returns, its pending
   * storage work settles; then, if the transaction began, `record`'s success record is appended
   * inside it before COMMIT. Otherwise `recorded` is false and the caller records on its own. A
   * throw, a failed record or a failed COMMIT rolls back and rethrows.
   */
  /**
   * An entry's lazily begun application transaction. Under a provisional key every data use refuses
   * KST_PREVIEW_BLOCKS_DATA_ACCESS anyway, so it refuses before `runner.transaction`: no `BEGIN` (on SQLite `BEGIN
   * IMMEDIATE`, a write lock).
   */
  #beginApplication(
    runner: ApplicationTransactionRunner,
    releaseImageId: ReleaseImageId,
  ): (run: (transaction: ApplicationTransaction) => Promise<void>) => Promise<void> {
    return (run) =>
      this.#provisionalImages.has(releaseImageId)
        ? Promise.reject(previewInProgress("transaction"))
        : runner.transaction(run);
  }

  async #lazyApplicationInvocation<R>(
    runner: ApplicationTransactionRunner,
    releaseImageId: ReleaseImageId,
    storageState: Pick<WriteState, "pendingStorage" | "storageTransaction">,
    invoke: (databaseQuery: ModuleDatabaseQueryCall | undefined) => Promise<R>,
    record: (value: R) => ApplicationRequestRecord,
  ): Promise<{ readonly value: R; readonly recorded: boolean }> {
    const transaction = lazyHttpEntryTransaction<ApplicationTransaction>({
      begin: this.#beginApplication(runner, releaseImageId),
      stage: (application) => stagedModuleQueryForHost(this, releaseImageId, application),
      lifetime: invocationDatabaseLifetime,
    });
    storageState.storageTransaction = storageReadsThrough(transaction.read);
    try {
      const value = await invokeApplicationDatabaseWorker(transaction.databaseQuery, invoke);
      // A native module may start async storage work without awaiting it. Its failure is still
      // part of this invocation and must stop the commit.
      await Promise.all(storageState.pendingStorage);
      const recorded = transaction.begun();
      await transaction.commit(async (application) => {
        await application.request.appendSuccess(record(value));
      });
      return { value, recorded };
    } catch (error) {
      await transaction.rollback(error);
      throw error;
    }
  }

  async #serveModule(
    req: HostRequest,
    res: HostResponse,
    pinned: PinnedVersion,
    route: RouteEntry,
    path: string,
    args: unknown,
    ah: string,
    identity: RequestCtx,
    nowPin: NowPin,
    requestPin: RequestPin,
  ): Promise<void> {
    // Before any record: a request that names no URL is refused, not recorded as a handler fault.
    const event = moduleRequestEvent(req, this.#cfg.authToken);
    const applicationRunner = applicationTransactionRunnerForHost(this, pinned.releaseImageId);
    if (applicationRunner === undefined) {
      throw Object.assign(new Error("application transaction is unavailable"), {
        code: "KST_DATABASE_ADAPTER_MISSING" as const,
        fault: "system" as const,
      });
    }
    // `identity` (with the materialized `ctx.me`) and the request `nowPin` are built
    // ONCE in `#handle` and threaded in — the pin stays request-scoped.

    // Per-request allocation meter. Native module routes run in the
    // worker, not the interp, so their alloc hook is not wired here (that is the
    // interp slot); the meter still stamps the honest per-request
    // `wallMs` ops axis on the record, and its budgeted hook is the enforced
    // ceiling the interp lane consumes.
    const meter = new RequestMeter(this.#cfg.budgets);

    // Track whether the handler performed a write: the [write] stage records the
    // request INSIDE its own transaction, so a mutating request must NOT be
    // recorded a second time here.
    const writeState: WriteState = {
      wrote: false,
      txn: undefined,
      error: undefined,
      pin: requestPin,
      pendingStorage: [],
    };

    // Whatever `now` was sampled so far (if any) must be RECORDED,
    // on every downstream record site (read-only, write-path, handler-abort).
    writeState.pins = pinsOf(nowPin);

    this.#entitiesFor(pinned);
    const ctxRoot = this.#buildCtx(identity, pinned, writeState, nowPin);
    const ctx = narrowCtx(ctxRoot, storageNarrowEnvelope(route.envelope), {
      capabilityImports: route.capabilityImports ?? [],
    });

    let value: unknown;
    let recordedInApplicationTransaction = false;
    try {
      const handler = route.handler;
      if (handler.kind !== "module") return;
      const invocationArgs = moduleInvocationArguments(route, args);
      const importsDatabase = routeUsesDatabase(route, pinned.artifact.serverTableEntities);
      // Every entity a `writes` edge names, every selected table under `db.*`, prepared eagerly.
      let insertPreparation: ModuleInsertPreparation | undefined;
      if (importsDatabase && routeMayWriteDatabase(route, pinned.artifact.serverTableEntities)) {
        const writeEntities = routeShapeEntities(route, pinned.artifact.serverTableEntities);
        if (writeEntities.length > 0) {
          insertPreparation = createModuleInsertPreparation({
            mutationId: identity.requestId,
            entities: entityDeclarationsNamed(pinned.artifact, writeEntities),
            serverTableEntities: pinned.artifact.serverTableEntities,
          });
        }
      }
      const invoke = (databaseQuery: ModuleDatabaseQueryCall | undefined) =>
        this.#modules.invoke(pinned.releaseImageId, handler.id, invocationArgs, {
          event,
          capabilityCall: moduleCapabilityCall(ctx, {
            version: pinned.v,
            route,
            ...applicationModuleDatabaseAuthorityForHost(this, pinned.releaseImageId),
            ...(insertPreparation === undefined ? {} : { insertPreparation }),
            databaseQuery,
          }),
          ...moduleCurrentUserOption(route, identity.me),
          ...this.#invocationAccessOption(identity.me),
          requestId: identity.requestId,
          ...(insertPreparation === undefined ? {} : { insertPreparation }),
        });
      if (importsDatabase) {
        ({ value, recorded: recordedInApplicationTransaction } =
          await this.#lazyApplicationInvocation(
            applicationRunner,
            pinned.releaseImageId,
            writeState,
            invoke,
            () => ({
              requestId: identity.requestId,
              tenantId: this.#cfg.tenantId,
              route: path,
              v: pinned.v,
              meters: meter.meters,
              outcome: "ok",
              argsHash: ah,
              pin: requestPin,
              ...(writeState.pins === undefined ? {} : { pins: writeState.pins }),
            }),
          ));
      } else {
        value = await invokeApplicationDatabaseWorker(undefined, invoke);
        // Native module routes are the async-capable storage path. Await even
        // promises the body started and discarded so signing/ledger work cannot
        // escape the request.
        await Promise.all(writeState.pendingStorage);
      }
    } catch (err) {
      const f = faultOf(err);
      // A write that rejected inside the [write] stage already rolled back its
      // transaction; the rejection record must be appended OUTSIDE it (record.ts).
      // The residue frame has an identity — correlate the record with it.
      await this.#recordReject(
        pinned.v,
        path,
        ah,
        f.code,
        f.fault,
        meter.meters,
        identity.requestId,
        writeState.pins,
        requestPin,
        applicationRunner,
      );
      this.#send(res, this.#status(f.code, f.fault), {
        ok: false,
        code: f.code,
        fault: f.fault,
        message: f.message,
        ...(f.repair !== undefined ? { repair: f.repair } : {}),
      });
      return;
    }

    if (!writeState.wrote && !recordedInApplicationTransaction) {
      // Read-only request: record it on its own, outside any data transaction,
      // carrying the request's identity (record ⇄ request correlation, like the
      // write path's in-transaction record).
      await this.#record(
        pinned.v,
        path,
        ah,
        "ok",
        undefined,
        meter.meters,
        identity.requestId,
        writeState.pins,
        requestPin,
        applicationRunner,
      );
    }
    this.#send(res, 200, { ok: true, value: value ?? null });
  }

  /**
   * The NF mutation [handler] lane (HTTP arm).
   * Thin transport adapter over {@link runMutationServe}: writeDrain
   * resolves the pinned image's cached application writer; recordSink appends
   * via `#recordSink`.
   * The runner owns args→authz→ctx→invoke→drain|record; this method only maps
   * {@link ServeOutcome} to `#send` / `#status` and does NOT re-record.
   */
  async #serveMutation(
    req: HostRequest,
    res: HostResponse,
    pinned: PinnedVersion,
    route: RouteEntry,
    _path: string,
    args: unknown,
    ah: string,
    identity: RequestCtx,
    nowPin: NowPin,
    requestPin: RequestPin,
  ): Promise<void> {
    if (route.handler.kind !== "nf") return;
    // Before any record, as in `#serveModule`: a request that names no URL is refused.
    const eventUrl = moduleRequestUrl(req, this.#cfg.authToken);
    // `identity` (with the materialized `ctx.me`) and the request `nowPin` are built
    // ONCE in `#handle` and threaded in — the pin stays request-scoped.
    // Request `_path` remains on the signature for dispatch symmetry with residue/auth; the
    // runner uses route.path (single grammar) and the request's `ah`.
    const meter = new RequestMeter(this.#cfg.budgets);

    // Per-version map from the same artifact the route table rode (the
    // request pin): an in-flight v1 request keeps v1's entities after a v2 swap.
    const entities = this.#entitiesFor(pinned);

    const applicationRunner = applicationTransactionRunnerForHost(this, pinned.releaseImageId);
    const applicationWriteStage = applicationWriteStageForHost(this, pinned.releaseImageId);
    const invokeLinkedWith =
      (executeAuthorized: ModuleDatabaseQueryCall | undefined) =>
      async (
        handler: Extract<RouteEntry["handler"], { readonly kind: "nf" }>,
        invokeArgs: readonly unknown[],
        ctx: unknown,
        invokeNowMs: number,
        requestId: string,
        invokeMe: RequestCtx["me"],
      ): Promise<unknown> =>
        invokeApplicationDatabaseWorker(executeAuthorized, (databaseQuery) =>
          this.#modules.invokeLinked(pinned.releaseImageId, handler.id, invokeArgs, {
            event: { url: eventUrl, method: "POST" },
            capabilityCall: moduleCapabilityCall(ctx, {
              version: pinned.v,
              route,
              ...applicationModuleDatabaseAuthorityForHost(this, pinned.releaseImageId),
              databaseQuery,
            }),
            ...moduleCurrentUserOption(route, invokeMe),
            ...this.#invocationAccessOption(invokeMe),
            nowMs: invokeNowMs,
            requestId,
          }),
        );
    const outcome = await runMutationServe(route, identity, args, pinned, {
      argsHash: ah,
      // Authored packet DML never falls back to a detached query callback.
      invokeLinked: invokeLinkedWith(undefined),
      meter,
      fetchRow:
        this.#cfg.authzFetchRow ?? this.#applicationFetchRow(pinned) ?? DEFAULT_AUTHZ_FETCH_ROW,
      entities,
      // Preferred WriteDrain arity: client closed over by the adapter (no bare pg).
      writeDrain: async (ops, rec) => {
        const writeStage = applicationWriteStageForHost(this, pinned.releaseImageId);
        if (writeStage === undefined) {
          throw Object.assign(new Error("application database writer is unavailable"), {
            code: "KST_REQUEST_RECORD_WRITE_FAILED" as const,
            fault: "system" as const,
          });
        }
        await writeStage.write(ops, rec);
      },
      applicationWork: async (work) => {
        const runner = applicationRunner;
        const writeStage = applicationWriteStage;
        if (runner === undefined || writeStage === undefined) {
          throw Object.assign(new Error("application database transaction is unavailable"), {
            code: "KST_REQUEST_RECORD_WRITE_FAILED" as const,
            fault: "system" as const,
          });
        }
        return runner.transaction(async (transaction) => {
          let invokeLinked = invokeLinkedWith(undefined);
          if (routeUsesDatabase(route, pinned.artifact.serverTableEntities)) {
            const executeAuthorized = stagedModuleQueryForHost(
              this,
              pinned.releaseImageId,
              transaction,
            );
            if (executeAuthorized === undefined) {
              throw Object.assign(
                new Error("application database packet authority is unavailable"),
                { code: "KST_DATABASE_ADAPTER_MISSING" as const, fault: "system" as const },
              );
            }
            invokeLinked = invokeLinkedWith(executeAuthorized);
          }
          return work({
            invokeLinked,
            writeDrain: async (ops, rec) => {
              await writeStage.writeIn(transaction, writeStage.prepare(ops, rec));
            },
          });
        });
      },
      recordSink: async (rec) => {
        try {
          if (applicationRunner === undefined) {
            throw new Error("application database transaction is unavailable");
          }
          await applicationRunner.transaction((transaction) => transaction.request.append(rec));
        } catch {
          throw Object.assign(new Error("request-record write failed"), {
            code: "KST_REQUEST_RECORD_WRITE_FAILED" as const,
            fault: "system" as const,
          });
        }
      },
      nowPin,
      mutationId: identity.requestId,
      pin: requestPin,
    });

    // Map ServeOutcome → wire. Runner already recorded (or drained in-txn).
    if (outcome.kind === "ok") {
      this.#send(res, 200, { ok: true, value: outcome.value ?? null });
      return;
    }
    this.#send(res, this.#status(outcome.code, outcome.fault), {
      ok: false,
      code: outcome.code,
      fault: outcome.fault,
      message: outcome.message,
      // Preserve `details.repair` from the ServeOutcome
      // repair rides both wires, so an agent gets the same guidance on either lane.
      ...(outcome.repair !== undefined ? { repair: outcome.repair } : {}),
      ...(outcome.thrown !== undefined ? { thrown: outcome.thrown } : {}),
    });
  }

  /**
   * Build the injected capability root. Native compiled Drizzle is dispatched
   * through `moduleCapabilityCall` / `db.query` and is not an ambient field.
   * Extra `ctxCaps` (e.g. a drain gate) merge onto the root.
   */
  #buildCtx(
    identity: RequestCtx,
    pinned: StorageRuleImage,
    writeState: WriteState,
    nowPin: NowPin,
  ): Record<string, unknown> {
    const storage =
      this.#cfg.storageEnabled === true
        ? this.#storageCapability(
            pinned,
            identity,
            nowPin,
            writeState,
            this.#hostAccessContext(identity.me),
          )
        : undefined;
    // `ctxCaps` is a test/config extension seam, never authority to replace or
    // synthesize production storage. In particular, flag-off keeps storage absent.
    const extraCaps = Object.fromEntries(
      Object.entries(this.#cfg.ctxCaps ?? {}).filter(([key]) => key !== "storage" && key !== "db"),
    );
    return {
      tenantId: identity.tenantId,
      me: identity.me,
      requestId: identity.requestId,
      env: {},
      ...extraCaps,
      ...(storage === undefined ? {} : { storage }),
    };
  }

  /**
   * `Storage` of one operation-lane invocation, narrowed to the route exactly as `#serveModule`
   * narrows: its roster, then its effect envelope. A mint signs and writes nothing, so a retried
   * attempt mints anew and the rolled-back attempt's token, which reached nobody, lapses at `exp`.
   */
  #invocationStorage(
    input: Parameters<NonNullable<RuntimeServing["storageFor"]>>[0],
  ): RuntimeInvocationStorage | undefined {
    if (this.#cfg.storageEnabled !== true) return undefined;
    const state: Pick<WriteState, "pendingStorage" | "pins" | "storageTransaction"> = {
      pendingStorage: [],
      ...(input.reads === undefined ? {} : { storageTransaction: boundStorageReads(input.reads) }),
    };
    const storage = this.#storageCapability(
      input.image,
      { tenantId: this.#cfg.tenantId },
      input.nowPin,
      state,
      this.#hostAccessContext(input.me),
    );
    const { storage: capability } = narrowCtx(
      {
        storage: input.query
          ? {
              ...storage,
              grantUpload: () => Promise.reject(new StorageGrantPolicyError("query")),
            }
          : storage,
      },
      storageNarrowEnvelope(input.route.envelope),
      { capabilityImports: input.route.capabilityImports ?? [] },
    );
    return Object.freeze({ capability, pins: () => state.pins });
  }

  /**
   * The rules a read the host makes itself runs under: `"off"` with auth disabled. A `me` no assertion
   * verified reads as signed out.
   */
  #hostAccessContext(me: CtxMe | null): AccessContext {
    if (this.#verifyUserAssertion === undefined) return "off";
    return { caller: invocationAccessOf(me)?.caller ?? null };
  }

  /**
   * `metadata` refuses as an unknown object when references exist and the caller can read none. A blob
   * with no reference answers, because a fresh upload has none and its uploader needs the answer.
   *
   * FILE / COMMENT (docs/guides/security-finding-triage.md): so a holder of a pending object's hash reads
   * its size and type with no grant. Chokepoint: this `metadata`, which could require the object's grant.
   * The hash is 256 bits, its holder has the bytes or was given it, and no named transition depends on
   * closing this.
   */
  #storageCapability(
    image: StorageRuleImage,
    identity: { readonly tenantId: string },
    nowPin: NowPin,
    writeState: Pick<WriteState, "pendingStorage" | "pins" | "storageTransaction">,
    access: AccessContext,
  ): Record<string, unknown> {
    // A server preview's image: a query reads through its preview snapshot, other code refuses.
    const preview = this.#provisionalImages.has(image.releaseImageId);
    return {
      metadata: (ref: unknown, system: boolean) => {
        // Inside an application transaction the ledger reads join it; a call
        // without one reads the project database the serve lane also reads.
        const transaction = writeState.storageTransaction;
        const operation = storageMetadataFromLookup(ref, async (hash) => {
          // No transaction under a preview: not a query, and its ledger read is project data.
          if (preview && transaction === undefined) throw previewInProgress("read");
          const row = await (transaction?.storage.lookupObject(hash) ??
            selectObjectByHash(this.#storageReadTransaction(), hash));
          if (row === null || system || access === "off") return row;
          const refs = await (transaction?.storage.lookupRefs(hash) ??
            selectRefsByHash(this.#storageReadTransaction(), hash));
          const readable =
            refs.length === 0 ||
            (await defaultMembraneAllows(
              refs,
              this.#cfg.storageCanReadReferencingRow ??
                ((entity, rowId) =>
                  this.#storageCanReadReferencingRow(entity, rowId, access, image, transaction)),
            ));
          return readable ? row : null;
        });
        writeState.pendingStorage.push(operation);
        return operation;
      },
      grantUpload: (policyArgument: unknown): Promise<string> => {
        // Serialize concurrent calls in invocation order. Signing is async, so
        // appending on completion alone could reorder the durable grant tape. A refusal
        // of an earlier call belongs to that call; this one still runs.
        const prior = writeState.pendingStorage.at(-1);
        const operation = (async (): Promise<string> => {
          try {
            await Promise.allSettled([prior]);
            if (preview) throw previewUploadRefused();
            const quota = this.#cfg.storageQuota;
            const auth = this.#cfg.storageSigning;
            const newJti = this.#cfg.storageNewJti;
            if (quota === undefined || auth === undefined || newJti === undefined) {
              throw storageDiagnostic("KST_STORAGE_PROVIDER_INCONSISTENT", "system");
            }
            const policy = uploadGrantPolicy(policyArgument, quota);
            const nowMs = nowPin.pinNow();
            return mintStorageUploadGrant({
              tenantId: identity.tenantId,
              principal: null,
              policy,
              quota,
              nowMs,
              jti: newJti(),
              rows: await auth.store.allJwks(),
              secret: auth.secret,
              recordGrant: (token) => {
                writeState.pins = withGrantPin(writeState.pins, nowPin, token);
              },
            });
          } catch (error) {
            if (
              typeof error === "object" &&
              error !== null &&
              typeof (error as { code?: unknown }).code === "string"
            ) {
              throw error;
            }
            throw storageDiagnostic("KST_STORAGE_PROVIDER_INCONSISTENT", "system");
          }
        })();
        writeState.pendingStorage.push(operation);
        return operation;
      },
    };
  }

  /**
   * Append a non-write-path request record (reads and rejects; a write's record
   * rides inside the [write] transaction instead). `requestId` correlates the
   * record with the served request's identity when one exists (the residue frame's
   * `RequestCtx.requestId`); rejects that predate an identity mint a fresh one.
   *
   * A failed append is KST_REQUEST_RECORD_WRITE_FAILED (system) — the every-served-request-is-recorded
   * invariant is broken. The minted error carries a GENERIC message: raw substrate
   * error text never reaches the response body (it stays on the caught object,
   * server-side only).
   */
  async #record(
    v: string,
    route: string,
    ah: string,
    outcome: RequestRecord["outcome"],
    substrateTxn: SubstrateTxn | undefined,
    meters: Meters = ZERO_METERS,
    requestId: string = globalThis.crypto.randomUUID(),
    pins?: RequestRecord["pins"],
    pin: RequestPin = { source: "default" },
    applicationRunner?: ApplicationTransactionRunner,
  ): Promise<void> {
    if (applicationRunner === undefined) {
      throw Object.assign(new Error("request-record store is unavailable"), {
        code: "KST_REQUEST_RECORD_WRITE_FAILED" as const,
        fault: "system" as const,
      });
    }
    const applicationRecord: ApplicationRequestRecord = {
      requestId,
      tenantId: this.#cfg.tenantId,
      route,
      v,
      meters,
      outcome,
      argsHash: ah,
      // Pin provenance: resolved at [pin] and threaded here; rejects that
      // predate a [pin] resolution stay default-pinned.
      pin,
      ...(pins !== undefined ? { pins } : {}),
    };
    try {
      if (substrateTxn !== undefined) {
        throw Object.assign(new Error("application request identity must be derived"), {
          code: "KST_REQUEST_RECORD_WRITE_FAILED" as const,
          fault: "system" as const,
        });
      }
      await applicationRunner.transaction((transaction) =>
        transaction.request.append(applicationRecord),
      );
    } catch {
      throw Object.assign(new Error("request-record write failed"), {
        code: "KST_REQUEST_RECORD_WRITE_FAILED" as const,
        fault: "system" as const,
      });
    }
  }

  async #recordReject(
    v: string,
    route: string,
    ah: string,
    code: string,
    fault: "user" | "system",
    meters: Meters = ZERO_METERS,
    requestId?: string,
    pins?: RequestRecord["pins"],
    pin?: RequestPin,
    applicationRunner?: ApplicationTransactionRunner,
  ): Promise<void> {
    // Outcome-token grammar is the SAME predicate the [handler] lane uses
    // (`isAbortOutcome`): a code in `INTERP_FAULT` (interpreter fault codes) records `{aborted}`
    // REGARDLESS of the stage that tripped it. A capability denial (KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS), or a shape reject
    // (the shape-validation codes) stays `{rejected}`; a system fault stays `{aborted}`. This
    // is record grammar ONLY — the transport body is untouched.
    const outcome: RequestRecord["outcome"] = isAbortOutcome(code, fault)
      ? { aborted: code }
      : { rejected: code };
    await this.#record(
      v,
      route,
      ah,
      outcome,
      undefined,
      meters,
      requestId,
      pins,
      pin,
      applicationRunner,
    );
  }

  /**
   * The `platform/pin-policy` mount body.
   * The caller already ran the platform perimeter. Policy-before-traffic, in
   * order: admit (all-or-nothing, KST_PIN_POLICY_INVALID) → publish (content-addressed) →
   * transactional {@link applyPinPolicy} (members materialize while the OPERATOR
   * waits — never on the tenant path; KST_PIN_SET_FULL width refusal) → eager per-version
   * cache prep → pointer swap. Every refusal is coded and state-preserving: the
   * previously applied policy keeps routing untouched. `{clear: true}` drops the
   * pointer FIRST (requests resolve default from that instant), then releases
   * every hold through the same transactional door so idle members retire.
   */
  async #servePinPolicy(req: HostRequest, res: HostResponse): Promise<void> {
    let body: unknown;
    try {
      body = await this.#readArgs(req);
    } catch (err) {
      if (this.#sendRequestBodySizeError(res, err)) return;
      const f = faultOf(err);
      this.#send(res, this.#status(f.code, f.fault), {
        ok: false,
        code: f.code,
        fault: f.fault,
        message: f.message,
      });
      return;
    }

    if (typeof body === "object" && body !== null && (body as { clear?: unknown }).clear === true) {
      this.#appliedPolicy = null;
      await this.applyPinPolicy([]);
      this.#send(res, 200, { ok: true, value: { cleared: true } });
      return;
    }

    const raw =
      typeof body === "object" && body !== null ? (body as { policy?: unknown }).policy : undefined;
    const failures = await admitPinPolicy(raw, { resolver: this.#resolver, canPin: this.#canPin });
    if (failures.length > 0) {
      // First failure wins the wire; the typed-repair half carries the
      // closed detail token (+ offending v) — codes never prose (sanitize posture).
      const f = failures[0]!;
      this.#send(res, this.#status(f.code, f.fault), {
        ok: false,
        code: f.code,
        fault: f.fault,
        message: `pin policy refused: ${f.detail}`,
        repair: {
          id: "fix-pin-policy",
          params: { detail: f.detail, ...(f.v !== undefined ? { v: f.v } : {}) },
        },
      });
      return;
    }

    const policy = parsePinPolicy(raw);
    if (policy === null) {
      // Unreachable post-admission (admit parses first); fail closed regardless.
      this.#send(res, 400, {
        ok: false,
        code: "KST_PIN_POLICY_INVALID",
        fault: "system",
        message: "pin policy refused: malformed-shape",
      });
      return;
    }
    const ref = await this.#store.publishPinPolicy(this.#cfg.tenantId, policy);
    const members = [...policy.pins.map((p) => p.v), ...(policy.holds ?? [])];
    try {
      await this.applyPinPolicy(members);
    } catch (err) {
      const f = faultOf(err);
      this.#send(res, this.#status(f.code, f.fault), {
        ok: false,
        code: f.code,
        fault: f.fault,
        message: f.message,
      });
      return;
    }
    // Cache preparation is part of each candidate's materialize() transaction,
    // before ServingState commits the new policy selection.
    this.#appliedPolicy = { policy, ref };
    this.#send(res, 200, { ok: true, value: { policyRef: ref, applied: members } });
  }

  #prepVersionCaches(pinned: PinnedVersion): void {
    this.#entitiesFor(pinned);
  }

  /** Entity map for the pinned version — converted once from
   *  `artifact.entities` and cached for the version's lifetime. */
  #entitiesFor(pinned: PinnedVersion): ReadonlyMap<string, EntityStatement> {
    let m = this.#entityMaps.get(pinned.releaseImageId);
    if (m === undefined) {
      m = entityMapFromArtifact(pinned.artifact);
      this.#entityMaps.set(pinned.releaseImageId, m);
    }
    return m;
  }

  // ── transport helpers ────────────────────────────────────────────────────────

  /**
   * Operator perimeter. Returns which carrier authenticated the
   * request:
   *   - `"api-key"` — `x-api-key` header constant-time-equals `cfg.authToken`
   *   - `"legacy"`  — `Authorization: Bearer <authToken>` (existing deployments)
   *   - `null`      — neither matched
   * When both are present and valid, api-key wins.
   */
  #operatorPerimeter(req: HostRequest): "api-key" | "legacy" | null {
    const want = Buffer.from(this.#cfg.authToken, "utf8");
    const rawKey = req.headers["x-api-key"];
    const keyHdr = Array.isArray(rawKey) ? rawKey[0] : rawKey;
    if (keyHdr !== undefined && keyHdr !== "") {
      const got = Buffer.from(keyHdr, "utf8");
      if (constantTimeEqual(got, want)) return "api-key";
      // Wrong api-key is a hard fail even if a legacy bearer is also present —
      // the operator secret was attempted and rejected.
      return null;
    }
    if (this.#authOk(req)) return "legacy";
    return null;
  }

  #authOk(req: HostRequest): boolean {
    const raw = req.headers.authorization;
    const header = Array.isArray(raw) ? raw[0] : raw;
    const m = /^Bearer (.+)$/.exec(header ?? "");
    if (m === null) return false;
    const got = Buffer.from(m[1]!, "utf8");
    const want = Buffer.from(this.#cfg.authToken, "utf8");
    return constantTimeEqual(got, want);
  }

  #routePath(url: string | undefined): string {
    const p = (url ?? "/").split("?")[0]!;
    return p.startsWith("/") ? p.slice(1) : p;
  }

  /**
   * Match only mounted operator routes, using roster paths and their real enable
   * flags. Collapsing redundant slashes and `.` segments is record truthfulness
   * only: the original request path remains on the record and the wire stays the uniform refusal.
   */
  #operatorMountForPath(path: string): "pin-policy" | undefined {
    const canonical = path
      .split("/")
      .filter((segment) => segment !== "" && segment !== ".")
      .join("/");
    if (this.#cfg.pinPolicyEnabled === true && canonical === PIN_POLICY_ROUTE_PATH) {
      return "pin-policy";
    }
    return undefined;
  }

  #anonymousRequest(
    req: HostRequest,
    path: string,
    mount: PlatformMount,
  ): AnonymousRequestDescriptor {
    return {
      method: req.method ?? "",
      path,
      headers: req.headers,
      mount,
    };
  }

  /**
   * The artifact-owned program/activation coordinate of the active operation/query declarations.
   * Absence is handed to mintQueryScope as an absent source; no coordinate is reconstructed from
   * a version or tenant spelling.
   */
  #anonymousArtifactPins(artifact: VersionArtifact): ArtifactPins | undefined {
    return (artifact.serverOperations ?? []).length === 0 ? undefined : operationPinsOf(artifact);
  }

  async #mintAndRecordAnonymousContext(
    res: HostResponse,
    route: string,
    request: RequestCtx,
    pinned: { readonly v: string; readonly artifact: VersionArtifact },
    uniformFailure?: AnonymousRefusalCause,
    responseHeaders?: Readonly<Record<string, string>>,
  ): Promise<AnonymousRequestContext | undefined> {
    const refuseFault = async (
      refusal: QueryScopeHostFault | AnonymousContextMintRefusal,
    ): Promise<undefined> => {
      if (uniformFailure === undefined) {
        this.#sendAnonymousContextFault(res, refusal, responseHeaders);
      } else {
        await this.#refuseAnonymous(
          res,
          route,
          uniformFailure,
          request.requestId,
          pinned.v,
          responseHeaders,
        );
      }
      return undefined;
    };
    const session = this.anonymousSessionIncarnation(res);
    const scope = mintQueryScope(request, this.#anonymousArtifactPins(pinned.artifact), session);
    if (!scope.ok) {
      if (scope.refusal.code !== "KST_QUERY_HOST_AUTHORITY_FAILED") {
        throw Object.assign(new Error("query-scope mint returned a client refusal"), {
          code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN" as const,
          fault: "system" as const,
        });
      }
      return refuseFault(scope.refusal);
    }

    const minted = mintAnonymousContext(
      this.#cfg.anonymousPerimeter,
      session === undefined
        ? undefined
        : {
            versionId: pinned.v,
            sessionIncarnation: session,
            queryScope: scope.scope,
          },
      request.requestId,
      request.me,
    );
    if ("refusal" in minted) {
      return refuseFault(minted.refusal);
    }

    const sink = this.#cfg.anonymousPerimeterRecordSink;
    if (sink !== undefined) {
      const record: AnonymousPerimeterContextRecord = Object.freeze({
        requestId: request.requestId,
        tenantId: this.#cfg.tenantId,
        route,
        v: pinned.v,
        context: minted.context,
      });
      try {
        await sink(record);
      } catch {
        return refuseFault(
          Object.freeze({
            code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN" as const,
            fault: "system" as const,
            message: "anonymous request context could not be minted" as const,
            repair: Object.freeze({
              id: "report-system-fault" as const,
              params: Object.freeze({
                phase: "context-mint" as const,
                reason: "context-record-failed" as const,
              }),
            }),
          }),
        );
      }
    }
    return minted.context;
  }

  #sendAnonymousContextFault(
    res: HostResponse,
    refusal: QueryScopeHostFault | AnonymousContextMintRefusal,
    headers?: Readonly<Record<string, string>>,
  ): void {
    this.#anonymousResponses.add(res);
    this.#send(
      res,
      this.#status(refusal.code, refusal.fault),
      {
        ok: false,
        code: refusal.code,
        fault: refusal.fault,
        message: refusal.message,
        repair: refusal.repair,
      },
      headers,
    );
  }

  async #recordAnonymousRefusal(
    route: string,
    cause: AnonymousRefusalCause,
    requestId: string = globalThis.crypto.randomUUID(),
    v?: string,
  ): Promise<void> {
    const sink = this.#cfg.anonymousPerimeterRecordSink;
    if (sink === undefined) return;
    try {
      await sink(
        Object.freeze({
          requestId,
          tenantId: this.#cfg.tenantId,
          route,
          ...(v === undefined ? {} : { v }),
          cause,
        }),
      );
    } catch {
      throw Object.assign(new Error("anonymous perimeter record write failed"), {
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN" as const,
        fault: "system" as const,
        repair: {
          id: "report-system-fault" as const,
          params: {
            phase: "route-separation" as const,
            reason: "record-sink-failed" as const,
          },
        },
      });
    }
  }

  #reportQueryIngressRefusal(
    cause: AnonymousRefusalCause,
    discriminator: QueryWireIngressRefusalDiscriminator,
  ): void {
    reportQueryWireIngressRefusal(
      this.#cfg.anonymousPerimeterDiagnosticSink,
      cause.code,
      discriminator,
    );
  }

  async #refuseAnonymousQuery(
    res: HostResponse,
    route: string,
    cause: AnonymousRefusalCause,
    discriminator: QueryWireIngressRefusalDiscriminator,
    requestId?: string,
    v?: string,
  ): Promise<void> {
    this.#reportQueryIngressRefusal(cause, discriminator);
    await this.#refuseAnonymous(res, route, cause, requestId, v);
  }

  async #refuseAnonymous(
    res: HostResponse,
    route: string,
    cause: AnonymousRefusalCause,
    requestId?: string,
    v?: string,
    headers?: Readonly<Record<string, string>>,
  ): Promise<void> {
    this.#anonymousResponses.add(res);
    try {
      await this.#recordAnonymousRefusal(route, cause, requestId, v);
    } catch {
      // The record sink cannot be allowed to create a seventh public outcome.
      // Emit only a frozen stable-coded diagnostic internally; no request or
      // sink material crosses this boundary.
      const diagnostic = Object.freeze({
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN" as const,
        fault: "system" as const,
        message: "anonymous perimeter refusal record sink failed" as const,
        repair: Object.freeze({
          id: "report-system-fault" as const,
          params: Object.freeze({
            phase: "route-separation" as const,
            reason: "record-sink-failed" as const,
          }),
        }),
      });
      try {
        this.#cfg.anonymousPerimeterDiagnosticSink?.(diagnostic);
      } catch {
        // Diagnostic reporting is best-effort after the durable sink already
        // failed. The fixed fallback contains neither request nor sink detail.
        console.error(
          "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN: anonymous perimeter refusal record sink failed",
        );
      }
      if (this.#cfg.anonymousPerimeterDiagnosticSink === undefined) {
        console.error(
          "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN: anonymous perimeter refusal record sink failed",
        );
      }
    }
    this.#send(res, 403, ANONYMOUS_REFUSAL_ENVELOPE, headers);
  }

  #refuseAnonymousAttachment(
    res: HostResponse,
    refusal: AnonymousAttachmentRefusal,
    headers?: Readonly<Record<string, string>>,
  ): void {
    this.#anonymousResponses.add(res);
    this.#send(
      res,
      this.#status(refusal.code, refusal.fault),
      {
        ok: false,
        code: refusal.code,
        fault: refusal.fault,
        message: refusal.message,
        repair: refusal.repair,
      },
      headers,
    );
  }

  async #refuseAnonymousMount(
    req: HostRequest,
    res: HostResponse,
    path: string,
    mount: PlatformMount,
  ): Promise<boolean> {
    const profile = this.#cfg.anonymousPerimeter;
    if (profile === undefined) return false;
    const decision = classifyAnonymousRequest(profile, this.#anonymousRequest(req, path, mount), {
      state: "active",
      authorization: "denied",
    });
    if (!("refuse" in decision)) {
      throw Object.assign(new Error("anonymous mount perimeter did not produce a refusal"), {
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN" as const,
        fault: "system" as const,
      });
    }
    await this.#refuseAnonymous(res, path, decision.cause);
    return true;
  }

  // ── storage lane ──────────────────────────────────

  /** Private adapter from the concrete host Pool to storage's SQL read facet. */
  #storageReadTransaction(): StorageTxn {
    if (this.#cfg.storageReadClient !== undefined) return this.#cfg.storageReadClient;
    const sink = this.#recordSink;
    if (sink === undefined) {
      throw new Error("storage adapter: no host pool");
    }
    return Object.freeze({
      query: async (text: string, values: readonly unknown[] = []) => {
        const result = await sink.query(text, [...values]);
        return { rows: result.rows as Array<Record<string, unknown>> };
      },
    });
  }

  /**
   * Build injected storage-lane deps with a once-per-request pinned clock.
   * No ambient authority: provider, keys, quota, clock, membrane all from
   * HostConfig / record sink.
   */
  #storageDeps(nowPin: NowPin, me: CtxMe | null): StorageLaneDeps {
    const quota = this.#cfg.storageQuota;
    if (quota === undefined) {
      throw new Error("storageDeps: storageQuota required when storageEnabled");
    }
    const auth = this.#cfg.storageSigning;
    if (auth === undefined) {
      throw new Error("storageDeps: signing material required when storageEnabled");
    }
    const provider: StorageProvider =
      this.#cfg.storageProvider ??
      new PgByteaStorageProvider({ client: this.#storageReadTransaction() });
    const lookupObject = (hash: ContentHash): Promise<StorageObjectRow | null> =>
      selectObjectByHash(this.#storageReadTransaction(), hash);
    const getBytes =
      this.#cfg.storageGetBytes ??
      (async (hash: ContentHash): Promise<Uint8Array | null> => {
        const got = await provider.get(hash);
        return got?.bytes ?? null;
      });
    // Storage is no stricter than the data its files belong to: the referencing row's read rule
    // decides, and a collection with no `access` passes.
    const membraneAllows =
      this.#cfg.storageMembraneAllows ??
      (async (hash: ContentHash): Promise<boolean> => {
        const access = this.#hostAccessContext(me);
        const canRead =
          this.#cfg.storageCanReadReferencingRow ??
          ((entity: string, rowId: string) =>
            this.#storageCanReadReferencingRow(entity, rowId, access));
        const refs = await selectRefsByHash(this.#storageReadTransaction(), hash);
        return defaultMembraneAllows(refs, canRead);
      });
    return {
      tenantId: this.#cfg.tenantId,
      quota,
      // Pinned once per request via nowPin — no `?? Date.now` fallback.
      nowMs: () => nowPin.pinNow(),
      allJwks: () => auth.store.allJwks(),
      coordinator: new StorageTransactionCoordinator(this.#cfg.storageDatabase!),
      provider,
      lookupObject,
      getBytes,
      membraneAllowsRead: membraneAllows,
    };
  }

  /** Pin the injected clock once per storage request. */
  #storageNowPin(): NowPin {
    const src = this.#cfg.nowSource;
    if (src === undefined) {
      throw new Error("storageNowPin: nowSource required when storageEnabled");
    }
    return makeNowPin(src);
  }

  async #serveStorage(
    req: HostRequest,
    res: HostResponse,
    hash: ContentHash,
    me: CtxMe | null,
  ): Promise<void> {
    // Catch at the storage boundary so throws never hit generic #fail
    // (content-type only). Handlers also catch; this covers deps/me setup.
    try {
      const nowPin = this.#storageNowPin();
      const result = await handleStorageServeHash(
        {
          method: req.method ?? "GET",
          hash,
          grantToken: extractGrantToken(req.headers),
          rangeHeader: headerOne(req.headers, "range"),
          ifNoneMatch: headerOne(req.headers, "if-none-match"),
        },
        this.#storageDeps(nowPin, me),
      );
      if (
        me === null &&
        (result.status === 401 || result.status === 403) &&
        (await this.#refuseAnonymousMount(req, res, this.#routePath(req.url), "storage"))
      ) {
        return;
      }
      this.#writeStorageResult(res, result);
    } catch {
      this.#writeStorageResult(res, storageSystemFailure());
    }
  }

  async #serveStorageUpload(req: HostRequest, res: HostResponse, me: CtxMe | null): Promise<void> {
    try {
      const nowPin = this.#storageNowPin();
      const result = await handleStorageUpload(
        {
          req,
          grantToken: extractGrantToken(req.headers),
          declaredType: headerOne(req.headers, "content-type"),
          clientSha256: headerOne(req.headers, "x-karst-content-sha256"),
          filename: decodeStorageFilename(headerOne(req.headers, "x-karst-filename")),
        },
        this.#storageDeps(nowPin, me),
      );
      if (
        // A 401/403 after the upload handler has evaluated the carrier means
        // there is neither an admitted grant nor a materialized principal.
        me === null &&
        (result.status === 401 || result.status === 403) &&
        (await this.#refuseAnonymousMount(req, res, this.#routePath(req.url), "storage"))
      ) {
        return;
      }
      this.#writeStorageResult(res, result);
    } catch {
      this.#writeStorageResult(res, storageSystemFailure());
    }
  }

  /** Write a storage-lane result. Binary path never goes through `#send`/faultOf. */
  #writeStorageResult(res: HostResponse, result: StorageLaneResult): void {
    if (result.kind === "binary") {
      // Binary 200/206/304/416 already carry full hardening from buildServeHeaders.
      res.respond(result.status, result.headers, result.body);
      return;
    }
    // JSON — do NOT force the diagnostic envelope; reason bodies are the storage refusal shape.
    // Every storage JSON response (success + refusal) gets hardening headers.
    const body: StorageJsonBody = result.body;
    const json = JSON.stringify(body);
    res.respond(
      result.status,
      {
        ...STORAGE_HARDENING_HEADERS,
        ...result.headers,
        "content-type": "application/json",
      },
      json,
    );
  }

  /**
   * Whether a referencing row is a live declared entity's and passes its read rule. `image` is the
   * image whose rule decides, the current one by default; `transaction`, when the call has one, holds the
   * read, so a reference it just wrote counts.
   */
  async #storageCanReadReferencingRow(
    entity: string,
    rowId: string,
    access: AccessContext,
    image?: StorageRuleImage,
    transaction?: ApplicationStorageReads,
  ): Promise<boolean> {
    let pinned: PinnedVersion | undefined;
    try {
      const rules = image ?? (pinned = this.#serving.pin());
      // A stored ref names the saved entity; under a preview the candidate may rename it, and its
      // snapshot's `readable` maps the name the same way.
      const declared =
        this.#provisionalImages.get(rules.releaseImageId)?.database?.storageEntity(entity) ??
        entity;
      if (!(rules.artifact.entities ?? []).some((entry) => entry.name === declared)) return false;
      const read = (current: ApplicationStorageReads) =>
        current.project.readable(entity, rowId, access);
      if (transaction !== undefined) return await read(transaction);
      const runner = applicationTransactionRunnerForHost(this, rules.releaseImageId);
      return runner !== undefined && (await runner.transaction(read));
    } catch {
      return false;
    } finally {
      pinned?.release();
    }
  }

  /** Authorization row read through the pinned image's application transaction. */
  #applicationFetchRow(
    pinned: PinnedVersion,
  ): ((entity: string, id: string) => Promise<Record<string, unknown> | null>) | undefined {
    const runner = applicationTransactionRunnerForHost(this, pinned.releaseImageId);
    if (runner === undefined) return undefined;
    return async (entity, id) =>
      (await runner.transaction((transaction) => transaction.project.selectById(entity, id))) ??
      null;
  }

  /**
   * Map a preview URL to the artifact asset key. `/` → `index.html`;
   * `/assets/...` → path without leading slash (exact-match key, e.g. `assets/app.mjs`).
   */
  #previewAssetKey(url: string): string {
    if (url === "/") return "index.html";
    return url.startsWith("/") ? url.slice(1) : url;
  }

  async #serveAnonymousAsset(
    req: HostRequest,
    res: HostResponse,
    path: string,
    user: RequestUser,
  ): Promise<void> {
    const profile = this.#cfg.anonymousPerimeter;
    if (profile === undefined) return;
    const request = this.#anonymousRequest(req, path, "asset");
    const assetPath = path === "" ? "index.html" : path;

    let pinned: { v: string; artifact: VersionArtifact; release(): void } | undefined;
    try {
      pinned = this.#serving.pin();
    } catch {
      const decision = classifyAnonymousRequest(profile, request, {
        state: "pre-ready",
      });
      if (!("refuse" in decision)) {
        throw Object.assign(new Error("anonymous asset classifier admitted without serving"), {
          code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN" as const,
          fault: "system" as const,
        });
      }
      await this.#refuseAnonymous(res, path, decision.cause);
      return;
    }

    try {
      const entry = this.#findAsset(pinned.artifact, assetPath);
      const decision = classifyAnonymousRequest(profile, request, {
        state: "active",
        assetDeclared: entry !== undefined,
      });
      if ("refuse" in decision) {
        // A missing asset has no serving identity of its own. The perimeter
        // record therefore leaves `v` absent even though classification pinned
        // an active artifact to make the decision.
        await this.#refuseAnonymous(res, path, decision.cause);
        return;
      }
      if (entry === undefined) {
        throw new Error("anonymous asset classifier admitted an absent asset");
      }
      const rejection = rejectAnonymousAttachmentClaims(
        { headers: req.headers, url: req.url },
        user.assertion,
      );
      if (rejection !== undefined) {
        this.#refuseAnonymousAttachment(res, rejection.refusal);
        return;
      }
      this.#writeAnonymousAsset(res, entry);
    } finally {
      pinned.release();
    }
  }

  /**
   * Serve a preview asset. GET/HEAD hits return the decoded bytes with
   * nosniff + no-store (+ strict CSP on text/html). Misses, no active version, and
   * non-GET/HEAD methods on the asset paths answer 404 KST_PREVIEW_ASSET_NOT_FOUND.
   */
  async #servePreviewAsset(req: HostRequest, res: HostResponse, url: string): Promise<void> {
    const assetPath = this.#previewAssetKey(url);
    const method = req.method ?? "";
    if (method !== "GET" && method !== "HEAD") {
      this.#sendPreviewMiss(res, assetPath);
      return;
    }

    let pinned;
    try {
      pinned = this.#serving.pin();
    } catch {
      this.#sendPreviewMiss(res, assetPath);
      return;
    }

    try {
      const entry = this.#findAsset(pinned.artifact, assetPath);
      if (entry === undefined) {
        this.#sendPreviewMiss(res, assetPath);
        return;
      }
      await this.#writeAsset(res, entry, method === "HEAD");
    } finally {
      pinned.release();
    }
  }

  #findAsset(artifact: VersionArtifact, path: string): AssetEntry | undefined {
    const assets = artifact.assets;
    if (assets === undefined) return undefined;
    for (const a of assets) {
      if (a.path === path) return a;
    }
    return undefined;
  }

  #sendPreviewMiss(res: HostResponse, path: string): void {
    this.#send(res, 404, {
      ok: false,
      code: "KST_PREVIEW_ASSET_NOT_FOUND",
      fault: "system",
      message: `preview asset not found: ${path}`,
      repair: { id: "fix-asset-path", params: { path } },
    });
  }

  async #writeAsset(res: HostResponse, entry: AssetEntry, headOnly: boolean): Promise<void> {
    const body = Buffer.from(entry.bytesBase64, "base64");
    const clientPath = isClientModuleAssetPath(entry.path);
    // immutable is only legal when this URL is the hash of these bytes, and
    // lane URLs are ES modules — not HTML. Admission bound the bytes to `contentId`.
    if (clientPath) {
      if (
        !isClientModuleUrlOf(`/${entry.path}`, entry.contentId) ||
        entry.contentType !== "text/javascript"
      ) {
        this.#sendPreviewMiss(res, entry.path);
        return;
      }
    }
    const headers: Record<string, string> = {
      "content-type": entry.contentType,
      "content-length": String(body.length),
      "x-content-type-options": "nosniff",
      "cache-control": clientPath ? CLIENT_MODULE_CACHE_CONTROL : "no-store",
    };
    if (entry.contentType === "text/html") {
      headers["content-security-policy"] = PREVIEW_HTML_CSP;
    }
    res.respond(200, headers, headOnly ? null : body);
  }

  #writeAnonymousAsset(res: HostResponse, entry: AssetEntry): void {
    const body = Buffer.from(entry.bytesBase64, "base64");
    const headers: Record<string, string> = {
      "content-type": entry.contentType,
      "content-length": String(body.length),
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    };
    if (entry.contentType === "text/html") {
      headers["content-security-policy"] = PREVIEW_HTML_CSP;
    }
    const rejection =
      scanAnonymousSurface({ bytes: body, field: "asset-body" }) ??
      scanAnonymousSurface({ headers });
    if (rejection !== undefined) {
      this.#writeAnonymousSecretRefusal(res, rejection.refusal);
      return;
    }
    res.respond(200, headers, body);
  }

  async #readArgs(req: HostRequest): Promise<unknown> {
    try {
      return await readJsonBody(req);
    } catch (error) {
      if (isJsonBodyTooLargeError(error)) throw error;
      throw codedRejectError(
        invalidArgsReject(
          ["body: malformed JSON"],
          "KST_SERVER_ARGUMENTS_INVALID: malformed JSON request body",
        ),
      );
    }
  }

  async #readSolidModuleCall(req: HostRequest): Promise<SolidModuleCall> {
    const id = solidFunctionId(req);
    if (id === undefined) {
      throw codedRejectError(
        unknownRouteReject(
          [],
          "KST_SERVER_OPERATION_ROUTE_NOT_FOUND: server-function id is absent",
        ),
      );
    }
    const event = moduleRequestEvent(req, this.#cfg.authToken);
    const method = event.method.toUpperCase();
    const codec = req.headers[TRANSPORT_CODEC_HEADER];
    if (Array.isArray(codec) || (codec !== undefined && codec !== TRANSPORT_CODEC_REVISION)) {
      throw codedRejectError(
        invalidArgsReject(
          ["codec: unsupported transport codec"],
          "KST_SERVER_ARGUMENTS_INVALID: server-function transport codec is not admitted",
        ),
      );
    }
    const decodeArgs = (encoded: string): readonly unknown[] => {
      const parsed = decodeTransportTupleJson(encoded, codec);
      if (!parsed.ok) {
        throw codedRejectError(
          invalidArgsReject(
            [`args: ${parsed.failure.reason}`],
            "KST_SERVER_ARGUMENTS_INVALID: malformed server-function args",
          ),
        );
      }
      return parsed.value as readonly unknown[];
    };
    const encodedLeading = new URL(event.url).searchParams.get("args");
    let args: readonly unknown[] = [];
    if (encodedLeading !== null) {
      args = decodeArgs(encodedLeading);
    }
    let body: Uint8Array | undefined;
    if (method !== "GET") {
      const formatHeader = req.headers["x-server-function-format"];
      const format = Array.isArray(formatHeader) ? formatHeader[0] : formatHeader;
      if (format !== undefined && format !== "2" && format !== "3" && format !== "8") {
        throw codedRejectError(
          invalidArgsReject(
            ["format: expected 2, 3, or 8"],
            "KST_SERVER_ARGUMENTS_INVALID: server-function argument format is not admitted",
          ),
        );
      }
      if (format === "8") {
        body = await readBodyBytes(req);
        let encoded: string;
        try {
          encoded = new TextDecoder("utf-8", { fatal: true }).decode(body);
        } catch {
          throw codedRejectError(
            invalidArgsReject(
              ["args: malformed UTF-8"],
              "KST_SERVER_ARGUMENTS_INVALID: malformed server-function args",
            ),
          );
        }
        args = decodeArgs(encoded);
      } else if (format === "2" || format === "3") {
        body = await readBodyBytes(req);
        const request = new Request(event.url, {
          method: "POST",
          headers: event.headers.map(([name, value]): [string, string] => [name, value]),
          body: body.buffer.slice(
            body.byteOffset,
            body.byteOffset + body.byteLength,
          ) as ArrayBuffer,
        });
        const native =
          format === "2"
            ? await request.formData()
            : new URLSearchParams(new TextDecoder("utf-8", { fatal: true }).decode(body));
        args = Object.freeze([...args, native]);
      } else if (
        req.headers["transfer-encoding"] !== undefined ||
        (req.headers["content-length"] !== undefined && req.headers["content-length"] !== "0")
      ) {
        throw codedRejectError(
          invalidArgsReject(
            ["body: missing admitted format"],
            "KST_SERVER_ARGUMENTS_INVALID: server-function body has no admitted format",
          ),
        );
      }
    }
    const headers = event.headers?.filter(
      ([name]) =>
        name.toLowerCase() !== "content-length" && name.toLowerCase() !== "transfer-encoding",
    );
    return {
      id,
      args,
      request: {
        ...event,
        ...(headers === undefined ? {} : { headers }),
        ...(body === undefined ? {} : { body }),
      },
    };
  }

  /**
   * The single HTTP serializer for the shared body-size diagnostic. Local
   * #readArgs consumers call this before applying their own malformed-body
   * adapter; the outer request boundary uses it too.
   */
  #sendRequestBodySizeError(
    res: HostResponse,
    error: unknown,
    headers?: Readonly<Record<string, string>>,
  ): boolean {
    if (!isJsonBodyTooLargeError(error)) return false;
    this.#send(
      res,
      this.#status(error.code, error.fault),
      {
        ok: false,
        code: error.code,
        fault: error.fault,
        message: error.message,
        repair: error.repair,
      },
      headers,
    );
    return true;
  }

  /**
   * (code, fault) → HTTP status. Codes ride the body; the status is a
   * transport convenience, mapped as:
   *   KST_REQUEST_BODY_TOO_LARGE body ceiling → 413 · KST_SERVER_OPERATION_ROUTE_NOT_FOUND unknown route → 404 · KST_SERVER_ARGUMENTS_INVALID args
   *   reject → 400 · KST_PIN_POLICY_INVALID/KST_PIN_SET_FULL operator input → 400 · KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS capability denied → 403 · KST_SERVER_DEADLINE_EXCEEDED
   *   residue deadline → 504 · KST_UNIQUE_FIELD_CONFLICT/KST_REFERENCE_CONSTRAINT_VIOLATED/KST_WRITE_TARGET_STALE write conflict → 409
   *   · else user → 400, system → 500.
   *   (The perimeter 401, the failed assertion's 401 and the interp 501 interlock are sent
   *   directly, not via this map.)
   */
  #status(code: string, fault: string): number {
    switch (code) {
      case "KST_PREVIEW_ASSET_NOT_FOUND":
      case "KST_SERVER_OPERATION_ROUTE_NOT_FOUND":
        return 404;
      case "KST_REQUEST_BODY_TOO_LARGE":
      case "KST_HTTP_BODY_TOO_LARGE":
        return 413;
      case "KST_HTTP_ROUTE_NOT_FOUND":
        return 404;
      case "KST_HTTP_RESPONSE_MISSING":
      case "KST_CAPABILITY_USED_AFTER_RETURN":
      case "KST_HTTP_STREAM_FAILED":
      case "KST_REQUEST_TRANSACTION_ABORTED":
        return 500;
      case "KST_HTTP_HANDLER_SUPERSEDED":
        return 503;
      case "KST_SERVER_ARGUMENTS_INVALID":
      case "KST_PIN_POLICY_INVALID":
      case "KST_PIN_SET_FULL":
        return 400;
      case "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS":
        return 403;
      case "KST_SERVER_DEADLINE_EXCEEDED":
        return 504;
      case "KST_UNIQUE_FIELD_CONFLICT":
      case "KST_REFERENCE_CONSTRAINT_VIOLATED":
      case "KST_WRITE_TARGET_STALE":
        return 409;
      default:
        return fault === "user" ? 400 : 500;
    }
  }

  #send(
    res: HostResponse,
    status: number,
    body: ResponseBody,
    headers?: Readonly<Record<string, string>>,
  ): void {
    // The uniform `content-type` is always set; a caller header never overrides it (spread
    // AFTER so an accidental clash can't drop it).
    //
    // System-fault wire hygiene (FIX 4): KST_DATABASE_EXECUTION_FAILED and other system-fault diagnostics keep
    // detailed messages server-side; only a generic constant crosses the wire.
    // User-fault messages (validation text) are left intact.
    const wireBody = wireSystemFaultMessage(body);
    this.#writeJson(res, status, wireBody, headers);
  }

  #writeJson(
    res: HostResponse,
    status: number,
    body: unknown,
    headers?: Readonly<Record<string, string>>,
  ): void {
    const json = JSON.stringify(body);
    const wireHeaders = {
      ...headers,
      "content-type": "application/json",
    };
    if (this.#anonymousResponses.has(res)) {
      const rejection =
        scanAnonymousSurface({
          bytes: Buffer.from(json),
          field: "diagnostic-payload",
        }) ?? scanAnonymousSurface({ headers: wireHeaders });
      if (rejection !== undefined) {
        this.#writeAnonymousSecretRefusal(res, rejection.refusal);
        return;
      }
    }
    res.respond(status, wireHeaders, json);
  }

  /**
   * HTTP-entry dispatch on the selected image. A project without
   * a route directory has no table and continues. With one, a request continues only to what the
   * ladder can serve: a page navigation (the document fallback) or a POST that names an artifact
   * route; every other miss is the coded 404, `method` when the path has entries. A request that
   * continues hands its image selection, and with it the pin, to the ladder.
   *
   * An entry pattern that also matches an artifact route path (`/<module>/<export>`, for example a
   * root `/*all` handler) serves that path. Artifact routes are operator surfaces: the anonymous
   * perimeter refuses them (`non-exposed-route`). A request the project gateway forwarded (it carries the gateway's
   * public-origin carrier) never continues to them: its `authorization` is the application's, so
   * an unmatched POST is the coded 404. The carrier's credential is verified where the origin is
   * used; a forged carrier only loses its sender the artifact routes. The shadowing therefore
   * reaches only an operator-bearer call made directly to the host, which no product client issues.
   */
  async #dispatchHttpEntry(
    req: HostRequest,
    res: HostResponse,
    pathname: string,
    requestPath: string,
    me: CtxMe | null,
  ): Promise<
    | { readonly served: true }
    | { readonly served: false; readonly selection?: RequestImageSelection }
  > {
    let selection: RequestImageSelection;
    try {
      selection = await this.#selectRequestImage(res, globalThis.crypto.randomUUID());
    } catch {
      // Without a servable image the ladder answers, coded, as it does today.
      return { served: false };
    }
    const { pinned } = selection;
    const method = req.method ?? "";
    const table = pinned.artifact.httpEntries;
    const matched = table === undefined ? undefined : matchHttpEntry(table, pathname, method);
    const gatewayForwarded =
      req.headers[HTTP_ENTRY_PUBLIC_ORIGIN_HEADER] !== undefined ||
      req.headers[HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER] !== undefined;
    if (
      matched === undefined ||
      (matched.kind !== "entry" && isDocumentNavigation(method, req.headers)) ||
      (matched.kind === "none" &&
        method === "POST" &&
        !gatewayForwarded &&
        !isReject(resolveRoute(pinned.artifact, requestPath)))
    ) {
      // The ladder owns the pin from here; a ladder arm that answers first releases it on close.
      res.onClosed(() => pinned.release());
      return { served: false, selection };
    }
    try {
      const perimeter = this.#cfg.anonymousPerimeter;
      if (perimeter === undefined) {
        // A host without the anonymous perimeter serves no end-user surface: its application
        // requests require the operator bearer, which an HTTP entry never reads. Production
        // refuses a native ingress composed without the perimeter at start (KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN
        // `ingress-without-profile`); a matched entry refuses the same way per request.
        if (matched.kind === "entry") {
          this.#send(res, 503, {
            ok: false,
            code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
            fault: "system",
            message: "HTTP entries require the anonymous perimeter",
            repair: {
              id: "report-system-fault",
              params: { phase: "route-separation", reason: "ingress-without-profile" },
            },
          });
          return { served: true };
        }
      } else {
        const decision = classifyAnonymousRequest(
          perimeter,
          this.#anonymousRequest(req, requestPath, "http-entry"),
          { state: "active" },
        );
        if ("refuse" in decision) {
          await this.#refuseAnonymous(res, requestPath, decision.cause, undefined, pinned.v);
          return { served: true };
        }
        this.#anonymousResponses.add(res);
      }
      if (matched.kind !== "entry") {
        const missing = httpRouteNotFound(
          method,
          pathname,
          matched.kind === "method" ? "method" : "no-route",
        );
        this.#send(res, 404, {
          ok: false,
          code: missing.code,
          fault: missing.fault,
          message: missing.message,
          repair: missing.repair,
        });
        return { served: true };
      }
      // The request holds its image pin until its body settled: a promotion
      // sends new requests to the successor while this response continues on its own image.
      const tracked = { cancel: () => undefined as void };
      const served = this.#serveHttpEntry(
        req,
        res,
        pinned,
        matched.entry,
        matched.params,
        tracked,
        me,
      );
      this.#httpEntryRequests.set(served, tracked);
      try {
        await served;
      } finally {
        this.#httpEntryRequests.delete(served);
      }
      return { served: true };
    } finally {
      pinned.release();
    }
  }

  /**
   * One HTTP entry invocation, as the request's verified user or none. Its database transaction begins at the
   * handler's first statement and commits when the handler returns, before the response head is
   * published; a failure before then rolls it back and answers coded. An immediate entry
   * (`binding.commit`) instead commits each collection operation as it ends, so a failure answers
   * coded and earlier writes stay. The transaction ends with
   * the commit; a streamed body then continues on the pinned image, and this resolves once it
   * settled. `tracked.cancel` stops that body (host shutdown).
   */
  async #serveHttpEntry(
    req: HostRequest,
    res: HostResponse,
    pinned: PinnedVersion,
    entry: HttpEntryV1,
    params: Readonly<Record<string, string>>,
    tracked: { cancel: () => void },
    me: CtxMe | null,
  ): Promise<void> {
    const method = req.method ?? "";
    const route = httpEntryRoute(entry);
    const serverTableEntities = pinned.artifact.serverTableEntities;
    let transaction: HttpEntryTransaction | undefined;
    let response: ModuleHttpEntryResponse | undefined;
    let stream:
      | { readonly body: ModuleHttpBody; readonly scanner: HttpEntrySecretScanner }
      | undefined;
    try {
      // A page shown a partial component preview marks its writes: a handler that may write
      // refuses before its body is read or a transaction begins.
      if (
        req.headers[PARTIAL_PREVIEW_HEADER] === "1" &&
        method !== "GET" &&
        method !== "HEAD" &&
        !routeWritesNothing(route, pinned.artifact)
      ) {
        this.#send(res, 400, {
          ok: false,
          code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
          fault: "user",
          message: MSG_DATA_KST_PREVIEW_BLOCKS_DATA_ACCESS,
          repair: { id: "retry-after", params: { reason: "preview-in-progress", use: "write" } },
        });
        return;
      }
      // Behind the project gateway the handler sees the public origin the client requested.
      const publicOrigin = httpEntryPublicOrigin(req.headers, this.#cfg.authToken);
      const internalOrigin = requestEventOrigin(req.headers.host);
      const url = `${publicOrigin ?? internalOrigin}${req.url}`;
      const body =
        method === "GET" || method === "HEAD"
          ? undefined
          : await readBoundedBody(req, MAX_JSON_BODY_BYTES, () =>
              httpBodyTooLarge(MAX_JSON_BODY_BYTES),
            );
      let insertPreparation: ModuleInsertPreparation | undefined;
      const usesDatabase = routeUsesDatabase(route, serverTableEntities);
      if (usesDatabase && routeMayWriteDatabase(route, serverTableEntities)) {
        const entities = routeShapeEntities(route, serverTableEntities);
        if (entities.length > 0) {
          insertPreparation = createModuleInsertPreparation({
            mutationId: globalThis.crypto.randomUUID(),
            entities: entityDeclarationsNamed(pinned.artifact, entities),
            serverTableEntities,
          });
        }
      }
      if (usesDatabase) {
        const runner = applicationTransactionRunnerForHost(this, pinned.releaseImageId);
        if (runner === undefined) {
          throw Object.assign(
            new Error(
              "KST_DATABASE_ADAPTER_MISSING: application database transaction is unavailable",
            ),
            {
              code: "KST_DATABASE_ADAPTER_MISSING" as const,
              fault: "system" as const,
            },
          );
        }
        const open =
          entry.binding.commit === "autocommit"
            ? immediateHttpEntryTransaction<ApplicationTransaction>
            : lazyHttpEntryTransaction<ApplicationTransaction>;
        transaction = open({
          begin: this.#beginApplication(runner, pinned.releaseImageId),
          stage: (application) =>
            stagedModuleQueryForHost(this, pinned.releaseImageId, application),
          lifetime: () => httpCapabilityLifetime(entry),
        });
      }
      // The request identity, and no ambient ctx beyond the injected capabilities.
      const ctx = Object.freeze({ me });
      response = await invokeApplicationDatabaseWorker(
        transaction?.databaseQuery,
        (databaseQuery) =>
          this.#modules.invokeHttpEntry(
            pinned.releaseImageId,
            {
              entryId: entry.entryId,
              method: entry.method,
              path: entry.path,
              file: entry.file,
              export: entry.export,
              params,
              ...(entry.binding.commit === "autocommit" ? { immediate: true as const } : {}),
              request: {
                url,
                method,
                headers: httpEntryRequestHeaders(
                  req.headers,
                  publicOrigin === undefined ? undefined : { publicOrigin, internalOrigin },
                ),
                ...(body === undefined ? {} : { body }),
              },
            },
            {
              // A client that leaves before the head aborts the handler's `request.signal`.
              requestSignal: req.signal,
              capabilityCall: moduleCapabilityCall(ctx, {
                version: pinned.v,
                route,
                ...applicationModuleDatabaseAuthorityForHost(this, pinned.releaseImageId),
                ...(insertPreparation === undefined ? {} : { insertPreparation }),
                databaseQuery,
              }),
              ...(insertPreparation === undefined ? {} : { insertPreparation }),
              ...moduleCurrentUserOption(route, me),
              ...this.#invocationAccessOption(me),
            },
          ),
        {
          aborted: () => httpRequestTransactionAborted(method, entry),
          ...(entry.binding.commit === "autocommit" ? { statementsCommitAlone: true } : {}),
        },
      );
      // The anonymous secret scan reads the head and the bytes that crossed with it before the
      // commit: a refused head of a whole-handler entry commits nothing, and an immediate entry's
      // writes stay. Later chunks are scanned as they pass.
      const scanner = httpEntrySecretScanner();
      const rejection = scanner.head(response.headers, response.body.head);
      if (rejection !== undefined) {
        response.body.cancel();
        await transaction?.rollback(rejection);
        this.#writeAnonymousSecretRefusal(res, rejection.refusal);
        return;
      }
      await transaction?.commit();
      // A GET handler that returned `undefined` in a route file that is also a page falls through
      // to that page after its transaction settled; the project gateway
      // serves the document. Any other declined GET is upstream's empty 404.
      if (response.declined === true && entry.page === true) {
        response.body.cancel();
        const fallThrough = httpRouteNotFound(method, new URL(url).pathname, "page");
        this.#send(
          res,
          404,
          {
            ok: false,
            code: fallThrough.code,
            fault: fallThrough.fault,
            message: fallThrough.message,
            repair: fallThrough.repair,
          },
          { [HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER]: "1" },
        );
        return;
      }
      if (this.#writeHttpEntryHead(res, method, response)) {
        stream = { body: response.body, scanner };
        tracked.cancel = () => response!.body.cancel();
      }
    } catch (error) {
      response?.body.cancel();
      await transaction?.rollback(error);
      this.#reportHttpEntryFailure(entry, method, error);
      const fault = faultOf(error);
      const repair =
        fault.repair ?? httpEntryFaultRepair(error, entry, method, isModuleExecutorRefusal(error));
      this.#send(res, this.#status(fault.code, fault.fault), {
        ok: false,
        code: fault.code,
        fault: fault.fault,
        message: fault.message,
        ...(repair === undefined ? {} : { repair }),
      });
    }
    if (stream !== undefined)
      await this.#streamHttpEntryBody(res, pinned, entry, method, stream.body, stream.scanner);
  }

  #reportHttpEntryFailure(entry: HttpEntryV1, method: string, error: unknown): void {
    const text = moduleUncodedFailureText(error);
    if (text !== undefined) {
      this.#cfg.reportHandlerFailure?.({ entry: `${method} ${entry.path}`, text });
    }
  }

  /**
   * A handler's response head, framed by the host. A complete body is sent with its own length; a
   * streamed one opens the response without one and continues in {@link #streamHttpEntryBody}
   * (true). A HEAD or null-body-status response has no body and keeps the handler's own
   * `Content-Length`, as the stock built server copies the Response's headers and ends without a
   * body (`sendWebResponse` in @solidjs/vite-plugin 3.0.0-next.46 `dist/node-entry.mjs`).
   */
  #writeHttpEntryHead(
    res: HostResponse,
    method: string,
    response: ModuleHttpEntryResponse,
  ): boolean {
    const bodyless = method === "HEAD" || HTTP_NULL_BODY_STATUSES.has(response.status);
    // Karst-private names are the platform's: a handler cannot hand one to the gateway.
    const headers = httpEntryResponseHeaders(response.headers).filter(
      ([name]) => name !== "transfer-encoding" && (bodyless || name !== "content-length"),
    );
    const { body } = response;
    if (bodyless || body.complete) {
      body.cancel();
      res.respond(
        response.status,
        bodyless
          ? headers
          : [...headers, ["content-length", String(body.head.byteLength)] as const],
        bodyless ? null : body.head,
      );
      return false;
    }
    // A client that left before the head: nobody reads this body.
    if (res.aborted) {
      body.cancel();
      res.abort();
      return false;
    }
    res.open(response.status, headers);
    if (body.head.byteLength > 0) res.write(body.head);
    return true;
  }

  /**
   * Pass a streamed HTTP entry body to the client after its head: one chunk
   * is read from the Worker only while the response takes bytes, so the host holds at most the
   * carrier's credit window plus the response's own queue. A client that leaves cancels the body.
   * A failure after the head, or a secret found in a later chunk, cuts the connection and reports
   * an attributed diagnostic; the transaction already committed and stays committed.
   */
  async #streamHttpEntryBody(
    res: HostResponse,
    pinned: PinnedVersion,
    entry: HttpEntryV1,
    method: string,
    body: ModuleHttpBody,
    scanner: HttpEntrySecretScanner,
  ): Promise<void> {
    const offClosed = res.onClosed(() => body.cancel());
    const writable = (): Promise<void> =>
      new Promise((resolve) => {
        const offWritable = res.onWritable(() => {
          offWritable();
          offAborted();
          resolve();
        });
        const offAborted = res.onClosed(() => {
          offWritable();
          offAborted();
          resolve();
        });
      });
    const report = (fault: {
      readonly code: string;
      readonly fault: "user" | "system";
      readonly message: string;
      readonly repair?: unknown;
    }) => {
      const diagnostic: HttpEntryStreamFault = Object.freeze({
        code: fault.code,
        fault: fault.fault,
        message: fault.message,
        ...(fault.repair === undefined ? {} : { repair: fault.repair }),
        imageId: pinned.releaseImageId,
        method,
        path: entry.path,
        file: entry.file,
        export: entry.export,
      });
      const sink = this.#cfg.httpEntryStreamFaultSink;
      if (sink !== undefined) {
        try {
          sink(diagnostic);
        } catch {
          /* A diagnostic sink cannot change the cut. */
        }
      } else {
        console.error(JSON.stringify({ event: "http-entry-stream-fault", ...diagnostic }));
      }
    };
    try {
      for (;;) {
        if (res.aborted) return;
        const chunk = await body.next();
        if (chunk === null) {
          // Only the Worker's clean end completes the response; a cancelled body (host shutdown,
          // the executor disposing its image) is cut, never ended as if whole.
          if (!res.aborted) {
            if (body.ended) res.close();
            else res.abort();
          }
          return;
        }
        if (res.aborted) return;
        const rejection = scanner.chunk(chunk);
        if (rejection !== undefined) {
          body.cancel();
          res.abort(new Error(rejection.refusal.message));
          report(rejection.refusal);
          return;
        }
        if (!res.write(chunk)) await writable();
      }
    } catch (error) {
      res.abort(error);
      this.#reportHttpEntryFailure(entry, method, error);
      const fault = faultOf(error);
      const repair =
        fault.repair ?? httpEntryFaultRepair(error, entry, method, isModuleExecutorRefusal(error));
      report({
        code: fault.code,
        fault: fault.fault,
        message: fault.message,
        ...(repair === undefined ? {} : { repair }),
      });
    } finally {
      offClosed();
      await body.settled;
    }
  }

  /** The anonymous surface's refusal of these bytes and headers; none for an operator request. */
  #anonymousSurfaceRejection(res: HostResponse, response: ModuleHttpResponse) {
    if (!this.#anonymousResponses.has(res)) return undefined;
    return (
      scanAnonymousSurface({ bytes: response.body, field: "diagnostic-payload" }) ??
      scanAnonymousSurface({ headers: Object.fromEntries(response.headers) })
    );
  }

  #writeSolidResponse(res: HostResponse, response: ModuleHttpResponse): void {
    const body = Buffer.from(response.body);
    const rejection = this.#anonymousSurfaceRejection(res, response);
    if (rejection !== undefined) {
      this.#writeAnonymousSecretRefusal(res, rejection.refusal);
      return;
    }
    // The length is framed explicitly, as for every complete Solid answer.
    res.respond(
      response.status,
      response.headers.some(([name]) => name.toLowerCase() === "content-length")
        ? response.headers
        : [...response.headers, ["content-length", String(body.byteLength)] as const],
      body,
    );
  }

  #writeAnonymousSecretRefusal(res: HostResponse, refusal: AnonymousSecretRefusal): void {
    const json = JSON.stringify({
      ok: false,
      code: refusal.code,
      fault: refusal.fault,
      message: HOST_SYSTEM_FAULT_MESSAGE,
      repair: refusal.repair,
    });
    res.respond(
      this.#status(refusal.code, refusal.fault),
      {
        "content-type": "application/json",
      },
      json,
    );
  }

  #directQueryMetadata(
    queryKey: string | undefined,
    serverReferenceId: string,
    response: OperationInvocationSuccess,
    coverage?: QueryCoverageRequestV1,
  ): QueryResponseMetadataV3 | undefined {
    if (response.value.outcome.kind !== "succeeded" || response.value.querySnapshot === undefined)
      return undefined;
    if (queryKey === undefined) return undefined;
    const snapshot = response.value.querySnapshot;
    return createQueryResponseMetadataV3({
      queryKey,
      sourceServerReferenceId: serverReferenceId,
      encodedArguments: snapshot.encodedArguments,
      binding: snapshot.binding,
      head: snapshot.head,
      value: response.value.outcome.result,
      coverage: snapshot.coverage,
      ...(coverage === undefined ? {} : { coverageRequest: coverage }),
      ...(snapshot.coverageCapacity === undefined
        ? {}
        : { coverageCapacity: snapshot.coverageCapacity }),
    });
  }

  /**
   * The admitted UI render worker over this host's module executor. Every server read of
   * a render crosses back to {@link ServerHost.#uiRenderRead}; the executor is read lazily, so the
   * bootstrap host may hold this port before the executor exists.
   */
  uiRenderWorkerPort(): UiFrameRenderPortV1 {
    return createUiRenderWorkerPortV1({
      executor: {
        renderUi: (version, request) => this.#modules.renderUi(version, request),
        renderUiFrame: (version, request) => this.#modules.renderUiFrame(version, request),
        levelSearchUi: (version, request) => this.#modules.levelSearchUi(version, request),
      },
      read: (request, call, signal) => this.#uiRenderRead(request, call, signal),
      readFrame: (request, call, signal) => this.#uiRenderRead(request, call, signal),
    });
  }

  /**
   * Host half of the render-read binder. A render may read only through the admitted
   * query snapshot path, under the render's own pinned image and captured session, and receives
   * the exact `/_server` envelope an HTTP GET would. Nested writes inside the snapshot refuse
   * KST_QUERY_HOST_AUTHORITY_FAILED there; a reference with no admitted read snapshot is a managed operation and refuses
   * KST_ACTION_DURING_RENDER; an image or host without read authority refuses KST_SERVER_TRANSPORT_UNAVAILABLE.
   */
  async #uiRenderRead(
    request: UiRenderRequestV1 | UiFrameRefreshRequestV1,
    call: UiRenderReadCallV1,
    signal: AbortSignal,
  ): Promise<UiRenderHostReadV1> {
    // The render's image stays the lease's; a read during a server preview applied over it runs
    // on the preview's key, as the page's own reads do.
    const previewPin = this.#previewPinOver(request.pinned.releaseImageId);
    try {
      return await this.#uiRenderReadOn(previewPin ?? request.pinned, request, call, signal);
    } finally {
      previewPin?.release();
    }
  }

  async #uiRenderReadOn(
    pinned: PinnedVersion,
    request: UiRenderRequestV1 | UiFrameRefreshRequestV1,
    call: UiRenderReadCallV1,
    signal: AbortSignal,
  ): Promise<UiRenderHostReadV1> {
    const readAuthorityUnavailable = (): UiRenderHostReadV1 =>
      this.#nativeSolidInvocationEnvelope(
        Object.freeze({
          ok: false as const,
          code: "KST_SERVER_TRANSPORT_UNAVAILABLE" as const,
          fault: "system" as const,
          message: "UI render read authority is unavailable",
          repair: Object.freeze({
            id: "retry-after" as const,
            params: Object.freeze({ phase: "pre-accept" }),
          }),
        }) as OperationInvocationFailure,
      );
    if (
      this.#cfg.operationInvocation === undefined ||
      pinned.selected?.nativeSolidDataOperations === undefined
    ) {
      return readAuthorityUnavailable();
    }
    const snapshot = await this.#invokeAdmittedQuerySnapshot(
      pinned,
      call.serverReferenceId,
      call.args,
      "attemptId" in request ? request.attemptId : request.deliveryId,
      true,
      undefined,
      call.queryKey,
      { session: request.session, me: request.me, signal },
    );
    this.#markQuerySnapshot("render", pinned, call.serverReferenceId, snapshot);
    if (snapshot === undefined) {
      return this.#nativeSolidInvocationEnvelope(
        Object.freeze({
          ok: false as const,
          code: "KST_ACTION_DURING_RENDER" as const,
          fault: "user" as const,
          message: "Managed operation invoked during UI rendering",
          repair: Object.freeze({
            id: "move-managed-operation-out-of-render" as const,
            params: Object.freeze({ referenceId: call.serverReferenceId }),
          }),
        }) as OperationInvocationFailure,
      );
    }
    if (!snapshot.ok) return this.#nativeSolidInvocationEnvelope(snapshot.response);
    if ("acceptedHead" in request && snapshot.response.value.outcome.kind === "succeeded") {
      const head = snapshot.response.value.querySnapshot?.head;
      if (
        head === undefined ||
        request.acceptedHead === null ||
        head.streamId !== request.acceptedHead.streamId ||
        head.position !== request.acceptedHead.position
      ) {
        if (head !== undefined && request.acceptedHead !== null && "readPastHead" in request)
          request.readPastHead?.();
        return this.#nativeSolidInvocationEnvelope(
          this.#queryRefreshIdentityRefusal("frame-snapshot-head-mismatch"),
        );
      }
    }
    const envelope = this.#nativeSolidInvocationEnvelope(
      snapshot.response,
      undefined,
      snapshot.bindingHandle,
      this.#directQueryMetadata(call.queryKey, call.serverReferenceId, snapshot.response),
    );
    return snapshot.bindingHandle === undefined
      ? envelope
      : Object.freeze({ ...envelope, bindingHandle: snapshot.bindingHandle });
  }

  /** Solid-compatible value/error body; Karst acceptance identity stays metadata. */
  #writeNativeSolidInvocationResponse(
    res: HostResponse,
    response: OperationInvocationResponse,
    singleFlightData?: Readonly<Record<string, unknown>>,
    queryBindingHandle?: string,
    directMetadata?: QueryResponseMetadataV3,
    singleFlightMetadata?: Readonly<Record<string, QueryResponseMetadataV3>>,
  ): void {
    this.#writeSolidResponse(
      res,
      this.#nativeSolidInvocationEnvelope(
        response,
        singleFlightData,
        queryBindingHandle,
        directMetadata,
        singleFlightMetadata,
      ),
    );
  }

  /**
   * The exact `/_server` wire of one invocation response. HTTP writes it; the SSR render-read
   * binder hands the same bytes to the render worker, so SSR and browser reads decode one shape.
   */
  #nativeSolidInvocationEnvelope(
    response: OperationInvocationResponse,
    singleFlightData?: Readonly<Record<string, unknown>>,
    queryBindingHandle?: string,
    directMetadata?: QueryResponseMetadataV3,
    singleFlightMetadata?: Readonly<Record<string, QueryResponseMetadataV3>>,
  ): ModuleHttpResponse {
    const write = (
      status: number,
      payload: unknown,
      failed: boolean,
      invocationId?: string,
      unit = false,
      revalidate?: string,
      redirect?: OperationRedirect,
    ): ModuleHttpResponse => {
      const headers: Array<readonly [string, string]> = [
        ["content-type", "application/json"],
        ["x-server-function-format", "8"],
        ["cache-control", "no-store"],
        ...(failed ? [["x-server-function-error", "true"] as const] : []),
        ...(invocationId === undefined
          ? []
          : [[KARST_INVOCATION_ID_HEADER, invocationId] as const]),
        ...(singleFlightData === undefined ? [] : [[SINGLE_FLIGHT_HEADER, "true"] as const]),
        ...(!failed && queryBindingHandle !== undefined
          ? [[QUERY_REFRESH_BINDING_HEADER, queryBindingHandle] as const]
          : []),
        ...(!failed && singleFlightData === undefined && directMetadata !== undefined
          ? [["x-karst-query-envelope", "3"] as const]
          : []),
        ...(!response.ok &&
        "correlationState" in response &&
        response.correlationState !== undefined
          ? [[INVOCATION_CORRELATION_STATE_HEADER, response.correlationState] as const]
          : []),
        ...(unit ? [[UNIT_RESULT_HEADER, "1"] as const] : []),
        // The committed Solid revalidation selection, for single-flight and direct
        // bodies alike; absent when the author omitted it (Router's default).
        ...(revalidate === undefined ? [] : [["x-revalidate", revalidate] as const]),
        // A thrown redirect, as authored; the client resolves it against the address it called.
        ...(redirect === undefined
          ? []
          : [[REDIRECT_RESULT_HEADER, `${redirect.status} ${redirect.location}`] as const]),
      ];
      let encodedBody = "";
      if (payload !== undefined) {
        if (failed) {
          encodedBody = JSON.stringify(payload);
        } else {
          const encoded = encodeTransportJson(payload);
          if (!encoded.ok) {
            const fault = systemFault4723({
              phase: "settle",
              ...(invocationId === undefined ? {} : { invocationId }),
            });
            throw Object.assign(new Error(fault.message), fault);
          }
          encodedBody = encoded.body;
          if (encoded.codec !== undefined) headers.push([TRANSPORT_CODEC_HEADER, encoded.codec]);
        }
      }
      return {
        status,
        headers,
        body: new TextEncoder().encode(encodedBody),
      };
    };

    if (!response.ok) {
      return write(
        this.#status(response.code, response.fault),
        {
          ok: false,
          code: response.code,
          fault: response.fault,
          message: response.message,
          ...(response.repair === undefined ? {} : { repair: response.repair }),
          ...("thrown" in response && response.thrown !== undefined
            ? { thrown: response.thrown }
            : {}),
        },
        true,
        "invocationId" in response ? response.invocationId : undefined,
      );
    }

    const outcome = response.value.outcome;
    if (outcome.kind === "failed") {
      return write(
        this.#status(outcome.fault.code, outcome.fault.fault),
        outcome.fault,
        true,
        response.value.invocationId,
      );
    }
    const unit = outcome.result === undefined;
    return write(
      200,
      singleFlightData === undefined
        ? directMetadata === undefined
          ? outcome.result
          : { value: outcome.result, karstQuery: directMetadata }
        : {
            ...(unit ? {} : { value: outcome.result }),
            data: singleFlightData,
            ...(singleFlightMetadata === undefined || Object.keys(singleFlightMetadata).length === 0
              ? {}
              : { karstQueries: singleFlightMetadata }),
          },
      false,
      response.value.invocationId,
      unit,
      outcome.revalidate,
      outcome.redirect,
    );
  }

  #fail(res: HostResponse, err: unknown): void {
    if (!res.committed) {
      if (this.#sendRequestBodySizeError(res, err)) return;
      const f = faultOf(err);
      this.#send(res, this.#status(f.code, f.fault), {
        ok: false,
        code: f.code,
        fault: f.fault,
        message: f.message,
        ...(f.repair !== undefined ? { repair: f.repair } : {}),
      });
    } else {
      if (failQueryWireAfterHeaders(this.#queryStreams.get(res))) return;
      res.close();
    }
  }
}

/** Distinguish a `resolveRoute` `CodedReject` from a resolved `RouteEntry`. */
function isReject(x: RouteEntry | CodedReject): x is CodedReject {
  return "code" in x && "fault" in x;
}

/** The server-host request-pipeline codes and KST_DATABASE_EXECUTION_FAILED, whose system-fault message the wire hides. */
const WIRE_GENERIC_SYSTEM_FAULT_CODES: ReadonlySet<string> = new Set([
  "KST_VERSION_NOT_FOUND",
  "KST_SERVER_OPERATION_ROUTE_NOT_FOUND",
  "KST_SERVER_ARGUMENTS_INVALID",
  "KST_SERVER_DEADLINE_EXCEEDED",
  "KST_REQUEST_ALLOCATION_LIMIT_EXCEEDED",
  "KST_REQUEST_RECORD_WRITE_FAILED",
  "KST_ANONYMOUS_REQUEST_REFUSED",
  "KST_DATABASE_ADAPTER_MISSING",
  "KST_PIN_POLICY_INVALID",
  "KST_ARTIFACT_COLLECTIONS_INVALID",
  "KST_ARGS_SCHEMA_INVALID",
  "KST_PIN_SET_FULL",
  "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
  "KST_SERVER_OPERATION_INPUT_REFUSED",
  "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
  "KST_SERVER_TRANSPORT_UNAVAILABLE",
  "KST_WRITE_IN_QUERY",
  "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
  "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
  "KST_QUERY_SCOPE_RETIREMENT_INVARIANT_BROKEN",
  "KST_LOCAL_READINESS_FAILED",
  "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
  "KST_LOCAL_PERIMETER_NOT_LOOPBACK",
  "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
  "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
  "KST_ARGUMENT_PROJECTION_VERSION_UNSUPPORTED",
  "KST_ARGUMENT_PROJECTION_PARAMS_INVALID",
  "KST_SERVED_IMAGE_IDENTITY_MISMATCH",
  "KST_SERVED_IMAGE_IDENTITY_UNREADABLE",
  "KST_EMPTY_ROW_ID",
  "KST_SERVER_MODULE_UNAVAILABLE",
  "KST_LEGACY_RESIDUE_ARTIFACT_REFUSED",
  "KST_WORKER_TARGET_UNAVAILABLE",
  "KST_COLLECTION_OPERATION_INVALID",
  "KST_EMPTY_INSERT",
  "KST_BULK_CREATE_ROWS_INVALID",
  "KST_STANDALONE_BLOB_WRITE",
  "KST_STANDALONE_DATABASE_UNAVAILABLE",
  "KST_SERVER_SUCCESSOR_BASIS_MISMATCH",
  "KST_SERVER_STATE_RESET",
  "KST_SERVER_MODULE_INIT_FAILED",
  "KST_SERVER_ACTION_RESPONSE_UNSUPPORTED",
  "KST_HTTP_ROUTE_NOT_FOUND",
  "KST_HTTP_BODY_TOO_LARGE",
  "KST_HTTP_RESPONSE_MISSING",
  "KST_CAPABILITY_USED_AFTER_RETURN",
  "KST_HTTP_HANDLER_SUPERSEDED",
  "KST_HTTP_STREAM_FAILED",
  "KST_REQUEST_TRANSACTION_ABORTED",
  "KST_DRIZZLE_TRANSACTION_UNAVAILABLE",
  "KST_DRIZZLE_FORM_UNSUPPORTED",
  "KST_SERVER_OPERATION_IDENTITY_REFUSED",
  "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
  "KST_QUERY_HOST_AUTHORITY_FAILED",
  "KST_MOUNTED_OPERATION_CONTINUITY_UNAVAILABLE",
  "KST_DATABASE_EXECUTION_FAILED",
]);

/**
 * At the HTTP serialization boundary only: replace the message of a system fault
 * coded in {@link WIRE_GENERIC_SYSTEM_FAULT_CODES} with {@link HOST_SYSTEM_FAULT_MESSAGE}.
 * User faults and other system codes (e.g. KST_UNCODED_INTERNAL_ERROR already-generic, the interpreter's
 * codes) pass through.
 */
function wireSystemFaultMessage(body: ResponseBody): ResponseBody {
  if (body.ok !== false || body.fault !== "system" || typeof body.code !== "string") {
    return body;
  }
  const code = body.code;
  if (!WIRE_GENERIC_SYSTEM_FAULT_CODES.has(code)) {
    return body;
  }
  if (!("message" in body) || body.message === undefined) {
    return body;
  }
  return { ...body, message: HOST_SYSTEM_FAULT_MESSAGE };
}
