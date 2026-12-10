import { awaitProjectDelivery } from "./project-delivery-order.js";
import { isCanonicalId } from "@karst/crypto";
import { constants } from "node:fs";
import { lstat, mkdir as mkdirFs, readdir, realpath, rm, type FileHandle } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import type { HttpEndpoints, LaunchedProcess, ProcessIdentity, ProcessLauncher } from "@karst/os";
import { UNSPLASH_KEY_ENV } from "@karst/os/photo-search";
import {
  nodeHttpEndpoints,
  nodeOwnedDirectory,
  nodeProcessIdentity,
  nodeProcessLauncher,
} from "@karst/os/node";
import {
  endChannelWithLine,
  createChildJsonLineReader,
  NO_PREVIEW_SHAPE,
  ownProjectServiceHostChildFailureDiagnostic,
  PROJECT_SERVICE_HOST_CHILD_CHANNELS,
  PROJECT_SERVICE_HOST_CHILD_PREVIEW_EPOCH_LIMIT,
  projectServiceHostChildCheckpointChallenge,
  projectServiceHostChildOmittedChannels,
  projectServiceHostChildParentChannels,
  readChildJsonLine,
  serveProjectServiceHostChildCheckpoints,
  PROJECT_SERVICE_HOST_CHILD_LAUNCH_NAMES,
  serveProjectServiceHostChildHandlerFailures,
  writeJsonLine,
  type HandlerFailureRow,
  type PreviewHeldReason,
  type ProjectServiceHostChildFailureDiagnostic,
  type ProjectServiceHostChildPreviewBinding,
  type ProjectServiceHostChildPreviewShape,
  type ProjectServiceHostChildPreviewEndReason,
  type ProjectServiceHostChildPreviewLine,
  type ProjectServiceHostChildPreviewSink,
} from "@karst/app-host/project-service-child-channels";
import {
  requireCurrentProductionProjectShapes,
  type RealizedShapeStorageV1,
  type ShapeRename,
  type ShapeRowRule,
} from "@karst/app-host/shape-activation";
import type { EntityStatement } from "@karst/nf-core";
import type { DatabasePort } from "@karst/app-host/project-service-child";
import type { ProjectDeliveryIntentV4 } from "@karst/authoring/project-session";
import { isReleaseImageId } from "@karst/atlas";
import {
  ProjectLifecycleKernel,
  parseProjectInstanceId,
  projectLifecycleFailure,
  requireProjectDurable,
  type ProjectDatabaseCleanupLifecycleEvidenceV1,
  type ProjectDurableGateV1,
  type ProjectLeaseBindingV1,
  type ProjectLifecycleFailure,
  type ProjectLifecycleActiveV1,
  type ProjectLifecycleInspectResult,
  type ProjectLifecycleRecordV2,
  type ProjectLifecycleRecoveryMode,
  type ProjectLifecycleReconcileResult,
  type ProjectLifecycleStopResult,
  type ProjectLifecycleStore,
  type ProjectLifecycleTransitionObserver,
  type ProjectPublicationBindingV1,
  type ProjectReadinessReceiptV1,
  type ProjectRuntimeManifestV1,
  type ProjectRuntimeObservation,
  type ProjectRuntimeProfileAdapter,
} from "./project-lifecycle.js";
import {
  canonicalDigest,
  FsAtomicEnvelopeStore,
  type AtomicEnvelopeCodec,
} from "./atomic-store.js";
import type { ProjectMutationLease, ProjectMutationLeaseDependencies } from "./mutation-lease.js";
import {
  nodeProjectMutationLeaseDependencies,
  verifyProjectMutationLease,
} from "./mutation-lease.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import {
  canonicalPublicationJson,
  publicationNeedsProjectDatabase,
  type ProjectContentDigest,
} from "./publication-receipt.js";
import type {
  BoundProjectPublication,
  ProjectPublishedFile,
  ProjectPublicationActivationBinding,
  ProjectPublicationActivationSelector,
} from "./publication-store.js";
import { projectPublishedFileBytes, projectServerPieceBytes } from "./publication-reader.js";
import {
  acceptedServerArtifactFromPublication,
  bindProductionHostActivationInput,
  candidateServerSuccessorBytes,
  canonicalShapesForPublishedProject,
  earlyProductionDeployArtifactWire,
  publicationArtifactPins,
  releaseServingAssets,
  scanGatewayClientFiles,
  createProductionHostActivationPublisher,
  publishedEntitiesFromPublication,
  PRODUCTION_HOST_PROCESS_TENANT_ID,
  productionHostActivationFault,
  shapeEntitiesDigest,
  shapeEntityCanonicalJson,
  type ProductionHostActivationHandoff,
  type ProductionHostActivationInput,
  type ProductionHostActivationPublisher,
} from "./production-host-activation.js";
import type { ProjectServiceHostSuccessorV1 } from "@karst/app-host/project-service-child";
import { workCount } from "@karst/crypto/work";
import type { ProjectPublicationRef } from "./publication-identity.js";
import {
  answerWithin,
  readingClock,
  type ProcessReadingRowV1,
  type ProcessReadingV1,
} from "./process-readings.js";
import { type SignedProductionHostBootEnvelopeV4 } from "@karst/app-host/production-host-boot";
import type { UserAssertionVerification } from "@karst/app-host/user-assertion";
import {
  ACCEPTED_SERVER_ARTIFACT_INTERNAL_PATH,
  MODULE_EXECUTOR_ENVIRONMENT_ABI,
} from "@karst/app-host/publication";
import {
  openOwnedDirectory,
  ownedFileIdentity,
  readOwnedRegularFile,
  removeOwnedEntry,
  sameOwnedFile,
  type OwnedFileIdentity,
} from "@karst/app-host/owned-filesystem";
import {
  ownBorrowedPgliteBinding,
  ownBorrowedSqliteBinding,
  type BorrowedPgliteBindingV1,
  type BorrowedSqliteBindingV1,
} from "./pglite-runtime-manifest.js";
import {
  childFailureFromActivationRefusal,
  childFailureFromReadiness,
  type LocalProcessChildFailureIdentity,
  LocalProcessChildFailureError,
} from "./local-process-readiness-channel.js";
import { publishEditStage, publishInstalledMeasurement } from "./installed-measurement.js";
import { ssrForConfiguration } from "./definition.js";
import { connectBorrowedPGlite } from "./pglite-transport.js";
import {
  appliedHostEnvironment,
  hostChildEnvironment,
  planEnvironmentApply,
  projectEnvironmentFile,
  readProjectEnvironment,
  type AppliedHostEnvironmentV1,
} from "./project-env.js";
import { loadProjectAuthModule } from "./project-auth-module.js";
import { requireAvailableLoopbackPort } from "./project-endpoints.js";
import { publicEnvironmentOf } from "@karst/nf-core/public-environment";
import {
  readProjectServiceAcceptedActivation,
  withProjectServiceManagedDatabasePort,
} from "@karst/app-host/project-database";
import {
  B3,
  exactKeys,
  LOCAL_PROCESS_ADAPTER,
  LOCAL_PROCESS_MANIFEST,
  localProcessCandidateName,
  localProcessResourceIds,
  manifestProjection,
  ownAcceptedRecordId,
  ownAcceptedRevisionId,
  ownHead,
  ownLease,
  ownLocalProcessManifest,
  ownManagedDatabaseManifest,
  ownPublication,
  ownString,
  TOKEN,
} from "./local-process-manifest.js";

export type FinalProjectHeadV2 = ProjectDeliveryIntentV4["head"];

function acceptedServerArtifactFile(publication: BoundProjectPublication): ProjectPublishedFile {
  const matches = publication.material.files.filter(
    (file) =>
      file.storageKey === "server/accepted-artifact.json" &&
      file.servedPath === ACCEPTED_SERVER_ARTIFACT_INTERNAL_PATH &&
      file.role === "server-artifact",
  );
  if (matches.length !== 1) {
    throw new TypeError("project publication requires exactly one accepted server artifact");
  }
  return matches[0]!;
}

function sameFinalProjectHeadV2(left: FinalProjectHeadV2, right: FinalProjectHeadV2): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.walEpoch === right.walEpoch &&
    left.seq === right.seq &&
    left.projectId === right.projectId
  );
}

const LOCAL_PROCESS_READINESS = "local-process-readiness-v4";

export type LocalProcessDatabaseResource =
  | { readonly kind: "absent" }
  | {
      readonly kind: "borrowed-pglite";
      readonly projectInstanceId: string;
      readonly resourceManifestDigest: `b3:${string}`;
      readonly incarnation: string;
      readonly workerManifestDigest: string;
    }
  | {
      readonly kind: "borrowed-managed-postgres";
      readonly projectInstanceId: string;
      readonly resourceManifestDigest: `b3:${string}`;
    }
  | {
      readonly kind: "borrowed-sqlite";
      readonly projectInstanceId: string;
      readonly resourceManifestDigest: `b3:${string}`;
    };

export type LocalProcessSchemaResource =
  | { readonly kind: "absent" }
  | { readonly kind: "pglite-schema" }
  | { readonly kind: "managed-postgres-schema" }
  | { readonly kind: "sqlite-schema" };

export interface LocalProcessResourceManifestV2 extends ProjectRuntimeManifestV1 {
  readonly adapter: typeof LOCAL_PROCESS_ADAPTER;
  readonly kind: typeof LOCAL_PROCESS_MANIFEST;
  readonly token: string;
  readonly endpoint: { readonly host: "127.0.0.1"; readonly port: number };
  readonly candidateDirectory: string;
  readonly payloadPath: string;
  readonly pidPath: string;
  readonly launchOwnerPath: string;
  readonly resources: {
    readonly applicationProcess: { readonly kind: "owned-process"; readonly resourceId: string };
    readonly httpSocket: { readonly kind: "owned-loopback-socket"; readonly resourceId: string };
    readonly temporaryDirectory: {
      readonly kind: "owned-temporary-directory";
      readonly resourceId: string;
    };
    readonly database: LocalProcessDatabaseResource;
    readonly schema: LocalProcessSchemaResource;
    readonly container:
      | { readonly kind: "absent" }
      | { readonly kind: "owned-by-managed-postgres-manifest" };
  };
  readonly managedDatabase?: LocalProcessManagedPostgresManifestBindingV1;
  readonly pglite?: BorrowedPgliteBindingV1;
  readonly sqlite?: BorrowedSqliteBindingV1;
  readonly acceptedHead: FinalProjectHeadV2;
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly acceptedRecordId: `aprr3_b3:${string}`;
  readonly viewMode?: "historical";
  readonly predecessor?: Readonly<{
    publication: LocalPublicationBinding;
    artifactDigest: ProjectContentDigest;
  }>;
}

export interface LocalProcessReadinessEvidenceV2 {
  readonly kind: typeof LOCAL_PROCESS_READINESS;
  readonly endpoint: string;
  readonly responder: LocalProcessChildReadinessV2;
  readonly httpStatus?: 200;
  readonly basis?: "activation-reply";
  readonly absence: {
    readonly database: boolean;
    readonly schema: boolean;
    readonly container: boolean;
  };
  readonly managedDatabase?: Readonly<{
    readonly projectInstanceId: string;
    readonly resourceManifestDigest: `b3:${string}`;
  }>;
  readonly pglite?: BorrowedPgliteBindingV1;
  readonly sqlite?: BorrowedSqliteBindingV1;
}

export interface LocalProcessManagedPostgresBindingV1 {
  readonly kind: "postgres-managed";
  readonly projectInstanceId: string;
  readonly resourceManifestDigest: `b3:${string}`;
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly user: "karst";
  readonly password: string;
  readonly database: "karst";
}

export type LocalProcessManagedPostgresManifestBindingV1 = Omit<
  LocalProcessManagedPostgresBindingV1,
  "password"
>;

export interface LocalProcessReadinessReceiptV2 extends ProjectReadinessReceiptV1 {
  readonly adapter: typeof LOCAL_PROCESS_ADAPTER;
  readonly acceptedHead: FinalProjectHeadV2;
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly acceptedRecordId: `aprr3_b3:${string}`;
  readonly evidence: LocalProcessReadinessEvidenceV2;
}

interface LocalProcessPayload {
  readonly revision: 3;
  readonly hostStaticIdentity: string;
  readonly enableUiPlanBinding?: true;
  /** Set when `LocalProcessAdapterDependencies.checkpoint` observes the child's checkpoints. */
  readonly childCheckpoints?: true;
  readonly runtimePackageMaterialIdentity: `b3:${string}`;
  readonly token: string;
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly generation: number;
  readonly versionId: string;
  readonly manifestDigest: string;
  readonly productionHostBootEnvelope: SignedProductionHostBootEnvelopeV4;
  /** Present only with auth enabled: what the child verifies the gateway's assertion with. */
  readonly userAssertion?: UserAssertionVerification;
  readonly database?: Omit<LocalProcessManagedPostgresBindingV1, "password">;
  readonly pglite?: BorrowedPgliteBindingV1;
  readonly sqlite?: BorrowedSqliteBindingV1;
  readonly artifactBase64: string;
  /** The server successor message of an artifact that names a server NF record. */
  readonly serverSuccessorBase64?: string;
  readonly runtimeManifest: LocalProcessResourceManifestV2;
  readonly priorArtifact?: Readonly<{
    readonly contentBase64: string;
    readonly digest: ProjectContentDigest;
    /** The prior artifact's pieces, base64 by piece id. */
    readonly piecesBase64: Readonly<Record<string, string>>;
  }>;
}

export interface LocalProcessLaunchInput {
  readonly childEntryPath: string;
  readonly projectRoot?: string;
  /**
   * The project's `node_modules`: the only source of the server modules' project packages, in
   * every child (`KARST_PROJECT_PACKAGE_ROOT`, `modulePackageSourcesFromEnvironment`).
   */
  readonly projectPackageRoot: string;
  /**
   * The names server modules link only from the runtime (`KARST_RUNTIME_ONLY_PACKAGES`,
   * `runtimeOnlyPackagesOf`).
   */
  readonly runtimeOnlyPackages: readonly string[];
  /** This process's environment for the child (`launchEnvironmentsOf`), beneath `projectEnvironment`. */
  readonly inheritedEnvironment: Readonly<Record<string, string | undefined>>;
  /** The project environment file's names and values, read for this launch (`readProjectEnvironment`). */
  readonly projectEnvironment: Readonly<Record<string, string>>;
  readonly payloadPath: string;
  readonly pidPath: string;
  readonly token: string;
  readonly manifestDigest: string;
  readonly versionId: string;
  readonly generation: number;
  readonly database?: LocalProcessManagedPostgresBindingV1;
  /** The launch borrows PGlite: the child opens it once its `database-credential` channel admits it. */
  readonly pglite?: true;
}

export interface LocalProcessChildReadinessV2 {
  readonly revision: 2;
  readonly token: string;
  readonly processId: number;
  readonly generation: number;
  readonly manifestDigest: string;
  readonly versionId: string;
  readonly activationDigest: `b3:${string}`;
}

export interface LaunchedLocalProcess {
  readonly child: LaunchedProcess;
  readonly readiness: Readable;
  readonly credential: Writable;
  readonly databaseCredential?: Writable;
  readonly gate: Writable;
  readonly lifeline: Writable;
  readonly progress?: Readable;
  readonly progressAcknowledgement?: Writable;
  readonly activationCommand?: Writable;
  readonly activationReply?: Readable;
  readonly handlerFailures?: Readable;
}

export interface LocalProcessIdentityV1 {
  readonly processId: number;
  readonly startTime: string;
  readonly executable: {
    readonly path: string;
    readonly identity: OwnedFileIdentity;
  };
}

export interface LocalProcessLaunchOwnerV1 extends LocalProcessIdentityV1 {
  readonly revision: 1;
  readonly token: string;
  readonly manifestDigest: string;
  readonly versionId: string;
  readonly generation: number;
}

export type LocalProcessLifecycleCheckpoint =
  | "activation-intent"
  | "owner-durable-before-gate"
  | "gate-open"
  | "database-open-before"
  | "database-open-after"
  | "shape-activation-insert-before"
  | "shape-activation-insert-conflict"
  | "shape-listen-ready"
  | "process-manifest-before"
  | "process-manifest-after"
  | "successor-host-activated"
  | "successor-reply-before"
  | "early-discard-before"
  | "readiness-channel"
  | "readiness-accepted";

export interface LocalProcessAdapterDependencies {
  /** Starts the host child. Default: `launchProjectServiceHostChild` over `processLauncher`. */
  readonly launch: (
    input: LocalProcessLaunchInput,
  ) => LaunchedLocalProcess | Promise<LaunchedLocalProcess>;
  readonly processLauncher: ProcessLauncher;
  readonly now: () => number;
  readonly sleep: (milliseconds: number) => Promise<void>;
  /** Parent-side reads of a child's identity and command line. */
  readonly processIdentity: ProcessIdentity;
  /** Probes the child's endpoint and reaches its HTTP routes. */
  readonly httpEndpoints: HttpEndpoints;
  /**
   * Observes each lifecycle checkpoint (fault and ordering tests). Present: every launched child
   * reports its own points on `progress` and waits for each acknowledgement. Absent: children
   * report none, so a busy service thread never holds a child's boot or successor reply.
   */
  readonly checkpoint?: (
    point: LocalProcessLifecycleCheckpoint,
    manifest: LocalProcessResourceManifestV2,
  ) => Promise<void>;
}

/** The project database's committed accepted activation row. */
export type ProjectCommittedActivationV1 = NonNullable<
  Awaited<ReturnType<typeof readProjectServiceAcceptedActivation>>
>;

export interface LocalProcessAdapterOptions {
  readonly project: ValidatedProjectRoot;
  /**
   * The environment file each fresh launch reads (`projectEnvironmentFile` of the service's profile).
   * Absent: the native `<root>/.env`.
   */
  readonly environmentPath?: string;
  /**
   * With auth enabled: this service process's assertion key, in every launch's payload. A child this
   * process retains already has it, since the key lives exactly as long as the process.
   */
  readonly userAssertion?: UserAssertionVerification;
  readonly lease: ProjectMutationLease;
  /**
   * The exact publication of an accepted revision, built from accepted history: the resolver's
   * last source, for a binding neither handed in nor a host's last active one (a restart, the
   * database's committed activation, a lost host's predecessor).
   */
  readonly publicationAt: (
    selector: ProjectPublicationActivationSelector,
  ) => Promise<BoundProjectPublication>;
  readonly portForGeneration: (generation: number) => number;
  /**
   * The package names a host child's server modules link only from the runtime, read at each
   * launch (`runtimeOnlyPackagesOf` of the session's dependency state). Absent: none beyond the
   * executor's own runtime packages.
   */
  readonly runtimeOnlyPackages?: () => Promise<readonly string[]>;
  readonly processTenantId?: string;
  /**
   * Exact installed/runtime authority epoch for host-static reuse, read at each launch: a
   * dependency change names a new epoch, so the next activation starts a
   * fresh host child instead of reusing one that linked the old packages.
   */
  readonly installationEpochIdentity?: string | (() => string);
  readonly readinessTimeoutMs?: number;
  /** Re-prove health and module bytes for live successors. */
  readonly verifyServing?: boolean;
  readonly readinessPollMs?: number;
  readonly mintToken?: () => string;
  /** Focused work counter for application-host lifetime conformance. */
  readonly onHostProcessCreated?: (processId: number) => void;
  /**
   * Called once per fresh launch, after this parent opened the child's launch gate and wrote its
   * credentials. The child's remaining boot runs in its own process; this thread only answers its
   * checkpoints and reads its readiness.
   */
  readonly onHostGateOpened?: () => void;
  /** A server function's own code raised an uncoded error in a launched child. */
  readonly onHandlerFailure?: (failure: HandlerFailureRow) => void;
  /** Focused work observation for exact-successor execution conformance. */
  readonly onRuntimeSuccessorActivated?: (
    disposition: RuntimeSuccessorExecutionDispositionV1,
    stateReset?: RuntimeSuccessorStateResetV1,
  ) => void;
  /** Test/source-tree override. Packed production uses the declared adjacent entry. */
  readonly serverHostChildEntryPath?: string;
  readonly managedDatabase?: () => Promise<LocalProcessManagedPostgresBindingV1>;
  readonly borrowedPglite?: () => Promise<BorrowedPgliteBindingV1>;
  /**
   * Whether the borrowed project database exists. An existing database is attached to every
   * candidate; without one, only an image with collections or server functions requires it.
   * Absent with `borrowedPglite`, every candidate borrows the database.
   */
  readonly pgliteRetained?: () => Promise<boolean>;
  /** Durable identity proof for retained manifests; activation still uses borrowedPglite. */
  readonly validateBorrowedPgliteManifest?: (binding: BorrowedPgliteBindingV1) => Promise<void>;
  /**
   * The project's SQLite database. On a native host, a file each host and each parent read opens for
   * itself. On a browser host, a store one Worker owns, whose binding reaches its current incarnation:
   * hosts and parent reads are all its clients, and the wrapper stops it after the last host.
   */
  readonly sqliteDatabase?: Readonly<{
    binding(): Promise<BorrowedSqliteBindingV1>;
    /** Whether the database exists. An existing one is attached to every candidate, as for PGlite. */
    retained(): Promise<boolean>;
    validateRetainedBinding(binding: BorrowedSqliteBindingV1, fileRequired: boolean): Promise<void>;
    withDatabasePort<T>(operation: (port: DatabasePort) => Promise<T>): Promise<T>;
  }>;
  /**
   * A live host launched without a database attaches the project's SQLite file or PGlite worker
   * the first time one is needed, once (`database-attach`): before a preview whose basis names no
   * record applies a candidate with an interpreted record, and when a save that needs the
   * database would otherwise launch a new host (on SQLite, before its early candidate). Set by
   * the native SQLite and PGlite compositions. Absent, such a save launches a new host, and such
   * a preview reaches a host with no database, which holds it (`database-unprovisioned`).
   */
  readonly attachableDatabase?: true;
  /** Starts the PGlite worker before an attach (`PgliteInfrastructure.ensure`). */
  readonly ensurePglite?: () => Promise<void>;
  /**
   * The database the running reconcile creates while its worker starts, taken once by its first
   * candidate preparation. A first launch (no previous activation or publication) names it with no
   * predecessor and launches its host at once; the host opens it only after `ready` and a full
   * manifest validation. Any other candidate waits for `ready` and reads the database as usual.
   */
  readonly takeFreshPglite?: () => FreshPgliteV1 | undefined;
  readonly resolveShapeActivationRefs?: ProductionHostActivationHandoff["resolveShapeActivationRefs"];
  /**
   * The row rules stored in the accepted record an activation selects, read from
   * accepted history: a publication can be shared between records. Absent when it has none.
   */
  readonly acceptedRowRules?: (
    selector: ProjectPublicationActivationSelector,
  ) => Promise<readonly ShapeRowRule[] | undefined>;
  /**
   * The renames stored in the accepted record an activation selects, read from
   * accepted history as `acceptedRowRules` reads its rules. Absent when it has none.
   */
  readonly acceptedRenames?: (
    selector: ProjectPublicationActivationSelector,
  ) => Promise<readonly ShapeRename[] | undefined>;
  readonly dependencies?: Partial<LocalProcessAdapterDependencies>;
}

export interface ProjectLocalProcessLifecycle {
  readonly deliveryKey?: string;
  inspect(): Promise<ProjectLifecycleInspectResult>;
  /** The launch remains live from command dispatch until the broadcast decision. */
  assertActivationCurrent?(manifest: ProjectRuntimeManifestV1): void;
  settleBroadcast?(
    active: ProjectLifecycleActiveV1,
    outcome: { readonly broadcast: boolean },
  ): void;
  /** Join recovery of a lost host; never redeliver its interrupted successor. */
  recoverHostLoss?(): Promise<void>;
  reportHostLoss?(manifest: ProjectRuntimeManifestV1, cause: unknown): void;
  /** After recovery settles, update the gateway's binding to the same browser selection. */
  onHostRecovered?(
    listener: (active: ProjectLifecycleActiveV1, previous: ProjectLifecycleActiveV1) => void,
  ): void;
  inspectSnapshot?(): Promise<ProjectLifecycleInspectResult>;
  /** The current live image, falling back to the active record, without recovery or observation. */
  readActiveRecord?(): Promise<ProjectLifecycleActiveV1 | undefined>;
  observeActive?(active: ProjectLifecycleActiveV1): Promise<ProjectRuntimeObservation>;
  borrowsPglite?(active: ProjectLifecycleActiveV1): boolean;
  /**
   * `whileActivating` runs once a live host has the successor's line, while it activates (not
   * for a launch): work that must not delay the line and may use the wait for the reply.
   * `durable`: the revision's history write is not yet durable. A live host gets the line marked
   * `awaitDurable`, then the write starts, and a `durable` or `abandon` line follows when it ends;
   * a launch, and any record naming the revision, waits for the write first.
   */
  reconcileAccepted(
    publication: BoundProjectPublication,
    selector: ProjectPublicationActivationSelector,
    transitionObserver?: ProjectLifecycleTransitionObserver,
    deferRecords?: boolean,
    whileActivating?: () => void,
    durable?: ProjectDurableGateV1,
  ): Promise<ProjectLifecycleReconcileResult>;
  reconcileHistorical?(
    publication: BoundProjectPublication,
    selector: ProjectPublicationActivationSelector,
    transitionObserver?: ProjectLifecycleTransitionObserver,
    deferRecords?: boolean,
  ): Promise<ProjectLifecycleReconcileResult>;
  /**
   * The project database's committed activation (`readProjectServiceAcceptedActivation`), or null
   * with no project database or none recorded. Restart compares it with history's newest
   * acknowledged record.
   */
  committedActivation?(): Promise<ProjectCommittedActivationV1 | null>;
  stop(options?: {
    readonly deliveryAlreadyOrdered?: boolean;
  }): Promise<ProjectLifecycleStopResult>;
  withDatabaseCleanup<T>(
    operation: (evidence: ProjectDatabaseCleanupLifecycleEvidenceV1) => Promise<T>,
  ): Promise<T | ProjectLifecycleFailure>;
  /**
   * The project database's latest accepted activation, as this lifecycle last saw it
   * acknowledged; undefined from the start of any other activation attempt, a host loss, or a
   * stop of its image until the next acknowledgement, and while the database's current resource
   * identity differs from the one it was acknowledged on.
   */
  acknowledgedShapeActivation?(): Promise<AcknowledgedShapeActivationV1 | undefined>;
  /**
   * Called as a shape read starts; the returned note takes the read's account of the realized
   * database. When the read found the activation acknowledged at its start, and no activation
   * attempt began meanwhile, that activation's retained entities become known.
   */
  shapeStorageRead?(): (realized: RealizedShapeStorageV1) => Promise<void>;
  /**
   * Early preparation: the publication a delivery activates, sent at the delivery's start (for a
   * save, after history accepted it). The live host child prepares its server execution from it
   * while the service reconciles and binds; the activation's proof decides whether that
   * preparation is adopted. Nothing waits on it, and a failure only skips early preparation.
   */
  prepareEarlyCandidate(publication: BoundProjectPublication): void;
  /**
   * The delivery that sent `publicationRef` ended before its activation: its early candidate, if
   * it is still the one prepared, is discarded.
   */
  discardEarlyCandidate(publicationRef: ProjectPublicationRef): void;
  /**
   * Apply `publication`'s interpreted server candidate as a provisional update of the live host's
   * running generation (`ServerHost.applyPreview`), in order with early preparation and before any
   * later activation decides. Answers a hold as `held` with its reason, the stopped host's fault as `refused`,
   * `unchanged` with nothing changed for a candidate the host already runs, and `reverted` for a
   * replace of the epoch's applied preview that left the saved server running;
   * rejects with any other coded failure, a TypeError for an invalid epoch, or a host-loss error
   * when no host is live or it is lost before answering. An applied candidate's serving assets stay
   * retained until the preview ends. `shape` carries the candidate's renames
   * and row rules to the host's preview views (none by default).
   */
  applyPreview(
    publication: BoundProjectPublication,
    binding: ProjectServiceHostChildPreviewBinding,
    shape?: ProjectServiceHostChildPreviewShape,
  ): Promise<ProjectLocalProcessPreviewOutcomeV1>;
  /**
   * The server record (null: none) and release image the live host child activated for `saved`,
   * at its launch or a successor's commit: the basis a preview apply built against `saved` names.
   * Undefined with no live host, or when its last activation was another publication's.
   */
  previewBasis(
    saved: BoundProjectPublication,
  ): Readonly<{ recordId: string | null; releaseImageId: string }> | undefined;
  /**
   * Abort the preview of `epoch` (`ServerHost.abortPreview`), in the same order. The host runs it
   * once every activation whose successor it received before this abort has settled; an unknown,
   * ended or committed epoch is a no-op, and so is a host no longer live. Rejects with the host's
   * coded failure, a TypeError for an invalid epoch, or a host-loss error when its reply channel
   * has failed or fails before answering.
   */
  abortPreview(epoch: string): Promise<void>;
  /**
   * `listener` runs when an applied preview ends without an abort: `activation` (a release
   * activation aborted it first or committed it), `worker-lost`, or `host-lost` when the host child
   * exits or its reply channel ends.
   */
  onPreviewEnded(
    listener: (epoch: string, reason: ProjectLocalProcessPreviewEndReasonV1) => void,
  ): void;
  /**
   * Apply `projectEnvironment`, the project `.env` entries as they are saved now, to the live
   * host child (`ServerHost.applyEnvironment`), in the order of reconciles, host recovery,
   * early preparation and previews: none of them runs beside it. The target is what a fresh
   * launch would give that child (`hostChildEnvironment`); the change sent is its difference from
   * what the child last applied (its launch's read of the file, then each apply), so a child
   * relaunched on an older file, a name a failed apply left unsettled and a file edited outside a
   * save are all corrected. `serving` names the child the browser's release runs on; absent or
   * gone, the child last launched or activated.
   *
   * Answers `not-running` with no live child (its next launch reads the file); `restart-required`
   * with nothing sent when a changed name is `projectEnvNameNeedsRestart`, when no command
   * reaches the live child, when the child was already reported lost, or when the project has
   * more than one live host process; `in-place` with nothing sent when the child already holds
   * the environment; the host's own answer otherwise. The answer is awaited for the readiness
   * timeout at most: when the command was not delivered, the child ended, or no answer came in
   * time, the child is reported lost as an exited one is (host recovery relaunches it on the saved
   * file) and the answer is `failed` KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN `host-lost`. Never rejects for a failure of the
   * apply, and no answer, count or log of it holds a value.
   */
  applyEnvironment(
    projectEnvironment: Readonly<Record<string, string>>,
    serving?: ProjectRuntimeManifestV1,
  ): Promise<ProjectEnvironmentApplyResultV1>;
}

/**
 * A PGlite database created while a reconcile runs: the worker's binding, recorded at its launch,
 * and its start. A created database holds no activation (`LocalProcessAdapterOptions.takeFreshPglite`).
 */
export interface FreshPgliteV1 {
  readonly binding: BorrowedPgliteBindingV1;
  readonly ready: Promise<void>;
}

/** See {@link ProjectLocalProcessLifecycle.acknowledgedShapeActivation}. */
export interface AcknowledgedShapeActivationV1 {
  /** `shapeEntitiesDigest` of the activated publication's entity declarations. */
  readonly entitiesDigest: string;
  /** The activated publication's entity declarations. */
  readonly entities: readonly EntityStatement[];
  /** Each of `entities` by name, as `shapeEntityCanonicalJson` encodes it. */
  readonly entityJson: ReadonlyMap<string, string>;
  /**
   * Every entity name, lowercased, whose table the database's retained storage may hold: a
   * superset, absent when unknown. Retained storage is written only by an activation, which
   * retains what its predecessor declared and its target does not; a cleanup only removes it.
   */
  readonly retainedEntities?: ReadonlySet<string>;
}

/** A database with no accepted activation retains nothing. */
const NO_RETAINED_ENTITIES: ReadonlySet<string> = Object.freeze(new Set<string>());

/**
 * {@link AcknowledgedShapeActivationV1.retainedEntities} after an activation from `prior` to
 * `target`: what was retained, and every entity `prior` declares that `target` does not (a
 * rename's source too, which keeps it a superset).
 */
function retainedAfterActivation(
  before: ReadonlySet<string>,
  prior: readonly EntityStatement[],
  target: readonly EntityStatement[],
): ReadonlySet<string> {
  const declared = new Set(target.map((entity) => entity.name));
  const removed = prior.filter((entity) => !declared.has(entity.name));
  if (removed.length === 0) return before;
  return Object.freeze(new Set([...before, ...removed.map((entity) => entity.name.toLowerCase())]));
}

/**
 * An acknowledged activation: what the next activation would otherwise read back from the
 * database (its latest accepted activation and that activation's resolved shape ordinals).
 */
interface AcknowledgedActivation extends AcknowledgedShapeActivationV1 {
  readonly manifestDigest: string;
  readonly database: LocalProcessDatabaseResource;
  readonly publication: LocalPublicationBinding;
  readonly shapes: ProductionHostActivationInput["shapes"];
}

export interface LaunchEnvironments {
  readonly inherited: Readonly<Record<string, string | undefined>>;
  /** The `PUBLIC_` names of `inherited` with the project `.env` on top, for the pages. */
  readonly publicEnvironment: Readonly<Record<string, string>>;
}

/**
 * What a fresh launch takes from this thread's `process.env`. With auth enabled, better-auth's own
 * names (`withoutLibraryEnvironment`) are left out of both the child's and the pages' environment,
 * whether or not `openProjectAuth` stripped them from this thread; a project `.env` value of one
 * still reaches both. The host's photo search key (`UNSPLASH_KEY_ENV`) is left out as well: the app's
 * code is not who it is for.
 */
export async function launchEnvironmentsOf(
  authEnabled: boolean,
  projectEnvironment: Readonly<Record<string, string>>,
): Promise<LaunchEnvironments> {
  const { [UNSPLASH_KEY_ENV]: _photoSearchKey, ...inherited } = authEnabled
    ? (await loadProjectAuthModule()).withoutLibraryEnvironment(process.env)
    : process.env;
  return {
    inherited,
    publicEnvironment: publicEnvironmentOf({ ...inherited, ...projectEnvironment }),
  };
}

/**
 * Launches the host child with `PROJECT_SERVICE_HOST_CHILD_CHANNELS`. Its environment is
 * `hostChildEnvironment` of `inheritedEnvironment` and the project `.env` (a `.env` name wins; a
 * child with a managed database gets no PostgreSQL settings from either source), the rule an
 * apply to the live child shares, then the launch's own names. A child with a managed database
 * gets the database credential channel; a PGlite child gets the channel for its database
 * admission. stdin and stdout are ignored and stderr is piped.
 * `KARST_PROJECT_ENVIRONMENT_NAMES` lists the `.env` names: interpreted project modules read
 * only those from `process.env` (`projectEnvironmentNamesFromEnvironment`).
 */
export function launchProjectServiceHostChild(
  launcher: ProcessLauncher,
  input: LocalProcessLaunchInput,
): LaunchedLocalProcess {
  const { effective, names } = hostChildEnvironment({
    inherited: input.inheritedEnvironment,
    projectEnvironment: input.projectEnvironment,
    managedDatabase: input.database !== undefined,
  });
  const [packageRoot, runtimeOnlyPackages, environmentNames] =
    PROJECT_SERVICE_HOST_CHILD_LAUNCH_NAMES;
  const environment = {
    ...effective,
    [packageRoot]: input.projectPackageRoot,
    [runtimeOnlyPackages]: JSON.stringify(input.runtimeOnlyPackages),
    [environmentNames]: JSON.stringify(names),
  };
  const child = launcher.launch({
    program: { kind: "runtime-script", path: input.childEntryPath },
    args: [
      "--project-service-child",
      input.payloadPath,
      input.pidPath,
      input.token,
      input.manifestDigest,
      input.versionId,
      String(input.generation),
    ],
    layout: PROJECT_SERVICE_HOST_CHILD_CHANNELS,
    omit: projectServiceHostChildOmittedChannels(
      input.database !== undefined || input.pglite === true,
    ),
    stderr: "pipe",
    cwd: input.projectRoot,
    env: environment,
  });
  return Object.freeze({
    child,
    ...projectServiceHostChildParentChannels(
      child,
      input.database !== undefined || input.pglite === true,
    ),
  });
}

/**
 * True while the child has recorded neither an exit nor a start failure, as the former
 * `exitCode === null && signalCode === null` check did (Node sets `exitCode` to -2 on a failed
 * spawn, so a child that never started counted as exited).
 */
export function noExitObserved(child: LaunchedProcess): boolean {
  return child.exitState() === undefined;
}

/**
 * Waiters for each child's exit. One reaction on `child.exit` serves all of them and a released
 * waiter is removed. A retained host outlives every successor it activates, so a reaction left on
 * its exit promise would keep that successor's activation state for the host's lifetime.
 */
interface ExitWatch {
  readonly waiters: Set<(code: number | null) => void>;
  exited?: { readonly code: number | null };
}
const EXIT_WATCHES = new WeakMap<LaunchedProcess, ExitWatch>();

/** The child's exit code (`null` after a signal), observed until `release()`. */
function observeExitCode(child: LaunchedProcess): {
  readonly exited: Promise<number | null>;
  release(): void;
} {
  let watch = EXIT_WATCHES.get(child);
  if (watch === undefined) {
    const created: ExitWatch = { waiters: new Set() };
    watch = created;
    EXIT_WATCHES.set(child, created);
    void child.exit.then((exit) => {
      created.exited = { code: exit.code };
      for (const waiter of created.waiters) waiter(exit.code);
      created.waiters.clear();
    });
  }
  const settled = watch.exited;
  if (settled !== undefined) return { exited: Promise.resolve(settled.code), release() {} };
  const { waiters } = watch;
  let waiter!: (code: number | null) => void;
  const exited = new Promise<number | null>((resolve) => {
    waiter = resolve;
  });
  waiters.add(waiter);
  return {
    exited,
    release: () => {
      waiters.delete(waiter);
    },
  };
}

/**
 * The host executor's disposition for an activated successor (`ModuleExecutionDisposition.kind`):
 * `updated` when the running interpreter instance was updated in place.
 */
export type RuntimeSuccessorExecutionDispositionV1 = "none" | "created" | "reused" | "updated";

/** KST_SERVER_STATE_RESET: the successor's new generation started fresh interpreted server state. */
export interface RuntimeSuccessorStateResetV1 {
  readonly code: "KST_SERVER_STATE_RESET";
  readonly fault: "system";
  readonly reason: string;
  readonly message: string;
  readonly repair: {
    readonly id: "accept-server-state-reset";
    readonly params: {
      readonly reason: string;
      readonly previousRecordId: string;
      readonly nextRecordId: string;
      readonly detail: string;
    };
  };
}

function ownStateReset(value: unknown): RuntimeSuccessorStateResetV1 {
  const row = exactKeys(
    value,
    ["code", "fault", "reason", "message", "repair"],
    "runtime successor state reset",
  );
  const repair = exactKeys(row.repair, ["id", "params"], "runtime successor state reset repair");
  const params = exactKeys(
    repair.params,
    ["reason", "previousRecordId", "nextRecordId", "detail"],
    "runtime successor state reset params",
  );
  if (
    row.code !== "KST_SERVER_STATE_RESET" ||
    row.fault !== "system" ||
    typeof row.reason !== "string" ||
    typeof row.message !== "string" ||
    repair.id !== "accept-server-state-reset" ||
    params.reason !== row.reason ||
    typeof params.previousRecordId !== "string" ||
    typeof params.nextRecordId !== "string" ||
    typeof params.detail !== "string"
  ) {
    throw new TypeError("runtime successor state reset is malformed");
  }
  return value as RuntimeSuccessorStateResetV1;
}

interface RuntimeSuccessorReplyV1 {
  readonly processId: number;
  readonly activationDigest: `b3:${string}`;
  readonly hostIncarnation: string;
  readonly releaseImageId: string;
  readonly acceptedSelector: ProductionHostActivationInput["acceptedSelector"];
  readonly executionDisposition: RuntimeSuccessorExecutionDispositionV1;
  /** Why the successor's interpreted server state started fresh (KST_SERVER_STATE_RESET), when it did. */
  readonly stateReset?: RuntimeSuccessorStateResetV1;
  /** The host's opaque server-side value (`ServerHostActivationReceiptV1.serverSide`). */
  readonly serverSide: string;
}

function ownRuntimeSuccessorReply(
  value: unknown,
  expected: Readonly<{
    token: string;
    generation: number;
    manifestDigest: string;
    versionId: string;
    activationDigest: string;
    releaseImageId: string;
    acceptedSelector: ProductionHostActivationInput["acceptedSelector"];
  }>,
): RuntimeSuccessorReplyV1 {
  const requiredKeys = [
    "revision",
    "ok",
    "token",
    "generation",
    "manifestDigest",
    "activationDigest",
    "processId",
    "receipt",
  ] as const;
  let row: Record<string, unknown>;
  try {
    row = exactKeys(value, requiredKeys, "runtime successor reply", ["message"]);
  } catch (error) {
    const actualKeys =
      value !== null && typeof value === "object" && !Array.isArray(value)
        ? Object.keys(value).sort()
        : [];
    const message =
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      "message" in value &&
      typeof value.message === "string"
        ? `; child message: ${value.message}`
        : "";
    throw new Error(
      `runtime successor reply keys are invalid (expected ${requiredKeys.join(",")}; actual ${actualKeys.join(",")})${message}`,
      { cause: error },
    );
  }
  // `ok: false` after the host commit is an ambiguous transport/finalization
  // outcome, not an activation refusal. An exact receipt remains authoritative.
  if (
    row.revision !== 1 ||
    (row.ok !== true && row.ok !== false) ||
    row.token !== expected.token ||
    row.generation !== expected.generation ||
    row.manifestDigest !== expected.manifestDigest ||
    row.activationDigest !== expected.activationDigest ||
    !Number.isSafeInteger(row.processId) ||
    (row.processId as number) < 1
  ) {
    throw new Error("runtime successor reply differs from the candidate authority");
  }
  const receipt = exactKeys(
    row.receipt,
    [
      "revision",
      "versionId",
      "releaseImageId",
      "hostIncarnation",
      "execution",
      "serverSide",
      "acceptedSelector",
    ],
    "runtime successor activation receipt",
  );
  const execution = exactKeys(
    receipt.execution,
    [
      "kind",
      "serverExecutionImageId",
      ...(receipt.execution !== null &&
      typeof receipt.execution === "object" &&
      "kind" in receipt.execution &&
      receipt.execution.kind !== "none"
        ? ["instanceId"]
        : []),
    ],
    "runtime successor execution disposition",
    ["interpreterInstanceId", "stateReset"],
  );
  const selector = exactKeys(
    receipt.acceptedSelector,
    ["head", "acceptedRevisionId", "acceptedRecordId"],
    "runtime successor accepted selector",
  );
  const head = exactKeys(
    selector.head,
    ["sessionId", "walEpoch", "seq", "projectId"],
    "runtime successor head",
  );
  const selected = expected.acceptedSelector;
  if (
    receipt.revision !== 2 ||
    receipt.versionId !== expected.versionId ||
    typeof receipt.serverSide !== "string" ||
    receipt.serverSide.length === 0 ||
    receipt.releaseImageId !== expected.releaseImageId ||
    typeof receipt.hostIncarnation !== "string" ||
    receipt.hostIncarnation.length === 0 ||
    (execution.kind !== "none" &&
      execution.kind !== "created" &&
      execution.kind !== "reused" &&
      execution.kind !== "updated") ||
    (execution.stateReset !== undefined && execution.kind === "none") ||
    typeof execution.serverExecutionImageId !== "string" ||
    (execution.kind === "none"
      ? !isReleaseImageId(execution.serverExecutionImageId) &&
        !isCanonicalId("sei1_b3:", execution.serverExecutionImageId)
      : !isCanonicalId("sei1_b3:", execution.serverExecutionImageId)) ||
    (execution.kind !== "none" &&
      (typeof execution.instanceId !== "string" || execution.instanceId.length === 0)) ||
    (execution.interpreterInstanceId !== undefined &&
      (typeof execution.interpreterInstanceId !== "string" ||
        execution.interpreterInstanceId.length === 0)) ||
    selector.acceptedRevisionId !== selected.acceptedRevisionId ||
    selector.acceptedRecordId !== selected.acceptedRecordId ||
    head.sessionId !== selected.head.sessionId ||
    head.walEpoch !== selected.head.walEpoch ||
    head.seq !== selected.head.seq ||
    head.projectId !== selected.head.projectId
  ) {
    throw new Error("runtime successor activation receipt differs from the selected publication");
  }
  const stateReset =
    execution.stateReset === undefined ? undefined : ownStateReset(execution.stateReset);
  return Object.freeze({
    processId: row.processId as number,
    activationDigest: row.activationDigest as `b3:${string}`,
    hostIncarnation: receipt.hostIncarnation,
    releaseImageId: receipt.releaseImageId,
    acceptedSelector: selected,
    executionDisposition: execution.kind as RuntimeSuccessorExecutionDispositionV1,
    ...(stateReset === undefined ? {} : { stateReset }),
    serverSide: receipt.serverSide,
  });
}

const CHILD_PROGRESS_POINTS = new Set<LocalProcessLifecycleCheckpoint>([
  "database-open-before",
  "database-open-after",
  "shape-activation-insert-before",
  "shape-activation-insert-conflict",
  "shape-listen-ready",
  "process-manifest-before",
  "process-manifest-after",
  "successor-host-activated",
  "successor-reply-before",
  "early-discard-before",
]);

async function forwardChildProgress(
  launched: LaunchedLocalProcess,
  bootManifest: LocalProcessResourceManifestV2,
  manifestForGeneration: (generation: number) => LocalProcessResourceManifestV2 | undefined,
  checkpoint: LocalProcessAdapterDependencies["checkpoint"],
): Promise<void> {
  const progress = launched.progress;
  const acknowledgement = launched.progressAcknowledgement;
  if (progress === undefined && acknowledgement === undefined) return;
  if (progress === undefined || acknowledgement === undefined) {
    throw new TypeError("local process checkpoint channels must be present together");
  }
  await serveProjectServiceHostChildCheckpoints(progress, acknowledgement, async (evidence) => {
    if (checkpoint === undefined) {
      throw new TypeError("local process child reported a checkpoint its launch did not request");
    }
    const row = exactKeys(
      evidence,
      ["revision", "point", "token", "manifestDigest", "versionId", "generation", "processId"],
      "local process checkpoint evidence",
    );
    const manifest =
      typeof row.generation === "number" ? manifestForGeneration(row.generation) : undefined;
    if (
      row.revision !== 1 ||
      typeof row.point !== "string" ||
      !CHILD_PROGRESS_POINTS.has(row.point as LocalProcessLifecycleCheckpoint) ||
      manifest === undefined ||
      row.token !== manifest.token ||
      row.manifestDigest !== manifest.manifestDigest ||
      row.versionId !== manifest.acceptedVersionId ||
      row.generation !== manifest.generation ||
      row.processId !== launched.child.processId
    ) {
      throw new TypeError("local process checkpoint evidence differs from the exact launch");
    }
    const point = row.point as LocalProcessLifecycleCheckpoint;
    await checkpoint(point, manifest);
    return projectServiceHostChildCheckpointChallenge(bootManifest.token, point);
  });
}

const NODE_DEPENDENCIES: LocalProcessAdapterDependencies = Object.freeze({
  launch: (input: LocalProcessLaunchInput) =>
    launchProjectServiceHostChild(nodeProcessLauncher, input),
  processLauncher: nodeProcessLauncher,
  now: () => Date.now(),
  sleep: async (milliseconds: number) => delay(milliseconds),
  processIdentity: nodeProcessIdentity,
  httpEndpoints: nodeHttpEndpoints,
});

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

export type LocalPublicationBinding = ProjectPublicationBindingV1 & {
  readonly acceptedHead: FinalProjectHeadV2;
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly acceptedRecordId: `aprr3_b3:${string}`;
};

function ownManagedDatabase(value: unknown): LocalProcessManagedPostgresBindingV1 {
  const row = exactKeys(
    value,
    [
      "kind",
      "projectInstanceId",
      "resourceManifestDigest",
      "host",
      "port",
      "user",
      "password",
      "database",
    ],
    "managed database connection",
  );
  const binding = ownManagedDatabaseManifest({
    kind: row.kind,
    projectInstanceId: row.projectInstanceId,
    resourceManifestDigest: row.resourceManifestDigest,
    host: row.host,
    port: row.port,
    user: row.user,
    database: row.database,
  });
  if (typeof row.password !== "string" || !/^[0-9a-f]{64}$/u.test(row.password)) {
    throw new TypeError("managed database password is invalid");
  }
  return Object.freeze({ ...binding, password: row.password });
}

function managedDatabaseManifestOf(
  connection: LocalProcessManagedPostgresBindingV1,
): LocalProcessManagedPostgresManifestBindingV1 {
  const { password: _password, ...manifest } = connection;
  return ownManagedDatabaseManifest(manifest);
}

const ownManifest = ownLocalProcessManifest;

/**
 * Re-derive the retained PGlite authority from exact application manifests.
 * The application owns only a borrowed worker binding; the infrastructure
 * ledger owns and proves the physical data directory separately.
 */
export async function proveManifestBoundPgliteResource(
  _projectRoot: string,
  values: readonly ProjectRuntimeManifestV1[],
): Promise<LocalProcessDatabaseResource> {
  const manifests = values.map(ownManifest);
  const pglite = manifests
    .map((manifest) => manifest.resources.database)
    .filter(
      (resource): resource is Extract<LocalProcessDatabaseResource, { kind: "borrowed-pglite" }> =>
        resource.kind === "borrowed-pglite",
    );
  if (pglite.length === 0) return Object.freeze({ kind: "absent" });
  if (
    pglite.length !==
    manifests.filter((manifest) => manifest.resources.database.kind !== "absent").length
  ) {
    throw new TypeError("retained manifests select different database vehicles");
  }
  const expected = pglite[0]!;
  for (const resource of pglite.slice(1)) {
    if (
      resource.projectInstanceId !== expected.projectInstanceId ||
      resource.resourceManifestDigest !== expected.resourceManifestDigest
    ) {
      throw new TypeError("retained PGlite manifests name different physical databases");
    }
  }
  return expected;
}

export type ManifestBoundProcessState =
  | { readonly kind: "absent"; readonly processRecord: boolean }
  | {
      readonly kind: "live";
      readonly processId: number;
      readonly processRecord: boolean;
      readonly owner: LocalProcessLaunchOwnerV1;
    };

function localProcessPaths(projectRoot: string, manifest: LocalProcessResourceManifestV2) {
  const candidateDirectory = join(
    projectRoot,
    ".karst/runtime/application",
    localProcessCandidateName(manifest.generation, manifest.token),
  );
  return {
    candidateDirectory,
    payloadPath: join(candidateDirectory, "publication.json"),
    pidPath: join(dirname(candidateDirectory), `.host-${manifest.token}`, "process.json"),
    launchOwnerPath: join(
      dirname(candidateDirectory),
      `.host-${manifest.token}`,
      "launch-owner.json",
    ),
  };
}

/** Prove the manifest's process at the project's current location. */
export async function proveManifestBoundProcessState(
  value: ProjectRuntimeManifestV1,
  options: Readonly<{
    readonly requireProcessRecord: boolean;
    readonly projectRoot: string;
    readonly dependencies?: Pick<LocalProcessAdapterDependencies, "processIdentity">;
  }>,
): Promise<ManifestBoundProcessState> {
  const manifest = ownManifest(value);
  const paths = localProcessPaths(options.projectRoot, manifest);
  const dependencies = options.dependencies ?? NODE_DEPENDENCIES;
  const [ownerValue, processValue] = await Promise.all([
    readJson(paths.launchOwnerPath),
    readJson(paths.pidPath),
  ]);
  let candidatePresent = true;
  try {
    const observed = await lstat(paths.candidateDirectory);
    if (
      !observed.isDirectory() ||
      observed.isSymbolicLink() ||
      (await realpath(paths.candidateDirectory)) !== resolve(paths.candidateDirectory)
    ) {
      throw new TypeError("local process candidate directory identity is invalid");
    }
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    candidatePresent = false;
  }
  if (ownerValue === null) {
    if (processValue !== null)
      throw new TypeError("process record exists without durable launch ownership");
    if (candidatePresent)
      throw new TypeError("candidate directory exists without durable launch ownership");
    return Object.freeze({ kind: "absent", processRecord: false });
  }
  const owner = ownLaunchOwner(ownerValue, manifest);
  let processRecord = false;
  if (processValue !== null) {
    const row = exactKeys(processValue, ["revision", "token", "processId"], "process identity");
    if (row.revision !== 1 || row.token !== manifest.token || row.processId !== owner.processId) {
      throw new TypeError("process record differs from durable launch ownership");
    }
    processRecord = true;
  } else if (options.requireProcessRecord) {
    throw new TypeError("durable process record is missing for a published lifecycle phase");
  }
  const observed = await dependencies.processIdentity.of(owner.processId);
  if (observed === null) return Object.freeze({ kind: "absent", processRecord });
  if (!sameProcessIdentity(owner, observed)) {
    throw new TypeError("live process identity differs from durable launch ownership");
  }
  const command = await dependencies.processIdentity.commandLine(owner.processId);
  if (
    command === null ||
    !command.includes(manifest.token) ||
    !command.includes(
      join(
        dirname(paths.candidateDirectory),
        localProcessCandidateName(owner.generation, owner.token),
        "publication.json",
      ),
    ) ||
    !command.includes(owner.manifestDigest) ||
    !command.includes(owner.versionId)
  ) {
    throw new TypeError("live process command differs from durable launch ownership");
  }
  return Object.freeze({
    kind: "live",
    processId: owner.processId,
    processRecord,
    owner,
  });
}

function ownReadiness(value: unknown): LocalProcessReadinessReceiptV2 {
  const row = exactKeys(
    value,
    [
      "adapter",
      "projectRoot",
      "lease",
      "generation",
      "publicationRef",
      "acceptedVersionId",
      "manifestDigest",
      "evidence",
      "acceptedHead",
      "acceptedRevisionId",
      "acceptedRecordId",
    ],
    "readiness receipt",
  );
  if (row.adapter !== LOCAL_PROCESS_ADAPTER || !Number.isSafeInteger(row.generation)) {
    throw new TypeError("readiness envelope is invalid");
  }
  const evidence = exactKeys(
    row.evidence,
    ["kind", "endpoint", "responder", "absence"],
    "readiness evidence",
    ["managedDatabase", "pglite", "sqlite", "httpStatus", "basis"],
  );
  const responder = exactKeys(
    evidence.responder,
    [
      "revision",
      "token",
      "processId",
      "generation",
      "manifestDigest",
      "versionId",
      "activationDigest",
    ],
    "readiness responder",
  );
  const absence = exactKeys(
    evidence.absence,
    ["database", "schema", "container"],
    "readiness absence",
  );
  const managedDatabase =
    evidence.managedDatabase === undefined
      ? undefined
      : (() => {
          const binding = exactKeys(
            evidence.managedDatabase,
            ["projectInstanceId", "resourceManifestDigest"],
            "readiness managed database",
          );
          const projectInstanceId = parseProjectInstanceId(binding.projectInstanceId);
          if (
            !projectInstanceId.ok ||
            typeof binding.resourceManifestDigest !== "string" ||
            !B3.test(binding.resourceManifestDigest)
          ) {
            throw new TypeError("readiness managed database is invalid");
          }
          return Object.freeze({
            projectInstanceId: projectInstanceId.value,
            resourceManifestDigest: binding.resourceManifestDigest as `b3:${string}`,
          });
        })();
  const pglite =
    evidence.pglite === undefined ? undefined : ownBorrowedPgliteBinding(evidence.pglite);
  const sqlite =
    evidence.sqlite === undefined ? undefined : ownBorrowedSqliteBinding(evidence.sqlite);
  if ([managedDatabase, pglite, sqlite].filter((vehicle) => vehicle !== undefined).length > 1) {
    throw new TypeError("readiness evidence names two database vehicles");
  }
  const expectedAbsence: {
    readonly database: boolean;
    readonly schema: boolean;
    readonly container: boolean;
  } =
    managedDatabase !== undefined
      ? { database: false, schema: false, container: false }
      : pglite !== undefined || sqlite !== undefined
        ? { database: false, schema: false, container: true }
        : { database: true, schema: true, container: true };
  if (
    evidence.kind !== LOCAL_PROCESS_READINESS ||
    !(
      (evidence.httpStatus === 200 && evidence.basis === undefined) ||
      (evidence.httpStatus === undefined && evidence.basis === "activation-reply")
    ) ||
    responder.revision !== 2 ||
    !Number.isSafeInteger(responder.processId) ||
    (responder.processId as number) < 1 ||
    !Number.isSafeInteger(responder.generation) ||
    (responder.generation as number) < 1 ||
    typeof responder.token !== "string" ||
    !TOKEN.test(responder.token) ||
    typeof responder.manifestDigest !== "string" ||
    !B3.test(responder.manifestDigest) ||
    typeof responder.versionId !== "string" ||
    responder.versionId.length === 0 ||
    !isCanonicalId("b3:", responder.activationDigest) ||
    Object.entries(expectedAbsence).some(([key, expected]) => absence[key] !== expected)
  ) {
    throw new TypeError("readiness evidence is invalid");
  }
  return Object.freeze({
    adapter: LOCAL_PROCESS_ADAPTER,
    projectRoot: ownString(row.projectRoot, "readiness.projectRoot"),
    lease: ownLease(row.lease),
    generation: row.generation as number,
    publicationRef: ownString(row.publicationRef, "readiness.publicationRef"),
    acceptedVersionId: ownString(row.acceptedVersionId, "readiness.acceptedVersionId"),
    acceptedHead: ownHead(row.acceptedHead, "readiness.acceptedHead"),
    acceptedRevisionId: ownAcceptedRevisionId(
      row.acceptedRevisionId,
      "readiness.acceptedRevisionId",
    ),
    acceptedRecordId: ownAcceptedRecordId(row.acceptedRecordId, "readiness.acceptedRecordId"),
    manifestDigest: ownString(row.manifestDigest, "readiness.manifestDigest"),
    evidence: Object.freeze({
      kind: LOCAL_PROCESS_READINESS,
      endpoint: ownString(evidence.endpoint, "evidence.endpoint"),
      responder: Object.freeze({
        revision: 2 as const,
        token: responder.token,
        processId: responder.processId as number,
        generation: responder.generation as number,
        manifestDigest: responder.manifestDigest,
        versionId: responder.versionId,
        activationDigest: responder.activationDigest as `b3:${string}`,
      }),
      ...(evidence.basis === "activation-reply"
        ? { basis: "activation-reply" as const }
        : { httpStatus: 200 as const }),
      absence: Object.freeze(expectedAbsence),
      ...(managedDatabase === undefined ? {} : { managedDatabase }),
      ...(pglite === undefined ? {} : { pglite }),
      ...(sqlite === undefined ? {} : { sqlite }),
    }),
  });
}

function readinessDatabaseCorresponds(
  manifest: LocalProcessResourceManifestV2,
  readiness: LocalProcessReadinessReceiptV2,
): boolean {
  const database = manifest.resources.database;
  if (database.kind === "borrowed-sqlite") {
    return (
      readiness.evidence.managedDatabase === undefined &&
      readiness.evidence.pglite === undefined &&
      readiness.evidence.sqlite?.projectInstanceId === database.projectInstanceId &&
      readiness.evidence.sqlite.resourceManifestDigest === database.resourceManifestDigest
    );
  }
  if (readiness.evidence.sqlite !== undefined) return false;
  if (database.kind === "borrowed-pglite") {
    return (
      readiness.evidence.managedDatabase === undefined &&
      readiness.evidence.pglite !== undefined &&
      readiness.evidence.pglite.binding.projectInstanceId === database.projectInstanceId &&
      readiness.evidence.pglite.resourceManifestDigest === database.resourceManifestDigest &&
      readiness.evidence.pglite.binding.incarnation === database.incarnation &&
      readiness.evidence.pglite.binding.manifestDigest === database.workerManifestDigest
    );
  }
  if (database.kind === "borrowed-managed-postgres") {
    return (
      readiness.evidence.pglite === undefined &&
      readiness.evidence.managedDatabase?.projectInstanceId === database.projectInstanceId &&
      readiness.evidence.managedDatabase.resourceManifestDigest === database.resourceManifestDigest
    );
  }
  return (
    readiness.evidence.managedDatabase === undefined && readiness.evidence.pglite === undefined
  );
}

function ownActive(value: unknown) {
  const row = exactKeys(value, ["publication", "manifest", "readiness"], "active runtime");
  const publication = ownPublication(row.publication);
  const manifest = ownManifest(row.manifest);
  const readiness = ownReadiness(row.readiness);
  if (
    publication.acceptedVersionId !== manifest.acceptedVersionId ||
    publication.acceptedVersionId !== readiness.acceptedVersionId ||
    publication.publicationRef !== manifest.publicationRef ||
    publication.publicationRef !== readiness.publicationRef ||
    !sameLease(readiness.lease, manifest.lease) ||
    readiness.generation !== manifest.generation ||
    readiness.manifestDigest !== manifest.manifestDigest ||
    readiness.evidence.responder.token !== manifest.token ||
    readiness.evidence.responder.processId < 1 ||
    readiness.evidence.responder.generation !== manifest.generation ||
    readiness.evidence.responder.manifestDigest !== manifest.manifestDigest ||
    readiness.evidence.responder.versionId !== manifest.acceptedVersionId ||
    readiness.evidence.endpoint !== `http://${manifest.endpoint.host}:${manifest.endpoint.port}` ||
    !readinessDatabaseCorresponds(manifest, readiness)
  ) {
    throw new TypeError("active runtime publication, manifest, and readiness do not correspond");
  }
  if (
    !sameFinalProjectHeadV2(publication.acceptedHead, manifest.acceptedHead) ||
    !sameFinalProjectHeadV2(publication.acceptedHead, readiness.acceptedHead) ||
    publication.acceptedRevisionId !== manifest.acceptedRevisionId ||
    publication.acceptedRevisionId !== readiness.acceptedRevisionId ||
    publication.acceptedRecordId !== manifest.acceptedRecordId ||
    publication.acceptedRecordId !== readiness.acceptedRecordId
  ) {
    throw new TypeError("active runtime accepted selector values do not correspond");
  }
  return Object.freeze({ publication, manifest, readiness });
}

function ownRecord(value: unknown): ProjectLifecycleRecordV2 {
  const row = exactKeys(
    value,
    ["format", "projectRoot", "lease", "generation", "phase"],
    "lifecycle record",
  );
  if (row.format !== 2 || !Number.isSafeInteger(row.generation) || (row.generation as number) < 1) {
    throw new TypeError("lifecycle record identity is invalid");
  }
  const phase = row.phase as Record<string, unknown> | null;
  if (
    phase === null ||
    typeof phase !== "object" ||
    Array.isArray(phase) ||
    typeof phase.kind !== "string"
  ) {
    throw new TypeError("lifecycle phase is invalid");
  }
  let ownedPhase: ProjectLifecycleRecordV2["phase"];
  if (phase.kind === "stopped") {
    exactKeys(phase, ["kind"], "stopped phase", ["lastAccepted", "retainedManifests"]);
    if (phase.retainedManifests !== undefined && !Array.isArray(phase.retainedManifests)) {
      throw new TypeError("stopped retained manifests are invalid");
    }
    ownedPhase = Object.freeze({
      kind: "stopped" as const,
      ...(phase.lastAccepted === undefined
        ? {}
        : { lastAccepted: ownPublication(phase.lastAccepted) }),
      ...(phase.retainedManifests === undefined
        ? {}
        : {
            retainedManifests: Object.freeze(
              (phase.retainedManifests as unknown[]).map(ownManifest),
            ),
          }),
    });
  } else if (phase.kind === "bootstrapping") {
    exactKeys(phase, ["kind", "candidateGeneration", "publication"], "bootstrapping phase", [
      "previousActive",
      "previousPublication",
      "retainedManifests",
    ]);
    if (phase.previousActive !== undefined && phase.previousPublication !== undefined) {
      throw new TypeError("bootstrap predecessor authority is ambiguous");
    }
    if (phase.retainedManifests !== undefined && !Array.isArray(phase.retainedManifests)) {
      throw new TypeError("bootstrap retained manifests are invalid");
    }
    if (!Number.isSafeInteger(phase.candidateGeneration))
      throw new TypeError("candidate generation is invalid");
    ownedPhase = Object.freeze({
      kind: "bootstrapping" as const,
      candidateGeneration: phase.candidateGeneration as number,
      publication: ownPublication(phase.publication),
      ...(phase.previousActive === undefined
        ? {}
        : { previousActive: ownActive(phase.previousActive) }),
      ...(phase.previousPublication === undefined
        ? {}
        : { previousPublication: ownPublication(phase.previousPublication) }),
      ...(phase.retainedManifests === undefined
        ? {}
        : {
            retainedManifests: Object.freeze(
              (phase.retainedManifests as unknown[]).map(ownManifest),
            ),
          }),
    });
  } else if (phase.kind === "activating") {
    exactKeys(phase, ["kind", "candidate", "publication"], "activating phase", [
      "previousActive",
      "previousPublication",
    ]);
    if (phase.previousActive !== undefined && phase.previousPublication !== undefined) {
      throw new TypeError("activating predecessor authority is ambiguous");
    }
    ownedPhase = Object.freeze({
      kind: "activating" as const,
      candidate: ownManifest(phase.candidate),
      publication: ownPublication(phase.publication),
      ...(phase.previousActive === undefined
        ? {}
        : { previousActive: ownActive(phase.previousActive) }),
      ...(phase.previousPublication === undefined
        ? {}
        : { previousPublication: ownPublication(phase.previousPublication) }),
    });
  } else if (phase.kind === "active") {
    exactKeys(
      phase,
      phase.retiring === undefined ? ["kind", "active"] : ["kind", "active", "retiring"],
      "active phase",
    );
    ownedPhase = Object.freeze({
      kind: "active" as const,
      active: ownActive(phase.active),
      ...(phase.retiring === undefined ? {} : { retiring: ownActive(phase.retiring) }),
    });
  } else throw new TypeError("lifecycle phase kind is unsupported");
  const projectRoot = ownString(row.projectRoot, "record.projectRoot");
  const lease = ownLease(row.lease);
  if (
    ownedPhase.kind === "activating" &&
    ownedPhase.publication.acceptedVersionId !== ownedPhase.candidate.acceptedVersionId
  ) {
    throw new TypeError("activating publication and candidate version do not correspond");
  }
  return Object.freeze({
    format: 2 as const,
    projectRoot,
    lease,
    generation: row.generation as number,
    phase: ownedPhase,
  });
}

const LIFECYCLE_CODEC: AtomicEnvelopeCodec<ProjectLifecycleRecordV2> = Object.freeze({
  format: 2,
  kind: "project-local-process-lifecycle",
  maxBytes: 1_000_000,
  own: ownRecord,
});

/**
 * The ledger record this process last read or wrote, by ledger path. Only the mutation-lease
 * holder writes the ledger and every lifecycle operation verifies that lease first, so the
 * record matches the file without reading it again. `version` orders a read that started before
 * a later write: its older result is not cached.
 */
const LIFECYCLE_RECORDS = new Map<
  string,
  { version: number; record?: ProjectLifecycleRecordV2 | null }
>();

export class FsProjectLifecycleStore implements ProjectLifecycleStore {
  readonly #store: FsAtomicEnvelopeStore<ProjectLifecycleRecordV2>;
  readonly #key: string;
  readonly serializationKey: string;

  constructor(readonly path: string) {
    this.#key = resolve(path);
    this.serializationKey = `fs:${this.#key}`;
    this.#store = new FsAtomicEnvelopeStore(path, LIFECYCLE_CODEC);
  }

  #entry(): { version: number; record?: ProjectLifecycleRecordV2 | null } {
    let entry = LIFECYCLE_RECORDS.get(this.#key);
    if (entry === undefined) LIFECYCLE_RECORDS.set(this.#key, (entry = { version: 0 }));
    return entry;
  }

  #remember(record: ProjectLifecycleRecordV2 | null | undefined): void {
    const entry = this.#entry();
    entry.version += 1;
    if (record === undefined) delete entry.record;
    else entry.record = record;
  }

  async read(): Promise<ProjectLifecycleRecordV2 | null> {
    const entry = this.#entry();
    if (entry.record !== undefined) return entry.record;
    const version = entry.version;
    const record = await this.#store.read();
    if (entry.version === version) entry.record = record;
    return record;
  }

  async write(record: ProjectLifecycleRecordV2, expectedGeneration: number | null) {
    // The compare-and-swap basis stays a file read: a mismatch drops the cached record.
    const current = await this.#store.read();
    if ((current?.generation ?? null) !== expectedGeneration) {
      this.#remember(undefined);
      return "generation-mismatch" as const;
    }
    try {
      if (current === null) {
        const created = await this.#store.createNew(record);
        if (created.kind !== "created") {
          this.#remember(undefined);
          return "generation-mismatch" as const;
        }
      } else {
        await this.#store.replace(record);
      }
    } catch (error) {
      this.#remember(undefined);
      throw error;
    }
    this.#remember(ownRecord(record));
    return "written" as const;
  }
}

export class MemoryProjectLifecycleStore implements ProjectLifecycleStore {
  #record: ProjectLifecycleRecordV2 | null;
  readonly serializationKey: string;

  constructor(initial: ProjectLifecycleRecordV2 | null = null) {
    this.serializationKey = `memory:${++MEMORY_STORE_SEQUENCE}`;
    this.#record = initial;
  }

  async read() {
    return this.#record;
  }
  async write(record: ProjectLifecycleRecordV2, expectedGeneration: number | null) {
    if ((this.#record?.generation ?? null) !== expectedGeneration)
      return "generation-mismatch" as const;
    this.#record = ownRecord(record);
    return "written" as const;
  }
}

let MEMORY_STORE_SEQUENCE = 0;

function leaseBinding(lease: ProjectMutationLease): ProjectLeaseBindingV1 {
  if (lease.ownershipToken === undefined || !/^[0-9a-f]{8}$/u.test(lease.ownershipToken)) {
    throw new TypeError("project mutation lease does not expose exact acquisition ownership");
  }
  return Object.freeze({
    root: ".",
    socketPath: relative(lease.root, lease.socketPath),
    dev: lease.identity.dev,
    ino: lease.identity.ino,
    ownershipToken: lease.ownershipToken,
  });
}

function within(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return (
    rel !== "" && rel !== ".." && !rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)
  );
}

/** Whether a local process record exists as a regular file, without reading its contents. */
async function recordExists(path: string): Promise<boolean> {
  try {
    const directory = await exactDirectory(dirname(path));
    try {
      const file = await nodeOwnedDirectory.open(
        directory,
        basename(path),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        if (!(await file.stat()).isFile())
          throw new TypeError("local process record is not a regular file");
        return true;
      } finally {
        await file.close();
      }
    } finally {
      await directory.close();
    }
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

async function readJson(path: string): Promise<unknown> {
  try {
    const directory = await exactDirectory(dirname(path));
    try {
      const file = await nodeOwnedDirectory.open(
        directory,
        basename(path),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        if (!(await file.stat()).isFile())
          throw new TypeError("local process record is not a regular file");
        return JSON.parse(await file.readFile("utf8")) as unknown;
      } finally {
        await file.close();
      }
    } finally {
      await directory.close();
    }
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

const exactDirectory = openOwnedDirectory;

async function mkdir(path: string, options: { mode: number }): Promise<void> {
  const directory = await exactDirectory(dirname(path));
  try {
    await mkdirFs(nodeOwnedDirectory.pathWithin(directory, basename(path)), options);
    await directory.sync();
  } finally {
    await directory.close();
  }
}

/** Base64 of `bytes`, read in place. */
function base64Of(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

async function writePayload(path: string, payload: LocalProcessPayload): Promise<void> {
  const directory = await exactDirectory(dirname(path));
  try {
    const file = await nodeOwnedDirectory.open(
      directory,
      basename(path),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await file.writeFile(`${JSON.stringify(payload)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await directory.sync();
  } finally {
    await directory.close();
  }
}

function ownProcessIdentity(value: unknown, at: string): LocalProcessIdentityV1 {
  const row = exactKeys(value, ["processId", "startTime", "executable"], at);
  const executable = exactKeys(row.executable, ["path", "identity"], `${at}.executable`);
  const identity = exactKeys(
    executable.identity,
    ["dev", "ino", "mode"],
    `${at}.executable.identity`,
  );
  if (
    !Number.isSafeInteger(row.processId) ||
    (row.processId as number) < 1 ||
    typeof row.startTime !== "string" ||
    !/^\d+$/u.test(row.startTime) ||
    typeof executable.path !== "string" ||
    executable.path.length === 0 ||
    ![identity.dev, identity.ino, identity.mode].every(
      (entry) => Number.isSafeInteger(entry) && (entry as number) >= 0,
    )
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  return Object.freeze({
    processId: row.processId as number,
    startTime: row.startTime,
    executable: Object.freeze({
      path: basename(executable.path),
      identity: Object.freeze({
        dev: identity.dev as number,
        ino: identity.ino as number,
        mode: identity.mode as number,
      }),
    }),
  });
}

function ownLaunchOwner(
  value: unknown,
  manifest?: LocalProcessResourceManifestV2,
): LocalProcessLaunchOwnerV1 {
  const row = exactKeys(
    value,
    [
      "revision",
      "token",
      "manifestDigest",
      "versionId",
      "generation",
      "processId",
      "startTime",
      "executable",
    ],
    "launch owner",
  );
  const identity = ownProcessIdentity(
    {
      processId: row.processId,
      startTime: row.startTime,
      executable: row.executable,
    },
    "launch owner identity",
  );
  if (
    row.revision !== 1 ||
    typeof row.token !== "string" ||
    !TOKEN.test(row.token) ||
    (manifest !== undefined && row.token !== manifest.token) ||
    typeof row.manifestDigest !== "string" ||
    !B3.test(row.manifestDigest) ||
    typeof row.versionId !== "string" ||
    row.versionId.length === 0 ||
    !Number.isSafeInteger(row.generation) ||
    (row.generation as number) < 1 ||
    (manifest !== undefined && (row.generation as number) > manifest.generation)
  ) {
    throw new TypeError("launch owner differs from the exact runtime manifest");
  }
  return Object.freeze({
    revision: 1,
    token: row.token,
    manifestDigest: row.manifestDigest,
    versionId: row.versionId,
    generation: row.generation as number,
    ...identity,
  });
}

function sameProcessIdentity(left: LocalProcessIdentityV1, right: LocalProcessIdentityV1): boolean {
  return (
    left.processId === right.processId &&
    left.startTime === right.startTime &&
    basename(left.executable.path) === basename(right.executable.path) &&
    sameOwnedFile(left.executable.identity, right.executable.identity)
  );
}

function sameLease(left: ProjectLeaseBindingV1, right: ProjectLeaseBindingV1): boolean {
  return (
    left.dev === right.dev && left.ino === right.ino && left.ownershipToken === right.ownershipToken
  );
}

/** The database resource identity a candidate on these bindings names. */
function databaseResourceOf(
  managedDatabase: LocalProcessManagedPostgresManifestBindingV1 | undefined,
  pglite: BorrowedPgliteBindingV1 | undefined,
  sqlite: BorrowedSqliteBindingV1 | undefined,
): LocalProcessDatabaseResource {
  return managedDatabase !== undefined
    ? Object.freeze({
        kind: "borrowed-managed-postgres" as const,
        projectInstanceId: managedDatabase.projectInstanceId,
        resourceManifestDigest: managedDatabase.resourceManifestDigest,
      })
    : pglite !== undefined
      ? Object.freeze({
          kind: "borrowed-pglite" as const,
          projectInstanceId: pglite.binding.projectInstanceId,
          resourceManifestDigest: pglite.resourceManifestDigest,
          incarnation: pglite.binding.incarnation,
          workerManifestDigest: pglite.binding.manifestDigest,
        })
      : sqlite !== undefined
        ? Object.freeze({
            kind: "borrowed-sqlite" as const,
            projectInstanceId: sqlite.projectInstanceId,
            resourceManifestDigest: sqlite.resourceManifestDigest,
          })
        : Object.freeze({ kind: "absent" as const });
}

function sameDatabaseResource(
  left: LocalProcessDatabaseResource,
  right: LocalProcessDatabaseResource,
): boolean {
  return canonicalDigest(left) === canonicalDigest(right);
}

/**
 * Stops the exact host process `pid`. A child this parent still holds (`live` with the same pid
 * and no exit observed) is asked to exit by ending its activation-command and lifeline channels;
 * the identity is then polled for 2 s, and only that held child is sent SIGKILL and polled for
 * 2 s more. A recovered child gets no signal: its lifeline closed with its original parent. An
 * unproved identity is refused while it is alive.
 */
export async function stopExactHostProcess(
  input: Readonly<{
    pid: number;
    owner: LocalProcessLaunchOwnerV1 | null;
    exact: boolean;
    live?: Readonly<{ child: LaunchedProcess; lifeline: Writable; activationCommand?: Writable }>;
  }>,
  dependencies: Pick<LocalProcessAdapterDependencies, "processIdentity" | "now" | "sleep">,
): Promise<void> {
  const { pid, owner, live } = input;
  const retainedHandle =
    live !== undefined && live.child.processId === pid && noExitObserved(live.child);
  if (!input.exact && !retainedHandle) {
    const observed = await dependencies.processIdentity.of(pid);
    if (observed !== null) throw new Error("refusing an unproved or substituted process identity");
    return;
  }
  if (retainedHandle) {
    // The child reads its activation-command pipe on a libuv worker thread, and
    // process.exit waits for that blocking read: end it with the lifeline, or the
    // graceful exit never completes and the stop below falls through to SIGKILL.
    live.activationCommand?.end();
    live.lifeline.end();
  }
  const deadline = dependencies.now() + 2_000;
  let stopped = false;
  while (dependencies.now() < deadline) {
    const observed = await dependencies.processIdentity.of(pid);
    if (observed === null) {
      stopped = true;
      break;
    }
    if (owner !== null && !sameProcessIdentity(owner, observed)) {
      throw new Error("process identity was substituted during exact stop");
    }
    await dependencies.sleep(20);
  }
  if (!stopped && retainedHandle) {
    live.child.kill("SIGKILL");
    const killDeadline = dependencies.now() + 2_000;
    while (dependencies.now() < killDeadline) {
      const observed = await dependencies.processIdentity.of(pid);
      if (observed === null) {
        stopped = true;
        break;
      }
      if (owner !== null && !sameProcessIdentity(owner, observed)) {
        throw new Error("process identity was substituted during exact kill");
      }
      await dependencies.sleep(20);
    }
  }
  if (!stopped) {
    throw new Error("recovered local process did not terminate through its parent lifeline");
  }
}

/**
 * The project environment of one live host child. `held` is what it last applied
 * (`AppliedHostEnvironmentV1`): its launch's, then each apply's. `publicEnvironment` is the
 * `PUBLIC_` subset its server code serves ({@link localProcessPublicEnvironment}): the launch's,
 * then each successful apply's. `managedDatabase` is the launch's, which decides the PostgreSQL
 * names its environment never holds.
 */
interface LiveHostEnvironment {
  held: AppliedHostEnvironmentV1;
  publicEnvironment: Readonly<Record<string, string>>;
  readonly managedDatabase: boolean;
}

/**
 * How a project environment change reached the app (`ProjectLocalProcessLifecycle.applyEnvironment`),
 * as the Secrets reply carries it (`SecretsAppliedV1`). `failed` holds a diagnostic code and a
 * reason token; no member holds a value.
 */
export type ProjectEnvironmentAppliedV1 =
  | {
      readonly outcome:
        | "in-place"
        | "generation"
        | "no-server-code"
        | "not-running"
        | "restart-required";
    }
  | { readonly outcome: "failed"; readonly code: string; readonly reason: string };

export interface ProjectEnvironmentApplyResultV1 {
  /**
   * How the change reached the live host child. An apply the host answered with anything but
   * `failed` also replaced that child's `PUBLIC_` snapshot ({@link localProcessPublicEnvironment})
   * and, when the host renewed it, its server-side value ({@link localProcessServerSide}); a save
   * compares both with the served record's to decide whether to promote the served release again
   * for open pages (`savedEnvironmentApply`).
   */
  readonly applied: ProjectEnvironmentAppliedV1;
}

// Adapter instances are short lived across same-process service recovery, so
// retain the exact launched-process handle by its project-scoped durable owner
// path. A token-only/global absence check would let another project's live
// child contaminate this project's freshness decision.
const LOCAL_PROCESS_CHILDREN = new Map<
  string,
  Readonly<{
    child: LaunchedProcess;
    lifeline: Writable;
    hostStaticIdentity: string;
    /** What this child holds of the project environment; an apply replaces its members. */
    environment: LiveHostEnvironment;
    activationCommand?: Writable;
    activationReply?: Readable;
    activationReader?: ReturnType<typeof createChildJsonLineReader>;
    /** Its activation reader's preview lines. */
    previews?: HostPreviewReplies;
    progressFailure?: Promise<never>;
  }>
>();

/** Why a preview applied on the live host ended without its owner aborting it. */
export type ProjectLocalProcessPreviewEndReasonV1 =
  | ProjectServiceHostChildPreviewEndReason
  /** The host child exited or its reply channel ended: the preview ended with it. */
  | "host-lost";

/**
 * A preview apply's answer: applied; nothing to apply (the host already runs the candidate's
 * server: the saved one, or the epoch's applied preview); `reverted`, a replace of the epoch's
 * applied preview that applied neither it nor the candidate (the saved server runs); `held`, a
 * preview the host held with nothing changed; or the child's coded refusal (the host's stop fault,
 * KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN).
 */
export type ProjectLocalProcessPreviewOutcomeV1 =
  | Readonly<{ kind: "applied" }>
  | Readonly<{ kind: "unchanged" }>
  | Readonly<{ kind: "reverted" }>
  | Readonly<{ kind: "held"; reason: PreviewHeldReason }>
  | Readonly<{ kind: "refused"; diagnostic: ProjectServiceHostChildFailureDiagnostic }>;

type PreviewResultLine = Extract<ProjectServiceHostChildPreviewLine, { kind: "preview-result" }>;
type DatabaseAttachedLine = Extract<
  ProjectServiceHostChildPreviewLine,
  { kind: "database-attached" }
>;
type EnvironmentAppliedLine = Extract<
  ProjectServiceHostChildPreviewLine,
  { kind: "environment-applied" }
>;
type ResourcesLine = Extract<ProjectServiceHostChildPreviewLine, { kind: "resources" }>;

function validPreviewEpoch(epoch: unknown): boolean {
  return (
    typeof epoch === "string" &&
    epoch.length > 0 &&
    epoch.length <= PROJECT_SERVICE_HOST_CHILD_PREVIEW_EPOCH_LIMIT
  );
}

function invalidPreviewEpoch(): TypeError {
  return new TypeError(
    `a preview epoch is a non-empty string of at most ${PROJECT_SERVICE_HOST_CHILD_PREVIEW_EPOCH_LIMIT} characters`,
  );
}

/** A preview command the child answered with a failure that is no hold. */
function previewFailure(failure: ProjectServiceHostChildFailureDiagnostic): Error {
  return new LocalProcessChildFailureError(
    failure.code,
    failure.fault,
    failure.message,
    undefined,
    failure.repair,
  );
}

/**
 * One live host child's preview lines. Answers reach their commands' waiters in order per epoch;
 * the preview the host reports applied holds its service-side retention (`release`) until it ends:
 * an abort's answer, a reported end (`preview-ended`), or host loss.
 */
export class HostPreviewReplies implements ProjectServiceHostChildPreviewSink {
  readonly #waiters = new Map<
    string,
    {
      readonly op: "apply" | "abort";
      readonly release?: () => void;
      readonly resolve: (line: PreviewResultLine) => void;
      readonly reject: (error: Error) => void;
    }[]
  >();
  /** `database-attach` commands awaiting their answers, in command order. */
  readonly #attachWaiters: {
    readonly resolve: (line: DatabaseAttachedLine) => void;
    readonly reject: (error: Error) => void;
  }[] = [];
  /** `environment-apply` commands awaiting their answers, in command order. */
  readonly #environmentWaiters: {
    readonly resolve: (line: EnvironmentAppliedLine) => void;
    readonly reject: (error: Error) => void;
  }[] = [];
  /**
   * `resources` commands awaiting their answers, by id: an answer that arrives after its waiter
   * gave up finds none and is dropped, so it never answers a later command.
   */
  readonly #resourceWaiters = new Map<
    number,
    { readonly resolve: (line: ResourcesLine) => void; readonly reject: (error: Error) => void }
  >();
  #applied: { readonly epoch: string; readonly release: () => void } | undefined;
  #failure: Error | undefined;
  readonly listeners = new Set<
    (epoch: string, reason: ProjectLocalProcessPreviewEndReasonV1) => void
  >();

  /** Why the reply channel failed, once it has: no answer arrives after it. */
  get failure(): Error | undefined {
    return this.#failure;
  }

  /** The answer to the command about to be written; an applied answer takes over `release`. */
  expect(epoch: string, op: "apply" | "abort", release?: () => void): Promise<PreviewResultLine> {
    if (this.#failure !== undefined) {
      release?.();
      return Promise.reject(hostLossError(`preview host lost: ${this.#failure.message}`));
    }
    return new Promise((resolve, reject) => {
      const queue = this.#waiters.get(epoch) ?? [];
      queue.push({ op, ...(release === undefined ? {} : { release }), resolve, reject });
      this.#waiters.set(epoch, queue);
    });
  }

  /** The answer to the `database-attach` command about to be written. */
  expectAttach(): Promise<DatabaseAttachedLine> {
    if (this.#failure !== undefined)
      return Promise.reject(hostLossError(`preview host lost: ${this.#failure.message}`));
    return new Promise((resolve, reject) => this.#attachWaiters.push({ resolve, reject }));
  }

  /** The answer to the `environment-apply` command about to be written. */
  expectEnvironment(): Promise<EnvironmentAppliedLine> {
    if (this.#failure !== undefined)
      return Promise.reject(hostLossError(`preview host lost: ${this.#failure.message}`));
    return new Promise((resolve, reject) => this.#environmentWaiters.push({ resolve, reject }));
  }

  /** The answer to the `resources` command `id` about to be written; `forget` drops its waiter. */
  expectResources(id: number): { readonly answer: Promise<ResourcesLine>; forget(): void } {
    const answer =
      this.#failure !== undefined
        ? Promise.reject(hostLossError(`resources host lost: ${this.#failure.message}`))
        : new Promise<ResourcesLine>((resolve, reject) =>
            this.#resourceWaiters.set(id, { resolve, reject }),
          );
    return { answer, forget: () => this.#resourceWaiters.delete(id) };
  }

  line(line: ProjectServiceHostChildPreviewLine): void {
    if (this.#failure !== undefined) return;
    if (line.kind === "resources") {
      const waiter = this.#resourceWaiters.get(line.id);
      this.#resourceWaiters.delete(line.id);
      waiter?.resolve(line);
      return;
    }
    if (line.kind === "environment-applied") {
      const waiter = this.#environmentWaiters.shift();
      if (waiter === undefined) workCount("project-service.preview.reply-unexpected");
      waiter?.resolve(line);
      return;
    }
    if (line.kind === "database-attached") {
      const waiter = this.#attachWaiters.shift();
      if (waiter === undefined) workCount("project-service.preview.reply-unexpected");
      waiter?.resolve(line);
      return;
    }
    if (line.kind === "preview-ended") {
      if (this.#applied?.epoch === line.epoch) this.#endApplied();
      this.#notify(line.epoch, line.reason);
      return;
    }
    const queue = this.#waiters.get(line.epoch);
    const waiter = queue?.shift();
    if (queue?.length === 0) this.#waiters.delete(line.epoch);
    if (waiter === undefined || waiter.op !== line.op) {
      // No command awaits it: the child answered something this service never asked.
      workCount("project-service.preview.reply-unexpected");
      waiter?.release?.();
      waiter?.reject(new Error(`preview ${line.op} answer for ${line.epoch} is out of order`));
      return;
    }
    if (line.op === "apply") {
      if (line.ok && line.unchanged === true) waiter.release?.();
      else if (line.ok && line.reverted === true) {
        // The epoch's applied preview ended in the replace.
        if (this.#applied?.epoch === line.epoch) this.#endApplied();
        waiter.release?.();
      } else if (line.ok) {
        this.#endApplied();
        this.#applied = { epoch: line.epoch, release: waiter.release ?? (() => undefined) };
      } else waiter.release?.();
    } else if (this.#applied?.epoch === line.epoch) {
      // The host ends the key whatever its abort answered.
      this.#endApplied();
    }
    waiter.resolve(line);
  }

  ended(error: Error): void {
    if (this.#failure !== undefined) return;
    this.#failure = error;
    for (const queue of this.#waiters.values())
      for (const waiter of queue) {
        waiter.release?.();
        waiter.reject(hostLossError(`preview host lost: ${error.message}`));
      }
    this.#waiters.clear();
    for (const waiter of [
      ...this.#attachWaiters.splice(0),
      ...this.#environmentWaiters.splice(0),
      ...this.#resourceWaiters.values(),
    ])
      waiter.reject(hostLossError(`preview host lost: ${error.message}`));
    this.#resourceWaiters.clear();
    const applied = this.#applied;
    if (applied === undefined) return;
    this.#endApplied();
    this.#notify(applied.epoch, "host-lost");
  }

  #endApplied(): void {
    const applied = this.#applied;
    this.#applied = undefined;
    applied?.release();
  }

  #notify(epoch: string, reason: ProjectLocalProcessPreviewEndReasonV1): void {
    for (const listener of [...this.listeners]) listener(epoch, reason);
  }
}
/**
 * Each host child's number in this thread, given when Resources first reads it: its Resources key,
 * never its OS pid.
 */
const HOST_LAUNCHES = new WeakMap<LaunchedProcess, number>();
let hostLaunches = 0;
let resourcesCommands = 0;

/**
 * Each live host child of the project at `karstDirectory`, asked once on its command channel for
 * its own CPU time and resident memory (`resources`), beside any activation in progress. An answer
 * that does not arrive within `timeoutMs` of the request (writing it included), or a child no
 * command reaches, is `not-reported`.
 */
export async function localProcessHostResources(
  karstDirectory: string,
  timeoutMs: number,
): Promise<ProcessReadingRowV1[]> {
  const runtimeRoot = join(karstDirectory, "runtime", "application");
  // A host that took a successor is listed under each launch owner path it served.
  const hosts = new Map<
    LaunchedProcess,
    NonNullable<ReturnType<typeof LOCAL_PROCESS_CHILDREN.get>>
  >();
  for (const [launchOwnerPath, host] of LOCAL_PROCESS_CHILDREN)
    if (within(runtimeRoot, launchOwnerPath) && noExitObserved(host.child))
      hosts.set(host.child, host);
  return Promise.all(
    [...hosts.values()].map(async (host): Promise<ProcessReadingRowV1> => {
      let launch = HOST_LAUNCHES.get(host.child);
      if (launch === undefined) HOST_LAUNCHES.set(host.child, (launch = ++hostLaunches));
      const row = { key: `app-server-${String(launch)}`, label: "App server" };
      const missing = (detail: string): ProcessReadingRowV1 => ({
        ...row,
        reading: { missing: "not-reported", detail },
      });
      if (host.activationCommand === undefined || host.previews === undefined)
        return missing("no command channel");
      return {
        ...row,
        reading: await askHostResources(
          host.activationCommand,
          host.previews,
          ++resourcesCommands,
          timeoutMs,
        ),
      };
    }),
  );
}

/**
 * One host child's `resources` answer to command `id` on `command`, stamped with the time it
 * arrived; `not-reported` when it does not arrive within `timeoutMs` of the request (writing it
 * included) or the channel fails.
 */
export async function askHostResources(
  command: Writable,
  previews: HostPreviewReplies,
  id: number,
  timeoutMs: number,
): Promise<ProcessReadingV1> {
  const expected = previews.expectResources(id);
  // Its first handler now: a lost host refuses it already, or before the write completes.
  void expected.answer.catch(() => undefined);
  try {
    const line = await answerWithin(
      writeJsonLine(command, { revision: 1, kind: "resources", id }).then(() => expected.answer),
      timeoutMs,
    );
    if (line === undefined)
      return { missing: "not-reported", detail: `no answer within ${String(timeoutMs)} ms` };
    return { cpuMicros: line.cpuMicros, rssBytes: line.rssBytes, readAt: readingClock() };
  } catch {
    return { missing: "not-reported", detail: "its command channel failed" };
  } finally {
    expected.forget();
  }
}

/** Per runtime root, the live activation candidate holding its serving assets. */
const LOCAL_PROCESS_SERVING_ASSETS = new Map<string, string>();
function servingAssetRevisionOf(runtimeRoot: string, generation: number): string {
  return `${runtimeRoot}\0${generation}`;
}
const LOCAL_PROCESS_SUCCESSORS = new Map<string, string>();
const LOCAL_PROCESS_ACTIVE_MANIFESTS = new Map<string, string>();
const EXPECTED_HOST_EXITS = new WeakSet<LaunchedProcess>();
/** Each watched host child's loss report (`#watchHost`): what its exit or a failed channel calls. */
const HOST_LOSS_REPORTS = new WeakMap<LaunchedProcess, (cause: unknown) => void>();
const ACTIVATION_ROWS = new WeakMap<
  LaunchedProcess,
  {
    manifestDigest: string;
    completion: Promise<void>;
    failed: boolean;
  }
>();

/** This attempt stays held until an explicit retry or a service restart. */
function hostLossError(detail: string): Error {
  const diagnostic = projectLifecycleFailure("runtime-unproved", detail, false, "permanent");
  return Object.assign(new Error(detail), {
    code: diagnostic.code,
    fault: diagnostic.fault,
    repair: diagnostic.repair,
    candidateDisposition: "permanent" as const,
  });
}

/**
 * The publication, server NF record (null: none) and release image each live host child last
 * activated, at its launch or a successor's commit. The record is the basis of the next
 * shared-host server successor message; record and image are a preview's basis
 * ({@link ProjectLocalProcessLifecycle.previewBasis}). `serverSide` is the host's value for a
 * successor's commit, or the one an environment apply renewed; a launch reports none, so its
 * publication's is unknown until then.
 */
const LOCAL_PROCESS_SERVER_RECORDS = new WeakMap<
  LaunchedProcess,
  Readonly<{
    publicationRef: string;
    recordId: string | null;
    releaseImageId: string;
    serverSide?: string;
  }>
>();

const NO_HOST_IDS: ReadonlySet<string> = new Set();

/**
 * The content ids each live host child retains for certain, the base of its next line: `active`,
 * the ids of the last image it replied active for (its boot's at launch), emptied by a refused or
 * lost successor, since its host may have switched to it before the child refused; and
 * `inFlight`, a successor line's ids from just before its write until its reply settles. `early`
 * names the ids of the last early line written since the last successor or discard line: the host
 * holds them until the next successor line has taken its content, so that successor relies on them
 * when it activates the same candidate. A relaunched host is a new child and retains nothing.
 */
const LOCAL_PROCESS_HOST_IDS = new WeakMap<
  LaunchedProcess,
  {
    active: ReadonlySet<string>;
    inFlight: ReadonlySet<string> | undefined;
    early?: ReadonlySet<string> | undefined;
  }
>();

/**
 * The base of an early or preview line to `child`: the ids it retains however an in-flight
 * successor settles (the live image's set, intersected with the in-flight successor's). No early or
 * preview content enters it; only the successor line after an early line relies on that line's.
 */
function candidateHostBase(child: LaunchedProcess): ReadonlySet<string> {
  const ids = LOCAL_PROCESS_HOST_IDS.get(child);
  if (ids === undefined) return NO_HOST_IDS;
  const inFlight = ids.inFlight;
  return inFlight === undefined
    ? ids.active
    : new Set([...ids.active].filter((id) => inFlight.has(id)));
}

/**
 * The `PUBLIC_` environment of the live host child serving `manifest` in the project at
 * `projectRoot` (manifest paths are project-relative): the subset of the environment that child
 * was launched with (this process's, with the launch's `.env` read on top) or last applied
 * (`ProjectLocalProcessLifecycle.applyEnvironment`), so the project document and the child's
 * server worker read the same values. A successor on a retained child reads that child's
 * snapshot. Undefined once the child is gone.
 */
export function localProcessPublicEnvironment(
  projectRoot: string,
  manifest: LocalProcessResourceManifestV2,
): Readonly<Record<string, string>> | undefined {
  return LOCAL_PROCESS_CHILDREN.get(localProcessPaths(projectRoot, manifest).launchOwnerPath)
    ?.environment.publicEnvironment;
}

/**
 * The opaque server-side value (`ServerHostActivationReceiptV1.serverSide`) of the publication
 * `publicationRef` the live host child serving `manifest` last activated; undefined when that
 * child activated another publication since, was launched with it, or is gone.
 */
export function localProcessServerSide(
  projectRoot: string,
  manifest: LocalProcessResourceManifestV2,
  publicationRef: string,
): string | undefined {
  const child = LOCAL_PROCESS_CHILDREN.get(
    localProcessPaths(projectRoot, manifest).launchOwnerPath,
  )?.child;
  const record = child === undefined ? undefined : LOCAL_PROCESS_SERVER_RECORDS.get(child);
  return record?.publicationRef === publicationRef ? record.serverSide : undefined;
}

/**
 * The database each live host child launched without one has attached (`database-attach`): its
 * host-static identity with that database, and the binding. The child keeps it until it exits; a
 * manifest names it from the first save that needs the database.
 */
interface AttachedHostDatabase {
  readonly hostStaticIdentity: string;
  readonly pglite?: BorrowedPgliteBindingV1;
  readonly sqlite?: BorrowedSqliteBindingV1;
}
const LOCAL_PROCESS_ATTACHED_DATABASES = new WeakMap<LaunchedProcess, AttachedHostDatabase>();

/** A `database-unprovisioned` hold: the host could not attach the database a preview needs. */
function databaseUnprovisionedHold(): ProjectLocalProcessPreviewOutcomeV1 {
  workCount("project-service.preview.refused.database-unprovisioned");
  return Object.freeze({ kind: "held", reason: "database-unprovisioned" });
}

/** Generations whose manifest stays available to child checkpoints. */
const PROGRESS_MANIFEST_GENERATIONS = 8;
const APPLICATION_PORT_ATTEMPTS = 8;

export class NodeLocalProcessAdapter implements ProjectRuntimeProfileAdapter {
  readonly kind = LOCAL_PROCESS_ADAPTER;
  readonly #runtimeRoot: string;
  readonly #lease: ProjectLeaseBindingV1;
  readonly #dependencies: LocalProcessAdapterDependencies;
  readonly #children = LOCAL_PROCESS_CHILDREN;
  /**
   * Publications handed in for the reconcile in progress, and its database predecessor's, each
   * with the exact selector it was handed for.
   */
  readonly #handed: ProjectPublicationActivationBinding[] = [];
  /** The current reconcile's work for the wait on its live host's reply (`handPublication`). */
  #whileActivating: (() => void) | undefined;
  /** The current reconcile's history write that its activation waits for (`handPublication`). */
  #durable: ProjectDurableGateV1 | undefined;
  /**
   * The publication a host of this adapter last replied active for, at a launch or a successor,
   * with its selector. Kept across host loss: recovery reconciles the served record.
   */
  #lastActive: ProjectPublicationActivationBinding | undefined;
  /**
   * The publication `#lastActive` held before the latest activation replaced it: the retiring
   * record, which database cleanup validates after that activation.
   */
  #retiring: ProjectPublicationActivationBinding | undefined;
  readonly #ownedCandidates = new Map<string, OwnedFileIdentity>();
  readonly #sharedSuccessorByPrior = LOCAL_PROCESS_SUCCESSORS;
  readonly #progressManifestByGeneration = new Map<number, LocalProcessResourceManifestV2>();
  readonly #timeoutMs: number;
  readonly #pollMs: number;
  readonly #mintToken: () => string;
  readonly #tenantId: string;
  readonly #publisher: ProductionHostActivationPublisher;
  readonly #childEntryPath: string;
  readonly #hostStaticBase: Readonly<Record<string, unknown>>;
  readonly #installationEpoch: () => string;
  #historicalSelector: ProjectPublicationActivationSelector | undefined;
  #activation:
    | { manifest: LocalProcessResourceManifestV2; child: LaunchedProcess; failure?: Error }
    | undefined;
  #onHostLoss: ((manifest: LocalProcessResourceManifestV2, error: Error) => void) | undefined;
  #recoveryEndpoint: LocalProcessResourceManifestV2["endpoint"] | undefined;
  #activationRow: { manifestDigest: string; completion: Promise<void> } | undefined;
  /**
   * The last accepted activation this lifecycle saw become the project database's latest: a
   * live host's activation-row acknowledgement, or a fresh host's readiness when its boot had no
   * predecessor or its predecessor was this record (a boot of a record whose row exists writes
   * nothing); never a recovery relaunch. Every activation attempt clears it before it can write,
   * and only that attempt can set it again (`#activationAttempt`); a host loss or a stop of its
   * image clears it too. The next attempt on the same database resource identity takes its
   * predecessor and prior shape ordinals from it instead of reading them back. A database changed
   * outside this lifecycle under the same identity (a file copied over SQLite) is not observed
   * here: the host's activation transaction refuses the stale predecessor (KST_DATABASE_EXECUTION_FAILED).
   */
  #acknowledged: AcknowledgedActivation | undefined;
  /** The client files the anonymous perimeter scan last passed, by content id. */
  #perimeterScanned: ReadonlySet<string> = new Set();
  #activationAttempt = 0;
  #applicationPortAttempt = 0;
  #applicationPortCollision = false;
  /** The candidate last sent to the live host as `prepare-candidate`, with its asset retention. */
  #early: { readonly publicationRef: ProjectPublicationRef; readonly assets: string } | undefined;
  /** The fresh database the last candidate names, and whether its start has settled. */
  #fresh: (FreshPgliteV1 & { settled: boolean }) | undefined;
  /** The launch owner of the host this adapter last activated: early candidates go to it. */
  #liveLaunchOwner: string | undefined;
  /** Early sends in order; an activation's successor line is written after them. */
  #earlyTail: Promise<void> = Promise.resolve();
  #previewOrdinal = 0;

  /** See {@link ProjectLocalProcessLifecycle.prepareEarlyCandidate}. */
  prepareEarlyCandidate(publication: BoundProjectPublication): void {
    this.#earlyTail = this.#earlyTail
      .then(() => this.#prepareEarlyCandidate(publication))
      .catch(() => workCount("project-service.early-candidate.failed"));
  }

  /** See {@link ProjectLocalProcessLifecycle.discardEarlyCandidate}. */
  discardEarlyCandidate(publicationRef: ProjectPublicationRef): void {
    this.#earlyTail = this.#earlyTail
      .then(() => this.#endEarlyCandidate(publicationRef))
      .catch(() => workCount("project-service.early-candidate.failed"));
  }

  /** The live host, when one is live to prepare or preview on. */
  #liveHost() {
    const host =
      this.#liveLaunchOwner === undefined ? undefined : this.#children.get(this.#liveLaunchOwner);
    return host !== undefined &&
      host.activationCommand !== undefined &&
      host.activationReply !== undefined &&
      noExitObserved(host.child)
      ? host
      : undefined;
  }

  /**
   * A candidate line's material, as `prepare-candidate` and `preview-apply` carry it, computed when
   * the line is written: the accepted server artifact with every id outside `child`'s base inline
   * and the publication's serving assets retained under `assets`, and its server NF record against
   * `basis` (the live record, or null for every unit).
   */
  #candidateMaterial(
    publication: BoundProjectPublication,
    assets: string,
    child: LaunchedProcess,
    basis: string | null,
  ) {
    const successor = candidateServerSuccessorBytes(publication, basis);
    const wire = earlyProductionDeployArtifactWire(publication, assets, candidateHostBase(child));
    return {
      ids: wire.ids,
      line: {
        artifact: wire.wire,
        ...(successor === undefined
          ? {}
          : { serverSuccessorJson: Buffer.from(successor).toString("utf8") }),
      },
    };
  }

  async #prepareEarlyCandidate(publication: BoundProjectPublication): Promise<void> {
    const publicationRef = publication.receipt.publicationRef;
    // A prepare of the candidate last prepared is skipped.
    if (this.#early?.publicationRef === publicationRef) return;
    const host = this.#liveHost();
    if (host === undefined) {
      workCount("project-service.early-candidate.skipped.host");
      return;
    }
    // On SQLite a candidate that needs the database attaches it first, so its Worker boots on
    // SQLite's dialect and its activation adopts it (one booted before an attach is not adopted).
    // PGlite keeps the launch's dialect: its save's attach, queued by `prepareCandidate` after
    // this line, does not hold this line behind the PGlite worker's start.
    if (
      this.options.sqliteDatabase !== undefined &&
      publicationNeedsProjectDatabase(publication.receipt)
    )
      await this.#attachDatabase(host, "save");
    // The host discards its older preparation itself when the new one arrives.
    await this.#endEarlyCandidate();
    const assets = `early:${publicationRef}`;
    this.#early = Object.freeze({ publicationRef, assets });
    // The units the live record holds stay out only while no successor is in flight: one in
    // flight may move the host's record either way.
    const basis =
      LOCAL_PROCESS_HOST_IDS.get(host.child)?.inFlight === undefined
        ? (LOCAL_PROCESS_SERVER_RECORDS.get(host.child)?.recordId ?? null)
        : null;
    const material = this.#candidateMaterial(publication, assets, host.child, basis);
    const hostIds = LOCAL_PROCESS_HOST_IDS.get(host.child);
    if (hostIds !== undefined) hostIds.early = material.ids;
    await writeJsonLine(host.activationCommand!, {
      revision: 1,
      kind: "prepare-candidate",
      ...material.line,
    });
    workCount("project-service.early-candidate.sent");
  }

  readonly #previewEndedListeners: ((
    epoch: string,
    reason: ProjectLocalProcessPreviewEndReasonV1,
  ) => void)[] = [];
  readonly #previewEnded = (epoch: string, reason: ProjectLocalProcessPreviewEndReasonV1): void => {
    for (const listener of [...this.#previewEndedListeners]) {
      try {
        listener(epoch, reason);
      } catch {
        workCount("project-service.preview.listener-failed");
      }
    }
  };

  /** See {@link ProjectLocalProcessLifecycle.applyPreview}. */
  applyPreview(
    publication: BoundProjectPublication,
    binding: ProjectServiceHostChildPreviewBinding,
    shape: ProjectServiceHostChildPreviewShape = NO_PREVIEW_SHAPE,
  ): Promise<ProjectLocalProcessPreviewOutcomeV1> {
    if (!validPreviewEpoch(binding.epoch)) return Promise.reject(invalidPreviewEpoch());
    // The line is written in order on the tail; its answer is awaited off it.
    const sent = this.#earlyTail.then(() => this.#sendPreviewApply(publication, binding, shape));
    this.#earlyTail = sent.then(
      () => undefined,
      () => undefined,
    );
    return sent.then(({ answer }) => answer);
  }

  /** See {@link ProjectLocalProcessLifecycle.previewBasis}. */
  previewBasis(
    saved: BoundProjectPublication,
  ): Readonly<{ recordId: string | null; releaseImageId: string }> | undefined {
    const host = this.#liveHost();
    const activated = host === undefined ? undefined : LOCAL_PROCESS_SERVER_RECORDS.get(host.child);
    return activated?.publicationRef === saved.receipt.publicationRef
      ? Object.freeze({ recordId: activated.recordId, releaseImageId: activated.releaseImageId })
      : undefined;
  }

  /** See {@link ProjectLocalProcessLifecycle.abortPreview}. */
  abortPreview(epoch: string): Promise<void> {
    if (!validPreviewEpoch(epoch)) return Promise.reject(invalidPreviewEpoch());
    const sent = this.#earlyTail.then(() => this.#sendPreviewAbort(epoch));
    this.#earlyTail = sent.then(
      () => undefined,
      () => undefined,
    );
    return sent.then(({ answer }) => answer);
  }

  /** See {@link ProjectLocalProcessLifecycle.onPreviewEnded}. */
  onPreviewEnded(listener: (epoch: string, reason: ProjectLocalProcessPreviewEndReasonV1) => void) {
    this.#previewEndedListeners.push(listener);
  }

  async #sendPreviewApply(
    publication: BoundProjectPublication,
    binding: ProjectServiceHostChildPreviewBinding,
    shape: ProjectServiceHostChildPreviewShape,
  ): Promise<{ readonly answer: Promise<ProjectLocalProcessPreviewOutcomeV1> }> {
    const host = this.#liveHost();
    if (host?.previews === undefined) throw hostLossError("no live host to apply a preview on");
    if (host.previews.failure !== undefined)
      throw hostLossError(`preview host lost: ${host.previews.failure.message}`);
    const publicationRef = publication.receipt.publicationRef;
    // Retained until the preview ends, as an early candidate's are until its activation.
    const assets = `preview:${++this.#previewOrdinal}:${publicationRef}`;
    let held = true;
    const release = (): void => {
      if (!held) return;
      held = false;
      releaseServingAssets(assets);
    };
    // A first server's preview boots its candidate as a provisional generation, whose code may
    // reach the database as it loads: attached before the apply, so the generation has a port. A
    // candidate with no interpreted record (a collection alone) boots no generation: the host
    // holds it, and nothing attaches.
    if (
      binding.basis.recordId === null &&
      acceptedServerArtifactFromPublication(publication).serverRecordId !== undefined &&
      (await this.#attachDatabase(host, "preview")) === "failed"
    ) {
      // The attach awaited the host: its channel may have failed meanwhile.
      const lost = host.previews.failure as Error | undefined;
      if (lost !== undefined) throw hostLossError(`preview host lost: ${lost.message}`);
      return { answer: Promise.resolve(databaseUnprovisionedHold()) };
    }
    host.previews.listeners.add(this.#previewEnded);
    let answer: Promise<PreviewResultLine>;
    try {
      const line = {
        revision: 1,
        kind: "preview-apply",
        epoch: binding.epoch,
        callId: binding.callId,
        basis: { recordId: binding.basis.recordId, releaseImageId: binding.basis.releaseImageId },
        // As a channel successor supplies its activation's pins: the running activation's may
        // be absent (no operation rows) while the candidate's operations need its own.
        artifactPins: publicationArtifactPins(publication),
        // Against the saved record the preview is decided on; the host refuses another.
        ...this.#candidateMaterial(publication, assets, host.child, binding.basis.recordId).line,
        shape: { renames: shape.renames, rowRules: shape.rowRules },
      };
      answer = host.previews.expect(binding.epoch, "apply", release);
      // A failed write rejects it too, with no one awaiting it yet.
      void answer.catch(() => undefined);
      await this.#writePreviewLine(host, line);
    } catch (error) {
      release();
      throw error;
    }
    return {
      answer: answer.then((result): ProjectLocalProcessPreviewOutcomeV1 => {
        if (result.ok)
          return Object.freeze({
            kind:
              result.unchanged === true
                ? "unchanged"
                : result.reverted === true
                  ? "reverted"
                  : "applied",
          });
        // A held preview is expected: counted, never a host failure row.
        if ("held" in result) {
          workCount(`project-service.preview.refused.${result.held}`);
          return Object.freeze({ kind: "held", reason: result.held });
        }
        if (!result.refused) throw previewFailure(result.failure);
        workCount(`project-service.preview.refused.${result.failure.code}`);
        return Object.freeze({ kind: "refused", diagnostic: result.failure });
      }),
    };
  }

  async #sendPreviewAbort(epoch: string): Promise<{ readonly answer: Promise<void> }> {
    // No live host: its previews ended with it.
    const host = this.#liveHost();
    if (host?.previews === undefined) return { answer: Promise.resolve() };
    if (host.previews.failure !== undefined)
      throw hostLossError(`preview host lost: ${host.previews.failure.message}`);
    const answer = host.previews.expect(epoch, "abort");
    // A failed write rejects it too, with no one awaiting it yet.
    void answer.catch(() => undefined);
    await this.#writePreviewLine(host, { revision: 1, kind: "preview-abort", epoch });
    return {
      answer: answer.then((result) => {
        // The line decoder admits `held` only on an apply's answer.
        if ("held" in result) throw new TypeError("a preview abort was answered held");
        if (!result.ok) throw previewFailure(result.failure);
      }),
    };
  }

  /**
   * Run on `#earlyTail`: attach the project database to `host` when it was launched without one
   * and has none yet (`database-attach`), and await the child's answer, so every line written
   * after it sees the database. `unneeded`: the host has a database, or this composition attaches
   * none. `failed`: nothing changed on the host, counted.
   */
  async #attachDatabase(
    host: NonNullable<ReturnType<typeof LOCAL_PROCESS_CHILDREN.get>>,
    trigger: "preview" | "save",
  ): Promise<"attached" | "unneeded" | "failed"> {
    if (
      this.options.attachableDatabase !== true ||
      LOCAL_PROCESS_ATTACHED_DATABASES.has(host.child) ||
      host.hostStaticIdentity !== this.#hostStaticIdentityFor(undefined, undefined, undefined)
    )
      return "unneeded";
    if (host.previews === undefined || !noExitObserved(host.child)) return "failed";
    try {
      let pglite: BorrowedPgliteBindingV1 | undefined;
      let sqlite: BorrowedSqliteBindingV1 | undefined;
      if (this.options.sqliteDatabase !== undefined) {
        sqlite = ownBorrowedSqliteBinding(await this.options.sqliteDatabase.binding());
      } else if (this.options.borrowedPglite !== undefined) {
        await this.options.ensurePglite?.();
        pglite = ownBorrowedPgliteBinding(await this.options.borrowedPglite());
      } else return "unneeded";
      const hostStaticIdentity = this.#hostStaticIdentityFor(undefined, pglite, sqlite);
      const answer = host.previews.expectAttach();
      // A failed write rejects it too, with no one awaiting it yet.
      void answer.catch(() => undefined);
      await this.#writePreviewLine(host, {
        revision: 1,
        kind: "database-attach",
        hostStaticIdentity,
        ...(sqlite === undefined ? { pglite } : { sqlite }),
      });
      const result = await answer;
      if (!result.ok) throw previewFailure(result.failure);
      LOCAL_PROCESS_ATTACHED_DATABASES.set(
        host.child,
        Object.freeze({
          hostStaticIdentity,
          ...(pglite === undefined ? {} : { pglite }),
          ...(sqlite === undefined ? {} : { sqlite }),
        }),
      );
      workCount(`project-service.database-attach.${trigger}`);
      return "attached";
    } catch {
      workCount("project-service.database-attach.failed");
      return "failed";
    }
  }

  /** See {@link ProjectLocalProcessLifecycle.applyEnvironment}. Runs on `#earlyTail`, answer included. */
  applyEnvironment(
    projectEnvironment: Readonly<Record<string, string>>,
    serving?: ProjectRuntimeManifestV1,
  ): Promise<ProjectEnvironmentApplyResultV1> {
    const applied = this.#earlyTail.then(() => this.#applyEnvironment(projectEnvironment, serving));
    this.#earlyTail = applied.then(
      () => undefined,
      () => undefined,
    );
    return applied;
  }

  async #applyEnvironment(
    projectEnvironment: Readonly<Record<string, string>>,
    serving: ProjectRuntimeManifestV1 | undefined,
  ): Promise<ProjectEnvironmentApplyResultV1> {
    const result = (applied: ProjectEnvironmentAppliedV1): ProjectEnvironmentApplyResultV1 =>
      Object.freeze({ applied: Object.freeze(applied) });
    // Every live host process of this project. One command channel reaches one process: with
    // more than one, nothing is sent and each takes the file at the restart.
    const processes = new Set<LaunchedProcess>();
    for (const [launchOwnerPath, launched] of this.#children) {
      if (within(this.#runtimeRoot, launchOwnerPath) && noExitObserved(launched.child))
        processes.add(launched.child);
    }
    if (processes.size === 0) return result({ outcome: "not-running" });
    // The child serving the browser's release first; else the one last launched or activated
    // (a recovered host whose release is not promoted yet).
    const host = [
      serving === undefined
        ? undefined
        : this.#children.get(this.#paths(ownManifest(serving)).launchOwnerPath),
      this.#liveLaunchOwner === undefined ? undefined : this.#children.get(this.#liveLaunchOwner),
    ].find((candidate) => candidate !== undefined && noExitObserved(candidate.child));
    if (
      processes.size > 1 ||
      host?.activationCommand === undefined ||
      host.previews === undefined ||
      // A child reported lost takes no further command: its recovery launch reads the file.
      EXPECTED_HOST_EXITS.has(host.child)
    ) {
      // A running child no command reaches takes the file at its next launch only.
      workCount("project-service.environment-apply.restart-required");
      return result({ outcome: "restart-required" });
    }
    // `userAssertion` is present exactly when auth is enabled.
    const { inherited } = await launchEnvironmentsOf(
      this.options.userAssertion !== undefined,
      projectEnvironment,
    );
    const environment = host.environment;
    const target = hostChildEnvironment({
      inherited,
      projectEnvironment,
      managedDatabase: environment.managedDatabase,
    });
    const held = environment.held;
    const plan = planEnvironmentApply(held, target);
    if (plan.kind === "restart-required") {
      workCount("project-service.environment-apply.restart-required");
      return result({ outcome: "restart-required" });
    }
    // The child holds the file's environment and is settled: the running app has the change.
    if (plan.kind === "unchanged") return result({ outcome: "in-place" });
    let answer: EnvironmentAppliedLine;
    const exit = observeExitCode(host.child);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const expected = host.previews.expectEnvironment();
      // The one place a value leaves this process: nothing here logs the line or an error of it.
      const answered = this.#writePreviewLine(host, {
        revision: 1,
        kind: "environment-apply",
        changes: plan.changes,
        names: plan.names,
      }).then(() => expected);
      // A failed write rejects both, and the bound may leave either with no one awaiting it.
      void expected.catch(() => undefined);
      void answered.catch(() => undefined);
      // Bounded as a successor activation is: this apply holds the save, the delivery queue, the
      // reconcile order and a stop until it settles.
      answer = await Promise.race([
        answered,
        exit.exited.then(() => {
          throw new Error("local process exited during an environment apply");
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("environment apply answer timed out")),
            this.#timeoutMs,
          );
        }),
      ]);
    } catch (error) {
      // Not delivered, not answered in time, or the child ended first. The child is lost as one
      // that exited is: it takes no later command, and its recovery launch reads the file. The
      // cause names the channel or the bound, never the line.
      environment.held = appliedHostEnvironment(held, target, plan, false);
      HOST_LOSS_REPORTS.get(host.child)?.(error);
      workCount("project-service.environment-apply.host-lost");
      return result({
        outcome: "failed",
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        reason: "host-lost",
      });
    } finally {
      clearTimeout(timer);
      exit.release();
    }
    environment.held = appliedHostEnvironment(held, target, plan, answer.outcome !== "failed");
    workCount(`project-service.environment-apply.${answer.outcome}`);
    if (answer.outcome === "failed") {
      return result({ outcome: "failed", code: answer.code, reason: answer.reason });
    }
    environment.publicEnvironment = publicEnvironmentOf(target.effective);
    // The host renewed its serving image's server side: the publication it last activated now
    // answers under it (`localProcessServerSide`), so its next promotion carries it.
    const served = LOCAL_PROCESS_SERVER_RECORDS.get(host.child);
    if (answer.serverSide !== undefined && served !== undefined)
      LOCAL_PROCESS_SERVER_RECORDS.set(
        host.child,
        Object.freeze({ ...served, serverSide: answer.serverSide }),
      );
    return result({ outcome: answer.outcome });
  }

  /** Whether the live host child serving `value` attached the PGlite worker. */
  hostAttachedPglite(value: ProjectRuntimeManifestV1): boolean {
    const host = this.#children.get(this.#paths(ownManifest(value)).launchOwnerPath);
    return (
      host !== undefined &&
      noExitObserved(host.child) &&
      LOCAL_PROCESS_ATTACHED_DATABASES.get(host.child)?.pglite !== undefined
    );
  }

  /** A preview line the host cannot receive ends its previews as a host loss. */
  async #writePreviewLine(
    host: { readonly activationCommand?: Writable; readonly previews?: HostPreviewReplies },
    line: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    try {
      await writeJsonLine(host.activationCommand!, line);
    } catch (error) {
      host.previews!.ended(error instanceof Error ? error : new Error(String(error)));
      throw hostLossError(`preview line not delivered: ${String(error)}`);
    }
  }

  /**
   * Release the early candidate's assets. With `discarded`, only that candidate ends, and the host
   * is told.
   */
  async #endEarlyCandidate(discarded?: ProjectPublicationRef): Promise<void> {
    const early = this.#early;
    if (early === undefined) return;
    if (discarded !== undefined && early.publicationRef !== discarded) return;
    this.#early = undefined;
    releaseServingAssets(early.assets);
    const host = discarded === undefined ? undefined : this.#liveHost();
    if (host !== undefined) {
      const hostIds = LOCAL_PROCESS_HOST_IDS.get(host.child);
      if (hostIds !== undefined) hostIds.early = undefined;
      await writeJsonLine(host.activationCommand!, { revision: 1, kind: "discard-candidate" });
    }
  }

  /** Retry only after the kernel has cleaned the failed candidate and proved its absence. */
  async withApplicationPortRetry(
    operation: () => Promise<ProjectLifecycleReconcileResult>,
  ): Promise<ProjectLifecycleReconcileResult> {
    // An attempt whose candidate activated its shape moved the database for every later attempt,
    // including one refused before launch: the reconcile's failure keeps saying so.
    let activated: Extract<ProjectLifecycleReconcileResult, { ok: false }>["repair"] | undefined;
    try {
      for (this.#applicationPortAttempt = 0; ; this.#applicationPortAttempt += 1) {
        this.#applicationPortCollision = false;
        const result = await operation();
        if (!result.ok && result.repair.id === "retry-candidate-start") activated = result.repair;
        if (
          result.ok ||
          (result.reason !== "candidate-failed" &&
            result.reason !== "candidate-failed-after-shape-activation") ||
          !this.#applicationPortCollision ||
          this.#applicationPortAttempt + 1 >= APPLICATION_PORT_ATTEMPTS
        ) {
          return !result.ok &&
            result.reason === "candidate-failed" &&
            result.priorActiveRetained &&
            activated?.id === "retry-candidate-start"
            ? projectLifecycleFailure(
                "candidate-failed-after-shape-activation",
                result.detail,
                true,
                result.candidateDisposition,
                result.sourceDiagnostic,
                activated.params.acceptedVersionId,
              )
            : result;
        }
      }
    } finally {
      this.#applicationPortAttempt = 0;
      this.#applicationPortCollision = false;
    }
  }

  onHostLoss(listener: (manifest: LocalProcessResourceManifestV2, error: Error) => void): void {
    this.#onHostLoss = listener;
  }

  async acknowledgedShapeActivation(): Promise<AcknowledgedShapeActivationV1 | undefined> {
    const acknowledged = await this.#currentAcknowledged();
    return acknowledged === undefined
      ? undefined
      : Object.freeze({
          entitiesDigest: acknowledged.entitiesDigest,
          entities: acknowledged.entities,
          entityJson: acknowledged.entityJson,
          ...(acknowledged.retainedEntities === undefined
            ? {}
            : { retainedEntities: acknowledged.retainedEntities }),
        });
  }

  shapeStorageRead(): (realized: RealizedShapeStorageV1) => Promise<void> {
    // An attempt that starts once the read begins may move the database's latest activation and
    // its retained storage: the read then describes a state that may no longer hold.
    const attempt = this.#activationAttempt;
    const before = this.#acknowledged;
    return async (realized) => {
      if (
        before === undefined ||
        before.retainedEntities !== undefined ||
        before.publication.acceptedRecordId !== realized.acceptedRecordId ||
        (await this.#currentAcknowledged()) !== before ||
        this.#acknowledged !== before ||
        this.#activationAttempt !== attempt
      )
        return;
      this.#acknowledged = Object.freeze({
        ...before,
        retainedEntities: Object.freeze(
          new Set(realized.retainedEntities.map((entity) => entity.toLowerCase())),
        ),
      });
    };
  }

  /** `#acknowledged` while the database's current resource identity is the one it names. */
  async #currentAcknowledged(): Promise<AcknowledgedActivation | undefined> {
    const acknowledged = this.#acknowledged;
    if (acknowledged === undefined) return undefined;
    let current: LocalProcessDatabaseResource;
    try {
      current = databaseResourceOf(
        this.options.managedDatabase === undefined
          ? undefined
          : managedDatabaseManifestOf(ownManagedDatabase(await this.options.managedDatabase())),
        this.options.borrowedPglite === undefined
          ? undefined
          : ownBorrowedPgliteBinding(await this.options.borrowedPglite()),
        this.options.sqliteDatabase === undefined
          ? undefined
          : ownBorrowedSqliteBinding(await this.options.sqliteDatabase.binding()),
      );
    } catch {
      // No current binding to compare: the caller reads.
      return undefined;
    }
    return this.#acknowledged === acknowledged &&
      sameDatabaseResource(acknowledged.database, current)
      ? acknowledged
      : undefined;
  }

  async withHostRecovery<T>(
    active: ProjectLifecycleActiveV1,
    operation: () => Promise<T>,
  ): Promise<T> {
    const manifest = ownManifest(active.manifest);
    this.#recoveryEndpoint = manifest.endpoint;
    try {
      return manifest.viewMode === "historical"
        ? await this.withHistoricalSelector(
            {
              head: manifest.acceptedHead,
              acceptedRevisionId: manifest.acceptedRevisionId,
              acceptedRecordId: manifest.acceptedRecordId,
            },
            operation,
          )
        : await operation();
    } finally {
      this.#recoveryEndpoint = undefined;
    }
  }

  #watchHost(manifest: LocalProcessResourceManifestV2, launched: LaunchedLocalProcess): void {
    const lost = (cause: unknown): void => {
      if (EXPECTED_HOST_EXITS.has(launched.child)) return;
      // Each launch triggers recovery at most once, even if its channel closes before exit.
      EXPECTED_HOST_EXITS.add(launched.child);
      this.#acknowledged = undefined;
      const activating = this.#activation?.child === launched.child ? this.#activation : undefined;
      const selected = activating?.manifest ?? manifest;
      const error = hostLossError(
        `application host lost: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
      if (activating !== undefined) activating.failure = error;
      this.#onHostLoss?.(selected, error);
    };
    HOST_LOSS_REPORTS.set(launched.child, lost);
    void launched.child.exit.then((exit) => lost(`process exited (${String(exit.code)})`));
    launched.activationReply?.once("close", () => lost("activation channel closed"));
    launched.activationReply?.once("end", () => lost("activation channel ended"));
    launched.activationReply?.once("error", lost);
    launched.activationCommand?.once("error", lost);
    launched.progressAcknowledgement?.once("error", lost);
    launched.lifeline.once("error", lost);
  }

  reportHostLoss(value: ProjectRuntimeManifestV1, cause: unknown): void {
    const manifest = ownManifest(value);
    const host = this.#children.get(this.#paths(manifest).launchOwnerPath);
    if (host === undefined || EXPECTED_HOST_EXITS.has(host.child)) return;
    EXPECTED_HOST_EXITS.add(host.child);
    this.#acknowledged = undefined;
    const error = hostLossError(
      `application host lost: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    if (this.#activation?.child === host.child) this.#activation.failure = error;
    this.#onHostLoss?.(manifest, error);
  }

  assertActivationCurrent(value: ProjectRuntimeManifestV1): void {
    const activation = this.#activation;
    if (activation === undefined) {
      // An explicit promotion retry may reuse the exact current image after a skipped broadcast.
      const manifest = ownManifest(value);
      const path = this.#paths(manifest).launchOwnerPath;
      const host = this.#children.get(path);
      if (
        host !== undefined &&
        LOCAL_PROCESS_ACTIVE_MANIFESTS.get(path) === manifest.manifestDigest &&
        noExitObserved(host.child) &&
        !EXPECTED_HOST_EXITS.has(host.child)
      )
        return;
      throw hostLossError("activation no longer owns a live host image");
    }
    if (activation.manifest.manifestDigest !== value.manifestDigest) {
      throw hostLossError("activation no longer owns a pending broadcast");
    }
    if (activation.failure !== undefined) throw activation.failure;
    if (!noExitObserved(activation.child)) {
      this.reportHostLoss(activation.manifest, "process exited before broadcast");
      throw activation.failure ?? hostLossError("process exited before broadcast");
    }
  }

  settleBroadcast(value: ProjectRuntimeManifestV1, broadcast: boolean): void {
    if (broadcast) this.assertActivationCurrent(value);
    if (this.#activation?.manifest.manifestDigest === value.manifestDigest)
      this.#activation = undefined;
  }

  waitForActivationRow(value: ProjectRuntimeManifestV1): Promise<void> {
    // Keep the captured promise after recovery removes the dead launch from #children.
    const row = this.#activationRow;
    return row?.manifestDigest === value.manifestDigest ? row.completion : Promise.resolve();
  }

  #receiveActivationRow(
    manifest: LocalProcessResourceManifestV2,
    child: LaunchedProcess,
    reader: ReturnType<typeof createChildJsonLineReader>,
    activationDigest: string,
    acknowledge: () => void,
  ): void {
    const state = {
      manifestDigest: manifest.manifestDigest,
      completion: Promise.resolve(),
      failed: false,
    };
    state.completion = (async () => {
      let failure: ReturnType<typeof ownProjectServiceHostChildFailureDiagnostic> | undefined;
      try {
        const row = exactKeys(
          await reader.read(this.#timeoutMs),
          [
            "revision",
            "kind",
            "ok",
            "token",
            "generation",
            "manifestDigest",
            "activationDigest",
            "processId",
          ],
          "activation row acknowledgement",
          ["diagnostic"],
        );
        if (
          row.revision !== 1 ||
          row.kind !== "activation-row" ||
          row.token !== manifest.token ||
          row.generation !== manifest.generation ||
          row.manifestDigest !== manifest.manifestDigest ||
          row.activationDigest !== activationDigest ||
          row.processId !== child.processId ||
          typeof row.ok !== "boolean" ||
          (row.ok && row.diagnostic !== undefined)
        ) {
          throw new Error("activation row acknowledgement differs from the command");
        }
        if (!row.ok) failure = ownProjectServiceHostChildFailureDiagnostic(row.diagnostic);
      } catch (error) {
        this.reportHostLoss(manifest, error);
        throw hostLossError(String(error));
      }
      if (failure !== undefined) {
        // Only an exact coded negative acknowledgement proves an unchanged-shape row failure.
        state.failed = true;
        throw new LocalProcessChildFailureError(
          failure.code,
          failure.fault,
          failure.message,
          "permanent",
          failure.repair,
        );
      }
      acknowledge();
    })();
    // Delivery joins this promise in its tail; a fast negative acknowledgement must not be unhandled.
    void state.completion.catch(() => undefined);
    ACTIVATION_ROWS.set(child, state);
    this.#activationRow = state;
  }

  async withHistoricalSelector<T>(
    selector: ProjectPublicationActivationSelector,
    operation: () => Promise<T>,
  ): Promise<T> {
    if (this.#historicalSelector !== undefined)
      throw new TypeError("historical activation already in progress");
    this.#historicalSelector = selector;
    try {
      return await operation();
    } finally {
      this.#historicalSelector = undefined;
    }
  }

  constructor(readonly options: LocalProcessAdapterOptions) {
    this.#runtimeRoot = join(options.project.karstDirectory, "runtime", "application");
    this.#lease = leaseBinding(options.lease);
    this.#timeoutMs = options.readinessTimeoutMs ?? 30_000;
    // Every start waits on these polls (launch ownership, then health); a file read or a loopback
    // request every 5 ms is cheap next to the average 12 ms a 25 ms interval added.
    this.#pollMs = options.readinessPollMs ?? 5;
    this.#mintToken = options.mintToken ?? (() => crypto.randomUUID().replaceAll("-", ""));
    this.#tenantId = options.processTenantId ?? PRODUCTION_HOST_PROCESS_TENANT_ID;
    this.#publisher = createProductionHostActivationPublisher();
    this.#childEntryPath =
      options.serverHostChildEntryPath ??
      fileURLToPath(new URL("./project-service-host-child.js", import.meta.url));
    const installationEpochIdentity = options.installationEpochIdentity;
    if (installationEpochIdentity === undefined)
      throw new TypeError("installation epoch identity is invalid");
    this.#installationEpoch =
      typeof installationEpochIdentity === "string"
        ? () => installationEpochIdentity
        : installationEpochIdentity;
    void this.#runtimePackageMaterialIdentity;
    this.#hostStaticBase = Object.freeze({
      revision: 1,
      ...(ssrForConfiguration(options.project.configuration) ? { enableUiPlanBinding: true } : {}),
      processTenantId: this.#tenantId,
      projectRoot: options.project.root,
      childEntryPath: resolve(this.#childEntryPath),
      moduleExecutorEnvironmentAbi: MODULE_EXECUTOR_ENVIRONMENT_ABI,
      hostRuntimeAbi: "project-service-host/1",
      listener: Object.freeze({
        bindAddress: "127.0.0.1",
        originScheme: "http",
        auth: "bearer-token-v1",
      }),
    });
    const dependencies = { ...NODE_DEPENDENCIES, ...options.dependencies };
    this.#dependencies = Object.freeze(
      options.dependencies?.launch === undefined
        ? {
            ...dependencies,
            launch: (input: LocalProcessLaunchInput) =>
              launchProjectServiceHostChild(dependencies.processLauncher, input),
          }
        : dependencies,
    );
  }

  get #runtimePackageMaterialIdentity(): `b3:${string}` {
    const identity = this.#installationEpoch();
    if (!/^b3:[0-9a-f]{32}$/u.test(identity))
      throw new TypeError("installation epoch identity is invalid");
    return identity as `b3:${string}`;
  }

  #paths(manifest: LocalProcessResourceManifestV2) {
    return localProcessPaths(this.options.project.root, manifest);
  }

  #hostStaticIdentityFor(
    managedDatabase: LocalProcessManagedPostgresManifestBindingV1 | undefined,
    pglite: BorrowedPgliteBindingV1 | undefined,
    sqlite: BorrowedSqliteBindingV1 | undefined,
  ): string {
    return canonicalDigest(
      Object.freeze({
        ...this.#hostStaticBase,
        installationEpochIdentity: this.#runtimePackageMaterialIdentity,
        storageDatabaseVehicle:
          managedDatabase !== undefined
            ? Object.freeze({ kind: "managed-postgres", binding: managedDatabase })
            : pglite !== undefined
              ? Object.freeze({ kind: "pglite", binding: pglite })
              : sqlite !== undefined
                ? Object.freeze({ kind: "sqlite", binding: sqlite })
                : Object.freeze({ kind: "absent" }),
      }),
    );
  }

  async recoverUnreferencedResources(retained: readonly ProjectRuntimeManifestV1[]): Promise<void> {
    const manifests = retained.map(ownManifest);
    const retainedCandidates = new Set(
      manifests.map((manifest) => basename(this.#paths(manifest).candidateDirectory)),
    );
    const retainedTokens = new Set(manifests.map((manifest) => manifest.token));
    let root: FileHandle;
    try {
      root = await exactDirectory(this.#runtimeRoot);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return;
      throw error;
    }
    const candidates: Array<{
      name: string;
      manifest: LocalProcessResourceManifestV2;
      identity: OwnedFileIdentity;
    }> = [];
    const launches: Array<{
      name: string;
      directory: FileHandle;
      identity: OwnedFileIdentity;
      owner: LocalProcessLaunchOwnerV1;
    }> = [];
    try {
      // A same-lease recovery can adopt a live successor whose command still names the
      // original launch payload. Keep that candidate until stop removes it with the owner.
      for (const manifest of manifests) {
        const owner = await this.#readLaunchOwner(manifest);
        if (owner !== null)
          retainedCandidates.add(localProcessCandidateName(owner.generation, owner.token));
      }
      const missingOwner = (token: string): TypeError =>
        new TypeError(
          `runtime token ${token} has no durable launch ownership to prove process absence. ` +
            `Repair: stop the project service, verify that every host process using token ${token} ` +
            `and a payload under ${this.#runtimeRoot} has exited, then remove only that token's ` +
            `g-<generation>-${token} candidate directories and .host-${token} launch directory under ` +
            `${this.#runtimeRoot}, and restart the service.`,
        );
      // Names select possible owned resources; payload/owner proofs grant removal authority.
      for (const name of await readdir(nodeOwnedDirectory.directoryPath(root))) {
        if (/^g-[1-9][0-9]*-[0-9a-f]{32}$/.test(name) && !retainedCandidates.has(name)) {
          const directory = await nodeOwnedDirectory.open(
            root,
            name,
            constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
          );
          try {
            const payload = JSON.parse(
              (await readOwnedRegularFile(directory, "publication.json")).toString("utf8"),
            ) as LocalProcessPayload;
            const manifest = ownLocalProcessManifest(payload.runtimeManifest);
            if (
              name !== basename(this.#paths(manifest).candidateDirectory) ||
              payload.token !== manifest.token ||
              payload.generation !== manifest.generation ||
              payload.manifestDigest !== manifest.manifestDigest ||
              payload.versionId !== manifest.acceptedVersionId
            ) {
              throw new TypeError("orphan candidate differs from its exact runtime payload");
            }
            candidates.push({
              name,
              manifest,
              identity: ownedFileIdentity(await directory.stat()),
            });
          } finally {
            await directory.close();
          }
        } else if (
          /^\.host-[0-9a-f]{32}$/.test(name) &&
          !retainedTokens.has(name.slice(".host-".length))
        ) {
          const directory = await nodeOwnedDirectory.open(
            root,
            name,
            constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
          );
          try {
            let ownerBytes: Buffer;
            try {
              ownerBytes = await readOwnedRegularFile(directory, "launch-owner.json");
            } catch (error) {
              if (errorCode(error) === "ENOENT") throw missingOwner(name.slice(".host-".length));
              throw error;
            }
            const owner = ownLaunchOwner(JSON.parse(ownerBytes.toString("utf8")));
            if (name !== `.host-${owner.token}`)
              throw new TypeError("orphan launch directory differs from its owner");
            let processRecord: unknown;
            try {
              processRecord = JSON.parse(
                (await readOwnedRegularFile(directory, "process.json")).toString("utf8"),
              );
            } catch (error) {
              if (errorCode(error) !== "ENOENT") throw error;
            }
            if (processRecord !== undefined) {
              const row = exactKeys(
                processRecord,
                ["revision", "token", "processId"],
                "orphan process identity",
              );
              if (
                row.revision !== 1 ||
                row.token !== owner.token ||
                row.processId !== owner.processId
              ) {
                throw new TypeError("orphan process differs from durable launch ownership");
              }
            }
            launches.push({
              name,
              directory,
              identity: ownedFileIdentity(await directory.stat()),
              owner,
            });
          } catch (error) {
            await directory.close();
            throw error;
          }
        }
      }
      const launchTokens = new Set(launches.map(({ owner }) => owner.token));
      for (const { manifest } of candidates) {
        if (!retainedTokens.has(manifest.token) && !launchTokens.has(manifest.token))
          throw missingOwner(manifest.token);
      }
      for (const { owner } of launches) {
        const launchOwnerPath = join(
          this.#runtimeRoot,
          `.host-${owner.token}`,
          "launch-owner.json",
        );
        const observed = await this.#dependencies.processIdentity.of(owner.processId);
        const command =
          observed === null
            ? null
            : await this.#dependencies.processIdentity.commandLine(owner.processId);
        const exact =
          observed !== null &&
          sameProcessIdentity(owner, observed) &&
          command !== null &&
          command.includes(owner.token) &&
          command.includes(owner.manifestDigest) &&
          command.includes(owner.versionId) &&
          command.includes(
            join(
              this.#runtimeRoot,
              localProcessCandidateName(owner.generation, owner.token),
              "publication.json",
            ),
          );
        if (observed !== null && !exact)
          throw new TypeError("orphan process identity is unproved or substituted");
        const live = this.#children.get(launchOwnerPath);
        if (live !== undefined) EXPECTED_HOST_EXITS.add(live.child);
        await stopExactHostProcess(
          { pid: owner.processId, owner, exact, ...(live === undefined ? {} : { live }) },
          this.#dependencies,
        );
        live?.lifeline.destroy();
        this.#children.delete(launchOwnerPath);
        LOCAL_PROCESS_ACTIVE_MANIFESTS.delete(launchOwnerPath);
      }
      // Keep launch proofs until every candidate removal succeeds, so interrupted cleanup remains
      // recoverable. A launch without a candidate is proved by its own durable process tuple.
      for (const { name, manifest, identity } of candidates) {
        await removeOwnedEntry(root, name, { expected: identity });
        this.#ownedCandidates.delete(this.#paths(manifest).candidateDirectory);
        releaseServingAssets(servingAssetRevisionOf(this.#runtimeRoot, manifest.generation));
      }
      for (const { name, identity } of launches)
        await removeOwnedEntry(root, name, { expected: identity });
    } finally {
      await Promise.all(launches.map(({ directory }) => directory.close()));
      await root.close();
    }
  }

  async proveCompleteAbsence(): Promise<boolean> {
    for (const [launchOwnerPath, launched] of this.#children) {
      if (!within(this.#runtimeRoot, launchOwnerPath)) continue;
      if (noExitObserved(launched.child)) return false;
      this.#children.delete(launchOwnerPath);
    }
    try {
      return (await readdir(this.#runtimeRoot)).length === 0;
    } catch (error) {
      if (errorCode(error) === "ENOENT") return true;
      throw error;
    }
  }

  async prepareCandidate(input: {
    readonly projectRoot: string;
    readonly lease: ProjectLeaseBindingV1;
    readonly generation: number;
    readonly publication: ProjectPublicationBindingV1;
    readonly previousActive?: ProjectLifecycleActiveV1;
    readonly previousPublication?: ProjectPublicationBindingV1;
  }): Promise<LocalProcessResourceManifestV2> {
    if (!sameLease(input.lease, this.#lease)) {
      throw new TypeError("candidate authority differs from the mutation lease");
    }
    this.#fresh = undefined;
    const offered = this.options.takeFreshPglite?.();
    // Only a first launch names a database still starting; any other candidate may reuse or attach a
    // live host, and reads the database's latest activation.
    const fresh =
      offered !== undefined &&
      input.previousActive === undefined &&
      input.previousPublication === undefined &&
      this.options.borrowedPglite !== undefined
        ? offered
        : undefined;
    if (offered !== undefined && fresh === undefined) await offered.ready;
    const historical =
      this.#historicalSelector !== undefined &&
      input.publication.acceptedHead !== undefined &&
      canonicalPublicationJson(this.#historicalSelector.head) ===
        canonicalPublicationJson(input.publication.acceptedHead) &&
      this.#historicalSelector.acceptedRevisionId === input.publication.acceptedRevisionId &&
      this.#historicalSelector.acceptedRecordId === input.publication.acceptedRecordId;
    const previousManifest =
      input.previousActive === undefined ? undefined : ownManifest(input.previousActive.manifest);
    const retainedHost =
      previousManifest === undefined
        ? undefined
        : this.#children.get(this.#paths(previousManifest).launchOwnerPath);
    let reusesHost =
      retainedHost?.activationCommand !== undefined &&
      retainedHost.activationReply !== undefined &&
      noExitObserved(retainedHost.child);
    const publication = ownPublication(input.publication);
    const stored = await this.#publication(publication);
    acceptedServerArtifactFile(stored);
    // Storage lives in the project database: a selected managed database, an image with
    // collections or server functions, or an existing database (`[HUMAN]` 2026-10-09).
    const databaseRequired =
      publicationNeedsProjectDatabase(stored.receipt) ||
      this.options.managedDatabase !== undefined ||
      (this.options.borrowedPglite !== undefined &&
        (await (this.options.pgliteRetained?.() ?? true))) ||
      (this.options.sqliteDatabase !== undefined && (await this.options.sqliteDatabase.retained()));
    this.#assertOneDatabaseVehicle();
    const managedConnection =
      !databaseRequired || this.options.managedDatabase === undefined
        ? undefined
        : ownManagedDatabase(await this.options.managedDatabase());
    const managedDatabase =
      managedConnection === undefined ? undefined : managedDatabaseManifestOf(managedConnection);
    const pglite =
      !databaseRequired || this.options.borrowedPglite === undefined
        ? undefined
        : (fresh?.binding ?? ownBorrowedPgliteBinding(await this.options.borrowedPglite()));
    const sqlite =
      !databaseRequired || this.options.sqliteDatabase === undefined
        ? undefined
        : ownBorrowedSqliteBinding(await this.options.sqliteDatabase.binding());
    if (fresh !== undefined && pglite !== undefined) {
      const named = { binding: fresh.binding, ready: fresh.ready, settled: false };
      this.#fresh = named;
      void fresh.ready.then(
        () => (named.settled = true),
        () => (named.settled = true),
      );
    }
    const hostStaticIdentity = this.#hostStaticIdentityFor(managedDatabase, pglite, sqlite);
    // A live host launched without a database attaches the one this save needs instead of being
    // replaced. A failed attach launches a new host.
    if (
      this.options.attachableDatabase === true &&
      reusesHost &&
      retainedHost !== undefined &&
      databaseRequired &&
      managedDatabase === undefined &&
      retainedHost.hostStaticIdentity !== hostStaticIdentity &&
      retainedHost.hostStaticIdentity ===
        this.#hostStaticIdentityFor(undefined, undefined, undefined) &&
      !LOCAL_PROCESS_ATTACHED_DATABASES.has(retainedHost.child)
    ) {
      const attaching = this.#earlyTail.then(() => this.#attachDatabase(retainedHost, "save"));
      this.#earlyTail = attaching.then(
        () => undefined,
        () => undefined,
      );
      await attaching;
    }
    // A host's database is its launch binding or the one it attached; a manifest naming either
    // is served by it.
    const attachedDatabase =
      retainedHost === undefined
        ? undefined
        : LOCAL_PROCESS_ATTACHED_DATABASES.get(retainedHost.child);
    const onAttachedDatabase = attachedDatabase?.hostStaticIdentity === hostStaticIdentity;
    reusesHost =
      reusesHost && (retainedHost?.hostStaticIdentity === hostStaticIdentity || onAttachedDatabase);
    if (
      databaseRequired &&
      managedDatabase === undefined &&
      pglite === undefined &&
      sqlite === undefined
    ) {
      throw new TypeError("server-backed publication has no selected database vehicle");
    }
    const databaseResource = databaseResourceOf(managedDatabase, pglite, sqlite);
    if (reusesHost && previousManifest !== undefined && !onAttachedDatabase) {
      const sameManagedBinding =
        canonicalDigest(previousManifest.managedDatabase ?? null) ===
        canonicalDigest(managedDatabase ?? null);
      const samePgliteBinding =
        canonicalDigest(previousManifest.pglite ?? null) === canonicalDigest(pglite ?? null);
      if (
        !sameDatabaseResource(previousManifest.resources.database, databaseResource) ||
        !sameManagedBinding ||
        !samePgliteBinding
      ) {
        reusesHost = false;
      }
    }
    if (retainedHost !== undefined) {
      const row = ACTIVATION_ROWS.get(retainedHost.child);
      if (row !== undefined) {
        try {
          await row.completion;
        } catch (error) {
          if (EXPECTED_HOST_EXITS.has(retainedHost.child)) throw error;
        }
      }
    }
    // The awaited row above settles the retained host's acknowledgement, and no activation
    // has started since it: the database's latest accepted activation is the acknowledged one.
    const acknowledged = this.#acknowledged;
    // A database created for this launch holds no activation yet.
    const databasePredecessor =
      this.#fresh !== undefined
        ? undefined
        : acknowledged !== undefined &&
            sameDatabaseResource(acknowledged.database, databaseResource)
          ? acknowledged.publication
          : await this.#databasePredecessor(managedConnection, pglite, sqlite);
    // Only an unchanged-shape row can fail after a successful reply. Its live image's
    // declarations still match the database; a retry can use that host and the durable prior.
    const failedUnchangedRow =
      retainedHost !== undefined && ACTIVATION_ROWS.get(retainedHost.child)?.failed === true;
    // A previous manifest that names no database ran on a host with none to write to (else
    // `retained()` would have bound it): its database has no latest activation to expect.
    const expectedPredecessor =
      previousManifest !== undefined && previousManifest.resources.database.kind === "absent"
        ? undefined
        : input.previousPublication;
    if (
      databaseRequired &&
      !failedUnchangedRow &&
      canonicalPublicationJson(databasePredecessor ?? null) !==
        canonicalPublicationJson(expectedPredecessor ?? null)
    ) {
      reusesHost = false;
    }
    const token = reusesHost ? previousManifest!.token : this.#mintToken();
    if (!TOKEN.test(token)) throw new TypeError("local process token is invalid");
    const port = reusesHost
      ? previousManifest!.endpoint.port
      : ((this.#applicationPortAttempt === 0 ? this.#recoveryEndpoint?.port : undefined) ??
        this.options.portForGeneration(input.generation));
    if (!Number.isInteger(port) || port < 1 || port > 65_535)
      throw new TypeError("candidate port is invalid");
    const candidateDirectory = join(
      ".karst/runtime/application",
      localProcessCandidateName(input.generation, token),
    );
    const resourceIds = localProcessResourceIds(input.generation, token);
    let predecessor: LocalProcessResourceManifestV2["predecessor"];
    if (databasePredecessor !== undefined) {
      const priorPublication = await this.#publication(databasePredecessor);
      predecessor = Object.freeze({
        publication: databasePredecessor,
        artifactDigest: acceptedServerArtifactFile(priorPublication).digest,
      });
    }
    const projection = Object.freeze({
      adapter: LOCAL_PROCESS_ADAPTER,
      kind: LOCAL_PROCESS_MANIFEST,
      projectRoot: ".",
      lease: this.#lease,
      generation: input.generation,
      publicationRef: input.publication.publicationRef,
      acceptedVersionId: input.publication.acceptedVersionId,
      acceptedHead: publication.acceptedHead,
      acceptedRevisionId: publication.acceptedRevisionId,
      acceptedRecordId: publication.acceptedRecordId,
      ...(historical ? { viewMode: "historical" as const } : {}),
      ownedResourceIds: Object.freeze(
        [resourceIds.process, resourceIds.socket, resourceIds.temporary].sort(),
      ),
      token,
      endpoint: Object.freeze({ host: "127.0.0.1" as const, port }),
      candidateDirectory,
      payloadPath: join(candidateDirectory, "publication.json"),
      pidPath: join(dirname(candidateDirectory), `.host-${token}`, "process.json"),
      launchOwnerPath: join(dirname(candidateDirectory), `.host-${token}`, "launch-owner.json"),
      resources: Object.freeze({
        applicationProcess: Object.freeze({
          kind: "owned-process" as const,
          resourceId: resourceIds.process,
        }),
        httpSocket: Object.freeze({
          kind: "owned-loopback-socket" as const,
          resourceId: resourceIds.socket,
        }),
        temporaryDirectory: Object.freeze({
          kind: "owned-temporary-directory" as const,
          resourceId: resourceIds.temporary,
        }),
        database: databaseResource,
        schema:
          managedDatabase !== undefined
            ? Object.freeze({ kind: "managed-postgres-schema" as const })
            : pglite !== undefined
              ? Object.freeze({ kind: "pglite-schema" as const })
              : sqlite !== undefined
                ? Object.freeze({ kind: "sqlite-schema" as const })
                : Object.freeze({ kind: "absent" as const }),
        container:
          managedDatabase === undefined
            ? Object.freeze({ kind: "absent" as const })
            : Object.freeze({ kind: "owned-by-managed-postgres-manifest" as const }),
      }),
      ...(pglite === undefined ? {} : { pglite }),
      ...(sqlite === undefined ? {} : { sqlite }),
      ...(managedDatabase === undefined ? {} : { managedDatabase }),
      ...(predecessor === undefined ? {} : { predecessor }),
    });
    return ownManifest(
      Object.freeze({
        ...projection,
        manifestDigest: canonicalDigest(manifestProjection(projection)),
      }),
    );
  }

  #assertOneDatabaseVehicle(): void {
    if (
      (this.options.managedDatabase !== undefined ? 1 : 0) +
        (this.options.borrowedPglite !== undefined ||
        this.options.validateBorrowedPgliteManifest !== undefined
          ? 1
          : 0) +
        (this.options.sqliteDatabase !== undefined ? 1 : 0) >
      1
    ) {
      throw new TypeError("local process composition selected two database vehicles");
    }
  }

  async validateManifest(
    value: ProjectRuntimeManifestV1,
    recoveryMode?: ProjectLifecycleRecoveryMode,
  ): Promise<void> {
    const manifest = ownManifest(value);
    this.#assertOneDatabaseVehicle();
    // A manifest from before a change of database kind only names a host to prove gone.
    if (manifest.sqlite !== undefined && this.options.sqliteDatabase !== undefined) {
      await this.options.sqliteDatabase.validateRetainedBinding(
        manifest.sqlite,
        recoveryMode !== "explicit-teardown",
      );
    }
    if (manifest.managedDatabase !== undefined && this.options.managedDatabase !== undefined) {
      const current = ownManagedDatabase(await this.options.managedDatabase());
      if (
        current.projectInstanceId !== manifest.managedDatabase.projectInstanceId ||
        current.resourceManifestDigest !== manifest.managedDatabase.resourceManifestDigest ||
        current.host !== manifest.managedDatabase.host ||
        current.port !== manifest.managedDatabase.port ||
        current.user !== manifest.managedDatabase.user ||
        current.database !== manifest.managedDatabase.database
      ) {
        throw new TypeError(
          "local process database binding differs from its exact managed manifest",
        );
      }
    }
    // A fresh database still starting is validated once it is ready, before its host may open it
    // (`#startAndProveReady`).
    if (manifest.pglite !== undefined && !this.#startingFresh(manifest)) {
      if (this.options.validateBorrowedPgliteManifest !== undefined) {
        await this.options.validateBorrowedPgliteManifest(manifest.pglite);
      } else if (this.options.borrowedPglite === undefined) {
        if (this.options.sqliteDatabase === undefined) {
          throw new TypeError("local process PGlite profile differs from its composition");
        }
      } else {
        const current = ownBorrowedPgliteBinding(await this.options.borrowedPglite());
        if (canonicalDigest(current) !== canonicalDigest(manifest.pglite)) {
          throw new TypeError("local process PGlite binding differs from its worker incarnation");
        }
      }
    }
  }

  /** The fresh database `manifest` names, when it does. */
  #freshOf(manifest: LocalProcessResourceManifestV2): FreshPgliteV1 | undefined {
    const fresh = this.#fresh;
    return fresh !== undefined &&
      manifest.pglite !== undefined &&
      canonicalDigest(fresh.binding) === canonicalDigest(manifest.pglite)
      ? fresh
      : undefined;
  }

  #startingFresh(manifest: LocalProcessResourceManifestV2): boolean {
    return this.#freshOf(manifest) !== undefined && this.#fresh?.settled === false;
  }

  async #readLaunchOwner(
    manifest: LocalProcessResourceManifestV2,
  ): Promise<LocalProcessLaunchOwnerV1 | null> {
    const value = await readJson(this.#paths(manifest).launchOwnerPath);
    return value === null ? null : ownLaunchOwner(value, manifest);
  }

  async #waitForLaunchOwner(
    manifest: LocalProcessResourceManifestV2,
    child: LaunchedProcess,
  ): Promise<LocalProcessLaunchOwnerV1> {
    const deadline = this.#dependencies.now() + this.#timeoutMs;
    for (;;) {
      let owner: LocalProcessLaunchOwnerV1 | null;
      try {
        owner = await this.#readLaunchOwner(manifest);
      } catch (error) {
        // The child creates the owner file before writing and fsyncing it. A
        // reader can observe that short, non-durable prefix; retry only that
        // JSON parse race. A completed but invalid owner remains a hard fault.
        if (!(error instanceof SyntaxError)) throw error;
        owner = null;
      }
      if (owner !== null) {
        if (owner.processId !== child.processId)
          throw new TypeError("launch owner differs from spawned child");
        const observed = await this.#dependencies.processIdentity.of(owner.processId);
        if (observed === null || !sameProcessIdentity(owner, observed)) {
          throw new TypeError("launch owner process identity is not exact");
        }
        const command = await this.#dependencies.processIdentity.commandLine(owner.processId);
        if (
          command === null ||
          !command.includes(manifest.token) ||
          !command.includes(this.#paths(manifest).payloadPath) ||
          !command.includes(manifest.manifestDigest) ||
          !command.includes(manifest.acceptedVersionId)
        ) {
          throw new TypeError("launch owner command identity is not exact");
        }
        return owner;
      }
      if (!noExitObserved(child)) {
        throw new Error("local process exited before publishing launch ownership");
      }
      const remainingMs = deadline - this.#dependencies.now();
      if (remainingMs <= 0) break;
      await this.#dependencies.sleep(Math.min(this.#pollMs, remainingMs));
    }
    throw new Error("local process launch ownership timed out");
  }

  async #databasePredecessor(
    managed: LocalProcessManagedPostgresBindingV1 | undefined,
    pglite: BorrowedPgliteBindingV1 | undefined,
    sqlite: BorrowedSqliteBindingV1 | undefined,
  ): Promise<LocalPublicationBinding | undefined> {
    if (managed !== undefined || pglite !== undefined || sqlite !== undefined)
      workCount("project-service.shape-read.predecessor");
    const latest = await this.#readCommittedActivation(managed, pglite, sqlite);
    if (latest === null) return undefined;
    return this.#databasePredecessorOf(latest);
  }

  async #readCommittedActivation(
    managed: LocalProcessManagedPostgresBindingV1 | undefined,
    pglite: BorrowedPgliteBindingV1 | undefined,
    sqlite: BorrowedSqliteBindingV1 | undefined,
  ): Promise<ProjectCommittedActivationV1 | null> {
    if (managed !== undefined)
      return withProjectServiceManagedDatabasePort(managed, (port) =>
        readProjectServiceAcceptedActivation(port, this.#tenantId),
      );
    if (sqlite !== undefined)
      return this.options.sqliteDatabase!.withDatabasePort((port) =>
        readProjectServiceAcceptedActivation(port, this.#tenantId),
      );
    if (pglite === undefined) return null;
    const borrowed = await connectBorrowedPGlite({
      ...pglite,
      socketPath: resolve(this.options.project.root, pglite.socketPath),
    });
    try {
      return await readProjectServiceAcceptedActivation(borrowed.port, this.#tenantId);
    } finally {
      await borrowed.close();
    }
  }

  async #databasePredecessorOf(
    latest: ProjectCommittedActivationV1,
  ): Promise<LocalPublicationBinding> {
    let retained: BoundProjectPublication;
    try {
      retained = await this.#publicationOfSelector(latest.acceptedSelector);
    } catch (error) {
      throw productionHostActivationFault(
        "missing-durable-publication",
        `committed database activation has no exact retained publication: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    if (retained.receipt.versionId !== latest.moduleId) {
      throw productionHostActivationFault(
        "durable-identity-mismatch",
        "committed database activation differs from its retained publication",
      );
    }
    this.#handed.push(Object.freeze({ publication: retained, selector: latest.acceptedSelector }));
    return ownPublication({
      publicationRef: retained.receipt.publicationRef,
      acceptedVersionId: retained.receipt.versionId,
      acceptedHead: latest.acceptedSelector.head,
      acceptedRevisionId: latest.acceptedSelector.acceptedRevisionId,
      acceptedRecordId: latest.acceptedSelector.acceptedRecordId,
    });
  }

  /** The database's committed activation, read without starting a host (restart, D6). */
  async committedActivation(): Promise<ProjectCommittedActivationV1 | null> {
    const sqlite = this.options.sqliteDatabase;
    if (sqlite !== undefined) {
      if (!(await sqlite.retained())) return null;
      return sqlite.withDatabasePort((port) =>
        readProjectServiceAcceptedActivation(port, this.#tenantId),
      );
    }
    if (this.options.borrowedPglite !== undefined) {
      if (!(await (this.options.pgliteRetained?.() ?? true))) return null;
      return this.#readCommittedActivation(
        undefined,
        ownBorrowedPgliteBinding(await this.options.borrowedPglite()),
        undefined,
      );
    }
    if (this.options.managedDatabase !== undefined) {
      return this.#readCommittedActivation(
        ownManagedDatabase(await this.options.managedDatabase()),
        undefined,
        undefined,
      );
    }
    return null;
  }

  /**
   * Hand `publication` for `selector` to the resolver for one reconcile, and the reconcile's
   * `whileActivating`, run once its successor line is written; `releaseHanded` ends both.
   */
  handPublication(
    publication: BoundProjectPublication,
    selector: ProjectPublicationActivationSelector,
    whileActivating?: () => void,
    durable?: ProjectDurableGateV1,
  ): void {
    this.#handed.push(Object.freeze({ publication, selector }));
    this.#whileActivating = whileActivating;
    this.#durable = durable;
  }

  releaseHanded(): void {
    this.#handed.length = 0;
    this.#whileActivating = undefined;
    this.#durable = undefined;
  }

  /**
   * The one publication resolver: a publication handed in for this exact selector, else the one a
   * host last replied active for it, else `publicationAt` (a history load and build). The record id
   * counts: a recaptured record shares its head and revision with the record it replaces.
   */
  async #publicationOfSelector(
    selector: ProjectPublicationActivationSelector,
  ): Promise<BoundProjectPublication> {
    const matches = (held: ProjectPublicationActivationBinding | undefined) =>
      held !== undefined &&
      held.selector.acceptedRecordId === selector.acceptedRecordId &&
      held.selector.acceptedRevisionId === selector.acceptedRevisionId &&
      sameFinalProjectHeadV2(held.selector.head, selector.head);
    for (const held of this.#handed) if (matches(held)) return held.publication;
    if (matches(this.#lastActive)) return this.#lastActive!.publication;
    if (matches(this.#retiring)) return this.#retiring!.publication;
    return this.options.publicationAt(selector);
  }

  #activated(
    publication: BoundProjectPublication,
    selector: ProjectPublicationActivationSelector,
  ): void {
    if (this.#lastActive?.publication !== publication) this.#retiring = this.#lastActive;
    this.#lastActive = Object.freeze({ publication, selector });
  }

  async #publication(binding: ProjectPublicationBindingV1): Promise<BoundProjectPublication> {
    const ownedBinding = ownPublication(binding);
    let stored: BoundProjectPublication;
    try {
      stored = await this.#publicationOfSelector({
        head: ownedBinding.acceptedHead,
        acceptedRevisionId: ownedBinding.acceptedRevisionId,
        acceptedRecordId: ownedBinding.acceptedRecordId,
      });
    } catch (error) {
      throw productionHostActivationFault(
        "missing-durable-publication",
        `exact project publication is absent: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (
      stored.receipt.publicationRef !== binding.publicationRef ||
      stored.receipt.versionId !== binding.acceptedVersionId
    ) {
      throw productionHostActivationFault(
        "durable-identity-mismatch",
        "publication binding differs from durable material",
      );
    }
    return stored;
  }

  async startAndProveReady(
    value: ProjectRuntimeManifestV1,
    publicationBinding: ProjectPublicationBindingV1,
    previousPublication?: ProjectPublicationBindingV1,
    previousActive?: ProjectLifecycleActiveV1,
  ): Promise<LocalProcessReadinessReceiptV2> {
    // The candidate holds its serving assets while pending; once ready it is the one live
    // candidate whose assets stay retained, and a refused candidate releases them.
    const revision = servingAssetRevisionOf(this.#runtimeRoot, ownManifest(value).generation);
    const live = LOCAL_PROCESS_SERVING_ASSETS.get(this.#runtimeRoot);
    const exitObservations: (() => void)[] = [];
    const exitCodeOf = (child: LaunchedProcess): Promise<number | null> => {
      const observed = observeExitCode(child);
      exitObservations.push(observed.release);
      return observed.exited;
    };
    try {
      const readiness = await this.#startAndProveReady(
        value,
        publicationBinding,
        revision,
        exitCodeOf,
        previousPublication,
        previousActive,
      );
      if (live !== undefined && live !== revision) releaseServingAssets(live);
      LOCAL_PROCESS_SERVING_ASSETS.set(this.#runtimeRoot, revision);
      return readiness;
    } catch (error) {
      if (revision !== live) releaseServingAssets(revision);
      if (error instanceof LocalProcessChildFailureError) throw error;
      const activation = this.#activation;
      if (
        activation?.manifest.manifestDigest === value.manifestDigest &&
        activation.failure !== undefined
      ) {
        throw activation.failure;
      }
      throw error;
    } finally {
      for (const release of exitObservations) release();
    }
  }

  async #startAndProveReady(
    value: ProjectRuntimeManifestV1,
    publicationBinding: ProjectPublicationBindingV1,
    servingAssetRevision: string,
    exitCodeOf: (child: LaunchedProcess) => Promise<number | null>,
    previousPublication?: ProjectPublicationBindingV1,
    previousActive?: ProjectLifecycleActiveV1,
  ): Promise<LocalProcessReadinessReceiptV2> {
    const manifest = ownManifest(value);
    // This attempt may move the database's latest accepted activation from here on.
    const acknowledged = this.#acknowledged;
    this.#acknowledged = undefined;
    const attempt = ++this.#activationAttempt;
    this.#progressManifestByGeneration.set(manifest.generation, manifest);
    // A child reports checkpoints for the generations being activated, never for one this far back.
    for (const generation of this.#progressManifestByGeneration.keys()) {
      if (this.#progressManifestByGeneration.size <= PROGRESS_MANIFEST_GENERATIONS) break;
      this.#progressManifestByGeneration.delete(generation);
    }
    const binding = ownPublication(publicationBinding);
    await this.validateManifest(manifest);
    const managedConnection =
      manifest.managedDatabase === undefined || this.options.managedDatabase === undefined
        ? undefined
        : ownManagedDatabase(await this.options.managedDatabase());
    const fresh = this.#freshOf(manifest);
    const pglite =
      manifest.pglite === undefined || this.options.borrowedPglite === undefined
        ? undefined
        : (fresh?.binding ?? ownBorrowedPgliteBinding(await this.options.borrowedPglite()));
    if (
      (managedConnection === undefined) !== (manifest.managedDatabase === undefined) ||
      (managedConnection !== undefined &&
        (managedConnection.projectInstanceId !== manifest.managedDatabase?.projectInstanceId ||
          managedConnection.resourceManifestDigest !==
            manifest.managedDatabase.resourceManifestDigest ||
          managedConnection.host !== manifest.managedDatabase.host ||
          managedConnection.port !== manifest.managedDatabase.port ||
          managedConnection.user !== manifest.managedDatabase.user ||
          managedConnection.database !== manifest.managedDatabase.database))
    ) {
      throw new TypeError("managed database connection differs from the candidate manifest");
    }
    if (
      (pglite === undefined) !== (manifest.pglite === undefined) ||
      (pglite !== undefined && canonicalDigest(pglite) !== canonicalDigest(manifest.pglite))
    ) {
      throw new TypeError("PGlite worker binding differs from the candidate manifest");
    }
    const sqlite = manifest.sqlite;
    if (sqlite !== undefined && this.options.sqliteDatabase === undefined) {
      throw new TypeError("SQLite binding differs from the candidate manifest");
    }
    const previousManifest =
      previousActive === undefined ? undefined : ownManifest(previousActive.manifest);
    const databasePreviousPublication = manifest.predecessor?.publication;
    const retainedHost =
      previousManifest === undefined
        ? undefined
        : this.#children.get(this.#paths(previousManifest).launchOwnerPath);
    const manifestHostIdentity = this.#hostStaticIdentityFor(
      manifest.managedDatabase,
      manifest.pglite,
      manifest.sqlite,
    );
    const sharedHost =
      previousManifest !== undefined &&
      retainedHost !== undefined &&
      retainedHost.activationCommand !== undefined &&
      retainedHost.activationReply !== undefined &&
      noExitObserved(retainedHost.child) &&
      manifest.token === previousManifest.token &&
      manifest.endpoint.host === previousManifest.endpoint.host &&
      manifest.endpoint.port === previousManifest.endpoint.port &&
      manifest.generation > previousManifest.generation &&
      // On the database the host attached, or on its launch binding as the previous manifest named it.
      (LOCAL_PROCESS_ATTACHED_DATABASES.get(retainedHost.child)?.hostStaticIdentity ===
        manifestHostIdentity ||
        (retainedHost.hostStaticIdentity === manifestHostIdentity &&
          sameDatabaseResource(manifest.resources.database, previousManifest.resources.database) &&
          canonicalDigest(manifest.managedDatabase ?? null) ===
            canonicalDigest(previousManifest.managedDatabase ?? null) &&
          canonicalDigest(manifest.pglite ?? null) ===
            canonicalDigest(previousManifest.pglite ?? null) &&
          canonicalDigest(manifest.sqlite ?? null) ===
            canonicalDigest(previousManifest.sqlite ?? null)));
    const runtimePreviousPublication =
      sharedHost && manifest.resources.database.kind === "absent"
        ? previousPublication
        : databasePreviousPublication;
    // A launch writes the candidate's files and boots it on the revision: the history write lands
    // first. A live host's line goes first and the write runs while that host prepares.
    const durable = this.#durable;
    this.#durable = undefined;
    if (durable !== undefined && !sharedHost) await requireProjectDurable(durable);
    await this.#dependencies.checkpoint?.("activation-intent", manifest);
    publishInstalledMeasurement(() => ({ kind: "edit-stage", phase: "activation-intent" }));
    if (
      binding.publicationRef !== manifest.publicationRef ||
      binding.acceptedVersionId !== manifest.acceptedVersionId ||
      !sameFinalProjectHeadV2(binding.acceptedHead, manifest.acceptedHead) ||
      binding.acceptedRevisionId !== manifest.acceptedRevisionId ||
      binding.acceptedRecordId !== manifest.acceptedRecordId
    ) {
      throw productionHostActivationFault(
        "candidate-manifest-mismatch",
        "publication binding differs from the exact candidate manifest",
      );
    }
    const storedPublication = await this.#publication(binding);
    const canonicalShapes = canonicalShapesForPublishedProject(storedPublication);
    let previousShapes;
    // What the database retains before this activation, when known: nothing without a predecessor,
    // else the acknowledged predecessor's retained entities.
    let retainedBefore: ReadonlySet<string> | undefined = NO_RETAINED_ENTITIES;
    let priorEntities: readonly EntityStatement[] = [];
    if (runtimePreviousPublication !== undefined) {
      const priorPublication = await this.#publication(runtimePreviousPublication);
      const canonicalPriorShapes = canonicalShapesForPublishedProject(priorPublication);
      // The acknowledged predecessor's ordinals are those its own activation resolved: the
      // registry rows they were resolved from change only by an activation.
      const acknowledgedShapes =
        acknowledged !== undefined &&
        sameDatabaseResource(acknowledged.database, manifest.resources.database) &&
        canonicalPublicationJson(acknowledged.publication) ===
          canonicalPublicationJson(ownPublication(runtimePreviousPublication))
          ? acknowledged.shapes
          : undefined;
      retainedBefore =
        acknowledgedShapes === undefined ? undefined : acknowledged!.retainedEntities;
      if (acknowledgedShapes !== undefined) priorEntities = acknowledged!.entities;
      if (
        acknowledgedShapes === undefined &&
        this.options.resolveShapeActivationRefs !== undefined &&
        canonicalPriorShapes.length > 0
      )
        workCount("project-service.shape-read.prior-shapes");
      previousShapes =
        this.options.resolveShapeActivationRefs === undefined || canonicalPriorShapes.length === 0
          ? canonicalPriorShapes
          : (acknowledgedShapes ??
            (await this.options.resolveShapeActivationRefs(
              publishedEntitiesFromPublication(priorPublication),
              canonicalPriorShapes.map(({ entity, contentId }) =>
                Object.freeze({ entity, contentId }),
              ),
            )));
      if (
        !Array.isArray(previousShapes) ||
        previousShapes.length !== canonicalPriorShapes.length ||
        previousShapes.some((shape, index) => {
          const expected = canonicalPriorShapes[index];
          return (
            expected === undefined ||
            shape.entity !== expected.entity ||
            shape.contentId !== expected.contentId
          );
        })
      ) {
        throw productionHostActivationFault(
          "canonical-shape-mismatch",
          "resolved prior shape refs differ from the exact prior entity/content identities",
        );
      }
    }
    // The record's rules are part of its activation occurrence: a historical view of a record
    // activated with rules matches that activation only when it carries the same rules.
    const rowRules =
      this.options.acceptedRowRules === undefined
        ? undefined
        : await this.options.acceptedRowRules({
            head: binding.acceptedHead,
            acceptedRevisionId: binding.acceptedRevisionId,
            acceptedRecordId: binding.acceptedRecordId,
          });
    // So are its renames: a view of a rename record renames as its activation did.
    const renames =
      this.options.acceptedRenames === undefined
        ? undefined
        : await this.options.acceptedRenames({
            head: binding.acceptedHead,
            acceptedRevisionId: binding.acceptedRevisionId,
            acceptedRecordId: binding.acceptedRecordId,
          });
    const handoff: ProductionHostActivationHandoff = {
      activation: Object.freeze({
        publication: storedPublication,
        selector: Object.freeze({
          head: binding.acceptedHead,
          acceptedRevisionId: binding.acceptedRevisionId,
          acceptedRecordId: binding.acceptedRecordId,
        }),
      }),
      // A fresh host has none; a live host's line is encoded against its base when written.
      hostBase: NO_HOST_IDS,
      omitClientFiles: true,
      servingAssetRevision,
      candidateManifest: Object.freeze({
        publicationRef: manifest.publicationRef,
        acceptedVersionId: manifest.acceptedVersionId,
        acceptedHead: manifest.acceptedHead,
        acceptedRevisionId: manifest.acceptedRevisionId,
        acceptedRecordId: manifest.acceptedRecordId,
      }),
      processTenantId: this.#tenantId,
      processModuleId: manifest.acceptedVersionId,
      canonicalShapes,
      ...(manifest.viewMode === undefined ? {} : { viewMode: manifest.viewMode }),
      ...(runtimePreviousPublication === undefined
        ? {}
        : {
            previousPublication: ownPublication(runtimePreviousPublication),
            previousShapes,
          }),
      ...(this.options.resolveShapeActivationRefs === undefined
        ? {}
        : {
            // A fresh database has no shape registry rows: every entity starts at ordinal 0, as
            // the resolver reads them from an empty registry.
            resolveShapeActivationRefs:
              fresh === undefined
                ? this.options.resolveShapeActivationRefs
                : async (_entities, refs) =>
                    Object.freeze(refs.map((ref) => Object.freeze({ ...ref, ordinal: 0 }))),
          }),
      ...(rowRules === undefined ? {} : { rowRules }),
      // Renames move what a prior activation realized: a database without one (a first realization)
      // creates every table under the target's names, so there is nothing to rename.
      ...(renames === undefined || runtimePreviousPublication === undefined ? {} : { renames }),
      launch: Object.freeze({
        token: manifest.token,
        generation: manifest.generation,
        manifestDigest: manifest.manifestDigest,
      }),
      targetModuleExecutorAbi: MODULE_EXECUTOR_ENVIRONMENT_ABI,
      publisher: this.#publisher,
      serverSuccessorBasis: sharedHost
        ? (LOCAL_PROCESS_SERVER_RECORDS.get(retainedHost.child)?.recordId ?? null)
        : null,
    };
    const bound = sharedHost
      ? await bindProductionHostActivationInput(handoff, "channel")
      : await bindProductionHostActivationInput(handoff);
    // An accepted activation of a database, once acknowledged, is remembered unless another
    // attempt started meanwhile. A historical view is not: the next edit reads after it.
    const acknowledge =
      manifest.viewMode !== undefined || manifest.resources.database.kind === "absent"
        ? () => undefined
        : () => {
            if (this.#activationAttempt !== attempt) return;
            const entities = publishedEntitiesFromPublication(storedPublication);
            this.#acknowledged = Object.freeze({
              manifestDigest: manifest.manifestDigest,
              database: manifest.resources.database,
              publication: binding,
              shapes: bound.activationInput.shapes,
              entitiesDigest: shapeEntitiesDigest(entities),
              entities,
              entityJson: new Map(
                entities.map((entity) => [entity.name, shapeEntityCanonicalJson(entity)]),
              ),
              ...(retainedBefore === undefined
                ? {}
                : {
                    retainedEntities: retainedAfterActivation(
                      retainedBefore,
                      priorEntities,
                      entities,
                    ),
                  }),
            });
          };
    if (this.#recoveryEndpoint !== undefined) {
      const check = (port: DatabasePort) =>
        requireCurrentProductionProjectShapes({
          port,
          entities: publishedEntitiesFromPublication(storedPublication),
          activationInput: bound.activationInput,
        });
      if (managedConnection !== undefined) {
        await withProjectServiceManagedDatabasePort(managedConnection, check);
      } else if (sqlite !== undefined) {
        await this.options.sqliteDatabase!.withDatabasePort(check);
      } else if (pglite !== undefined) {
        const borrowed = await connectBorrowedPGlite({
          ...pglite,
          socketPath: resolve(this.options.project.root, pglite.socketPath),
        });
        try {
          await check(borrowed.port);
        } finally {
          await borrowed.close();
        }
      }
    }
    // The child still owns the authoritative bind; this is a no-mutation
    // eligibility check before launching the candidate.
    if (!sharedHost) {
      try {
        await requireAvailableLoopbackPort(
          this.#dependencies.httpEndpoints,
          manifest.endpoint.port,
        );
      } catch (error) {
        if (errorCode(error) === "EADDRINUSE") this.#applicationPortCollision = true;
        throw error;
      }
    }
    // A live host's successor travels on its channel and writes nothing under the runtime root.
    if (!sharedHost) {
      await this.#ensureRuntimeRoot();
      await mkdir(dirname(this.#paths(manifest).pidPath), { mode: 0o700 });
      await mkdir(this.#paths(manifest).candidateDirectory, { mode: 0o700 });
      const candidateStats = await lstat(this.#paths(manifest).candidateDirectory);
      if (
        !candidateStats.isDirectory() ||
        candidateStats.isSymbolicLink() ||
        (await realpath(this.#paths(manifest).candidateDirectory)) !==
          resolve(this.#paths(manifest).candidateDirectory)
      ) {
        throw new Error("candidate runtime directory is not exact");
      }
      this.#ownedCandidates.set(
        this.#paths(manifest).candidateDirectory,
        ownedFileIdentity(candidateStats),
      );
    }
    let priorArtifact: LocalProcessPayload["priorArtifact"];
    // Only a new process reads the prior artifact; a live host uses its own active artifact.
    if (manifest.predecessor !== undefined && !sharedHost) {
      const priorPublication = await this.#publication(manifest.predecessor.publication);
      const file = acceptedServerArtifactFile(priorPublication);
      if (file.digest !== manifest.predecessor.artifactDigest) {
        throw productionHostActivationFault(
          "publication-identity-mismatch",
          "predecessor artifact differs from the exact candidate manifest",
        );
      }
      priorArtifact = Object.freeze({
        contentBase64: base64Of(projectPublishedFileBytes(file)),
        digest: file.digest,
        piecesBase64: Object.freeze(
          Object.fromEntries(
            priorPublication.material.files
              .filter((piece) => piece.role === "server-piece")
              .map((piece) => [piece.digest, base64Of(projectServerPieceBytes(piece))]),
          ),
        ),
      });
    }
    const identity = Object.freeze({
      hostStaticIdentity: manifestHostIdentity,
      ...(ssrForConfiguration(this.options.project.configuration)
        ? { enableUiPlanBinding: true as const }
        : {}),
      runtimePackageMaterialIdentity: this.#runtimePackageMaterialIdentity,
      token: manifest.token,
      host: manifest.endpoint.host,
      port: manifest.endpoint.port,
      generation: manifest.generation,
      versionId: manifest.acceptedVersionId,
      manifestDigest: manifest.manifestDigest,
      ...(managedConnection === undefined
        ? {}
        : { database: managedDatabaseManifestOf(managedConnection) }),
      ...(pglite === undefined ? {} : { pglite }),
      ...(sqlite === undefined ? {} : { sqlite }),
    });
    publishInstalledMeasurement(() => ({ kind: "edit-stage", phase: "activation-bound" }));
    // A host with a database has an anonymous perimeter. The gateway serves the client files the
    // host's image leaves out to anonymous browsers, so their scan refuses the candidate before
    // its host receives it: a live host keeps serving, and no new one launches.
    const scanClientFiles = (): void => {
      if (manifest.resources.database.kind !== "absent")
        this.#perimeterScanned = scanGatewayClientFiles(storedPublication, this.#perimeterScanned);
    };
    let child: LaunchedProcess;
    let channelResult: unknown;
    let exited: Promise<number | null>;
    let stderr = "";
    if (sharedHost) {
      child = retainedHost.child;
      if (child.processId === undefined) throw new Error("retained local process has no pid");
      exited = exitCodeOf(child);
      this.#activation = { manifest, child };
      this.#children.set(this.#paths(manifest).launchOwnerPath, retainedHost);
      this.#sharedSuccessorByPrior.set(
        this.#paths(previousManifest).candidateDirectory,
        this.#paths(manifest).candidateDirectory,
      );
      if (!("channelActivation" in bound))
        throw new Error("live successor has no channel activation");
      scanClientFiles();
      // An early candidate's line precedes this successor's on the channel; the host adopts or
      // discards its preparation when this successor arrives. Nothing awaits from here to the
      // write, so no other line comes between.
      await this.#earlyTail;
      let hostIds = LOCAL_PROCESS_HOST_IDS.get(child);
      if (hostIds === undefined) {
        hostIds = { active: NO_HOST_IDS, inFlight: undefined };
        LOCAL_PROCESS_HOST_IDS.set(child, hostIds);
      }
      // The host holds the last early line's content until this line has taken its own: the line
      // relies on it when that line is this candidate's.
      const early = hostIds.early;
      hostIds.early = undefined;
      let base = hostIds.active;
      if (this.#early?.publicationRef === binding.publicationRef) {
        releaseServingAssets(this.#early.assets);
        this.#early = undefined;
        if (early !== undefined) base = new Set([...base, ...early]);
      }
      const line = bound.hostLine(base);
      const successor: ProjectServiceHostSuccessorV1 = Object.freeze({
        ...identity,
        revision: 2,
        activation: bound.channelActivation,
        artifact: line.wire,
        ...(bound.serverSuccessorBytes === undefined
          ? {}
          : {
              serverSuccessorJson: Buffer.from(bound.serverSuccessorBytes).toString("utf8"),
            }),
        ...(durable === undefined ? {} : { awaitDurable: true as const }),
      });
      // Until its reply is validated: a refused or lost successor leaves no base, since its host
      // may have switched to it before the child refused.
      let activeIds = NO_HOST_IDS;
      let reply: ReturnType<typeof ownRuntimeSuccessorReply>;
      let replyValue: unknown;
      try {
        hostIds.inFlight = line.ids;
        await writeJsonLine(retainedHost.activationCommand!, {
          revision: 2,
          successor,
        });
        if (durable !== undefined) {
          // The history write runs while the host admits and prepares; its outcome follows the
          // successor's line on the same channel.
          durable.start();
          void durable.durable
            .then((landed) =>
              writeJsonLine(retainedHost.activationCommand!, {
                revision: 1,
                kind: landed ? "durable" : "abandon",
                generation: manifest.generation,
              }),
            )
            .catch(() => undefined);
        }
        const whileActivating = this.#whileActivating;
        this.#whileActivating = undefined;
        try {
          whileActivating?.();
        } catch {
          // The caller's own work, never this host's failure: it falls back to doing it later.
        }
        replyValue = await Promise.race([
          retainedHost.activationReader!.read(this.#timeoutMs),
          exited.then((code) => {
            throw new Error(`local process exited during successor activation (${String(code)})`);
          }),
          ...(retainedHost.progressFailure === undefined ? [] : [retainedHost.progressFailure]),
        ]);
      } catch (error) {
        hostIds.inFlight = undefined;
        hostIds.active = NO_HOST_IDS;
        this.reportHostLoss(manifest, error);
        throw this.#activation?.failure ?? error;
      }
      try {
        const expectedReply = {
          token: manifest.token,
          generation: manifest.generation,
          manifestDigest: manifest.manifestDigest,
          versionId: manifest.acceptedVersionId,
          activationDigest: bound.activationDigest,
          releaseImageId: bound.releaseImageId,
          acceptedSelector: bound.activationInput.acceptedSelector,
        } as const;
        const refusal = childFailureFromActivationRefusal(replyValue, expectedReply);
        if (refusal !== undefined) {
          if (refusal.hostStopped) {
            const exitDeadline = this.#dependencies.now() + this.#timeoutMs;
            while (noExitObserved(child) && this.#dependencies.now() < exitDeadline) {
              await this.#dependencies.sleep(this.#pollMs);
            }
          }
          throw refusal;
        }
        reply = ownRuntimeSuccessorReply(replyValue, expectedReply);
        if (reply.processId !== child.processId) {
          throw new Error("runtime successor reply names a different host process");
        }
        activeIds = line.ids;
      } finally {
        hostIds.inFlight = undefined;
        hostIds.active = activeIds;
      }
      this.#receiveActivationRow(
        manifest,
        child,
        retainedHost.activationReader!,
        bound.activationDigest,
        acknowledge,
      );
      LOCAL_PROCESS_ACTIVE_MANIFESTS.set(
        this.#paths(manifest).launchOwnerPath,
        manifest.manifestDigest,
      );
      this.#liveLaunchOwner = this.#paths(manifest).launchOwnerPath;
      LOCAL_PROCESS_SERVER_RECORDS.set(
        child,
        Object.freeze({
          publicationRef: bound.publication.receipt.publicationRef,
          recordId: bound.artifact.serverRecordId ?? null,
          releaseImageId: bound.releaseImageId,
          serverSide: reply.serverSide,
        }),
      );
      this.#activated(bound.publication, bound.activationInput.acceptedSelector);
      this.options.onRuntimeSuccessorActivated?.(reply.executionDisposition, reply.stateReset);
      publishInstalledMeasurement(() => ({
        kind: "host-successor-disposition",
        projectRoot: this.options.project.root,
        installationEpochIdentity: this.#runtimePackageMaterialIdentity,
        hostProcessId: reply.processId,
        generation: manifest.generation,
        manifestDigest: manifest.manifestDigest,
        versionId: manifest.acceptedVersionId,
        acceptedSelector: Object.freeze({
          head: manifest.acceptedHead,
          acceptedRevisionId: manifest.acceptedRevisionId,
          acceptedRecordId: manifest.acceptedRecordId,
        }),
        activationDigest: reply.activationDigest,
        executionDisposition: reply.executionDisposition,
        ...(reply.stateReset === undefined ? {} : { stateReset: reply.stateReset.repair.params }),
        releaseImageId: bound.releaseImageId,
      }));
      channelResult = Object.freeze({
        revision: 2,
        token: manifest.token,
        processId: reply.processId,
        generation: manifest.generation,
        manifestDigest: manifest.manifestDigest,
        versionId: manifest.acceptedVersionId,
        activationDigest: reply.activationDigest,
      });
    } else {
      if (!("bootEnvelope" in bound)) throw new Error("fresh launch has no verified file envelope");
      // A candidate prepared early on the live host serves no new process: that host discards its
      // preparation.
      await this.#earlyTail;
      if (this.#early?.publicationRef === binding.publicationRef) {
        this.discardEarlyCandidate(this.#early.publicationRef);
        await this.#earlyTail;
      }
      scanClientFiles();
      // Read at each fresh launch, before anything is written: a malformed line refuses this
      // candidate with KST_ENV_FILE_LINE_INVALID. A retained host is not launched again: it holds this read until
      // a save applies a newer file to it (`applyEnvironment`).
      const projectEnvironment = await readProjectEnvironment(
        this.options.environmentPath ?? projectEnvironmentFile(this.options.project, "native").path,
      );
      // `userAssertion` is present exactly when auth is enabled.
      const { inherited, publicEnvironment } = await launchEnvironmentsOf(
        this.options.userAssertion !== undefined,
        projectEnvironment,
      );
      const payload: LocalProcessPayload = Object.freeze({
        ...identity,
        revision: 3,
        runtimeManifest: manifest,
        productionHostBootEnvelope: bound.bootEnvelope,
        artifactBase64: base64Of(bound.artifactBytes),
        ...(this.#dependencies.checkpoint === undefined ? {} : { childCheckpoints: true }),
        ...(this.options.userAssertion === undefined
          ? {}
          : { userAssertion: this.options.userAssertion }),
        ...(bound.serverSuccessorBytes === undefined
          ? {}
          : {
              serverSuccessorBase64: base64Of(bound.serverSuccessorBytes),
            }),
        ...(priorArtifact === undefined ? {} : { priorArtifact }),
      });
      await writePayload(this.#paths(manifest).payloadPath, payload);
      publishInstalledMeasurement(() => ({ kind: "edit-stage", phase: "payload-written" }));
      const launched = await this.#dependencies.launch({
        childEntryPath: this.#childEntryPath,
        projectRoot: this.options.project.root,
        projectPackageRoot: join(this.options.project.root, "node_modules"),
        runtimeOnlyPackages: (await this.options.runtimeOnlyPackages?.()) ?? [],
        inheritedEnvironment: inherited,
        projectEnvironment,
        payloadPath: this.#paths(manifest).payloadPath,
        pidPath: this.#paths(manifest).pidPath,
        token: manifest.token,
        manifestDigest: manifest.manifestDigest,
        versionId: manifest.acceptedVersionId,
        generation: manifest.generation,
        ...(managedConnection === undefined ? {} : { database: managedConnection }),
        ...(pglite === undefined ? {} : { pglite: true as const }),
      });
      child = launched.child;
      this.#activation = { manifest, child };
      const childProcessId = child.processId;
      if (childProcessId === undefined) throw new Error("local process did not publish a pid");
      this.options.onHostProcessCreated?.(childProcessId);
      publishInstalledMeasurement(() => ({
        kind: "host-launch",
        projectRoot: this.options.project.root,
        installationEpochIdentity: this.#runtimePackageMaterialIdentity,
        hostProcessId: childProcessId,
        generation: manifest.generation,
        manifestDigest: manifest.manifestDigest,
        versionId: manifest.acceptedVersionId,
        acceptedSelector: Object.freeze({
          head: manifest.acceptedHead,
          acceptedRevisionId: manifest.acceptedRevisionId,
          acceptedRecordId: manifest.acceptedRecordId,
        }),
        releaseImageId: bound.releaseImageId,
      }));
      if (launched.handlerFailures !== undefined) {
        void serveProjectServiceHostChildHandlerFailures(launched.handlerFailures, (failure) =>
          this.options.onHandlerFailure?.(failure),
        ).catch(() => {
          // The channel ended with the child; a lost report changes no answer.
        });
      }
      const progress = forwardChildProgress(
        launched,
        manifest,
        (generation) => this.#progressManifestByGeneration.get(generation),
        this.#dependencies.checkpoint,
      );
      const progressFailure = progress.then(
        () => new Promise<never>(() => undefined),
        (error: unknown) => Promise.reject(error),
      );
      LOCAL_PROCESS_ACTIVE_MANIFESTS.set(
        this.#paths(manifest).launchOwnerPath,
        manifest.manifestDigest,
      );
      this.#liveLaunchOwner = this.#paths(manifest).launchOwnerPath;
      LOCAL_PROCESS_SERVER_RECORDS.set(
        child,
        Object.freeze({
          publicationRef: bound.publication.receipt.publicationRef,
          recordId: bound.artifact.serverRecordId ?? null,
          releaseImageId: bound.releaseImageId,
        }),
      );
      this.#activated(bound.publication, bound.activationInput.acceptedSelector);
      // The boot carried every id inline; a boot that fails ends this child.
      LOCAL_PROCESS_HOST_IDS.set(child, {
        active: bound.hostIds ?? NO_HOST_IDS,
        inFlight: undefined,
      });
      this.#children.set(
        this.#paths(manifest).launchOwnerPath,
        Object.freeze({
          child,
          lifeline: launched.lifeline,
          hostStaticIdentity: this.#hostStaticIdentityFor(
            manifest.managedDatabase,
            manifest.pglite,
            manifest.sqlite,
          ),
          environment: {
            held: hostChildEnvironment({
              inherited,
              projectEnvironment,
              managedDatabase: managedConnection !== undefined,
            }),
            publicEnvironment,
            managedDatabase: managedConnection !== undefined,
          },
          ...(launched.activationCommand === undefined
            ? {}
            : { activationCommand: launched.activationCommand }),
          ...(launched.activationReply === undefined
            ? {}
            : (() => {
                const previews = new HostPreviewReplies();
                return {
                  activationReply: launched.activationReply,
                  activationReader: createChildJsonLineReader(launched.activationReply, previews),
                  previews,
                };
              })()),
          progressFailure,
        }),
      );
      // The child is fenced on its gate channel. It durably publishes its process start-time
      // and executable identity before this parent can authorize any database
      // open. The independent lifeline channel closes on parent death, so a child
      // that passed the gate terminates without recovered PID signalling.
      await this.#waitForLaunchOwner(manifest, child);
      await this.#dependencies.checkpoint?.("owner-durable-before-gate", manifest);
      await endChannelWithLine(launched.gate, manifest.token);
      await this.#dependencies.checkpoint?.("gate-open", manifest);
      await endChannelWithLine(launched.credential, bound.verificationKey);
      // Read stderr and readiness from here on: a host that ends while its fresh database starts
      // reports there, and Node discards an unread child stream when the child exits.
      // Exit can precede delivery of the child's final failure row; the reader waits for that row
      // (or channel EOF) and enforces the boot timeout.
      const readiness = readChildJsonLine(launched.readiness, this.#timeoutMs);
      readiness.catch(() => undefined);
      child.stderr?.setEncoding("utf8");
      // Keep the head too: an error's message precedes its stack, which alone can fill the tail.
      let stderrHead = "";
      let stderrTail = "";
      child.stderr?.on("data", (chunk: string) => {
        if (stderrHead.length < 2_000) {
          const taken = chunk.slice(0, 2_000 - stderrHead.length);
          stderrHead += taken;
          chunk = chunk.slice(taken.length);
        }
        stderrTail = `${stderrTail}${chunk}`.slice(-2_000);
        stderr = stderrTail === "" ? stderrHead : `${stderrHead}\n...\n${stderrTail}`;
      });
      exited = exitCodeOf(child);
      const failureIdentity = {
        token: manifest.token,
        processId: childProcessId,
        generation: manifest.generation,
        manifestDigest: manifest.manifestDigest,
        versionId: manifest.acceptedVersionId,
      };
      try {
        if (managedConnection !== undefined) {
          if (launched.databaseCredential === undefined) {
            throw new Error("managed database credential channel is absent");
          }
          await endChannelWithLine(launched.databaseCredential, managedConnection.password);
        } else if (pglite !== undefined) {
          if (launched.databaseCredential === undefined) {
            throw new Error("PGlite database admission channel is absent");
          }
          if (fresh !== undefined)
            await this.#admitFresh(manifest, fresh, launched, readiness, failureIdentity);
          await endChannelWithLine(launched.databaseCredential, manifest.token);
        } else if (launched.databaseCredential !== undefined) {
          throw new Error("a child without a database exposed a database credential channel");
        }
        this.options.onHostGateOpened?.();
        channelResult = await Promise.race([readiness, progressFailure]);
        const childFailure = childFailureFromReadiness(channelResult, failureIdentity);
        if (childFailure !== undefined) {
          this.#applicationPortCollision =
            childFailure.code === "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN" &&
            childFailure.repair?.params.reason === "application-port-in-use" &&
            childFailure.repair.params.port === String(manifest.endpoint.port);
          throw childFailure;
        }
        // Failed boots belong to candidate cleanup, not recovery of the last served host.
        this.#watchHost(manifest, launched);
      } catch (error) {
        if (error instanceof LocalProcessChildFailureError) {
          throw new LocalProcessChildFailureError(
            error.code,
            error.fault,
            `${error.message}${stderr.length === 0 ? "" : `: ${stderr}`}`,
            error.candidateDisposition,
            error.repair,
            error.hostStopped,
            error.shapeActivated,
          );
        }
        throw new Error(`${error instanceof Error ? error.message : String(error)}: ${stderr}`, {
          cause: error,
        });
      }
    }
    const deadline = this.#dependencies.now() + this.#timeoutMs;
    const endpoint = `http://${manifest.endpoint.host}:${manifest.endpoint.port}`;
    const channelEvidence = exactKeys(
      channelResult,
      [
        "revision",
        "token",
        "processId",
        "generation",
        "manifestDigest",
        "versionId",
        "activationDigest",
      ],
      "local process readiness responder",
    );
    if (
      channelEvidence.revision !== 2 ||
      channelEvidence.token !== manifest.token ||
      channelEvidence.processId !== child.processId ||
      channelEvidence.generation !== manifest.generation ||
      channelEvidence.manifestDigest !== manifest.manifestDigest ||
      channelEvidence.versionId !== manifest.acceptedVersionId ||
      channelEvidence.activationDigest !== bound.activationDigest
    ) {
      throw new Error(
        "local process readiness responder differs from the launched child authority",
      );
    }
    // A fresh host's boot committed its activation before it reported ready, except for a
    // record whose row already exists: that boot writes nothing and the database's latest stays
    // the predecessor. So a boot is the latest only when there was none or it was this record.
    // A recovery relaunch is not acknowledged.
    if (
      !sharedHost &&
      this.#recoveryEndpoint === undefined &&
      (manifest.predecessor === undefined ||
        manifest.predecessor.publication.acceptedRecordId === manifest.acceptedRecordId)
    )
      acknowledge();
    const responder: LocalProcessChildReadinessV2 = Object.freeze({
      revision: 2,
      token: channelEvidence.token as string,
      processId: channelEvidence.processId as number,
      generation: channelEvidence.generation as number,
      manifestDigest: channelEvidence.manifestDigest as string,
      versionId: channelEvidence.versionId as string,
      activationDigest: channelEvidence.activationDigest as `b3:${string}`,
    });
    await this.#dependencies.checkpoint?.("readiness-channel", manifest);
    publishInstalledMeasurement(() => ({
      kind: "host-readiness-channel",
      projectRoot: this.options.project.root,
      hostProcessId: responder.processId,
      generation: manifest.generation,
    }));
    const readyReceipt = (verified: boolean) =>
      ownReadiness(
        Object.freeze({
          adapter: LOCAL_PROCESS_ADAPTER,
          projectRoot: manifest.projectRoot,
          lease: manifest.lease,
          generation: manifest.generation,
          publicationRef: manifest.publicationRef,
          acceptedVersionId: manifest.acceptedVersionId,
          acceptedHead: manifest.acceptedHead,
          acceptedRevisionId: manifest.acceptedRevisionId,
          acceptedRecordId: manifest.acceptedRecordId,
          manifestDigest: manifest.manifestDigest,
          evidence: Object.freeze({
            kind: LOCAL_PROCESS_READINESS,
            endpoint,
            responder,
            ...(verified ? { httpStatus: 200 } : { basis: "activation-reply" }),
            absence: Object.freeze({
              database: manifest.resources.database.kind === "absent",
              schema: manifest.resources.schema.kind === "absent",
              container: manifest.resources.container.kind === "absent",
            }),
            ...(managedConnection === undefined
              ? {}
              : {
                  managedDatabase: Object.freeze({
                    projectInstanceId: managedConnection.projectInstanceId,
                    resourceManifestDigest: managedConnection.resourceManifestDigest,
                  }),
                }),
            ...(pglite === undefined ? {} : { pglite }),
            ...(sqlite === undefined ? {} : { sqlite }),
          }),
        }),
      );
    if (sharedHost && this.options.verifyServing !== true) {
      const readiness = readyReceipt(false);
      await this.#dependencies.checkpoint?.("readiness-accepted", manifest);
      this.assertActivationCurrent(manifest);
      return readiness;
    }
    while (this.#dependencies.now() < deadline) {
      const exit = await Promise.race([exited, this.#dependencies.sleep(0).then(() => undefined)]);
      if (exit !== undefined)
        throw new Error(`local process exited before readiness (${String(exit)}): ${stderr}`);
      try {
        const ready = await this.#dependencies.httpEndpoints.fetch(`${endpoint}/health`, {
          headers: { authorization: `Bearer ${manifest.token}` },
          signal: AbortSignal.timeout(
            Math.max(1, Math.min(250, deadline - this.#dependencies.now())),
          ),
        });
        if (ready.status === 200) {
          const identity = exactKeys(
            (await ready.json()) as unknown,
            ["ok", "tenantId", "serving"],
            "server-host health response",
          );
          if (
            identity.ok !== true ||
            identity.tenantId !== this.#tenantId ||
            identity.serving !== manifest.acceptedVersionId
          ) {
            throw new Error("server-host readiness returned the wrong tenant or serving version");
          }
          const [durableOwner, durablePid, observedOwner, durableReadinessValue]: [
            LocalProcessLaunchOwnerV1 | null,
            number | null,
            LocalProcessIdentityV1 | null,
            unknown,
          ] = await Promise.all([
            this.#readLaunchOwner(manifest),
            this.#pid(manifest),
            this.#dependencies.processIdentity.of(child.processId!),
            readJson(join(dirname(this.#paths(manifest).pidPath), "readiness.json")),
          ]);
          const durableReadiness = exactKeys(
            durableReadinessValue,
            [
              "revision",
              "token",
              "processId",
              "generation",
              "manifestDigest",
              "versionId",
              "activationDigest",
            ],
            "durable local process readiness",
          );
          if (
            durableOwner === null ||
            durablePid !== child.processId ||
            observedOwner === null ||
            durableOwner.processId !== child.processId ||
            !sameProcessIdentity(durableOwner, observedOwner) ||
            durableReadiness.revision !== 2 ||
            durableReadiness.token !== manifest.token ||
            durableReadiness.processId !== child.processId ||
            durableReadiness.generation !== durableOwner.generation ||
            durableReadiness.manifestDigest !== durableOwner.manifestDigest ||
            durableReadiness.versionId !== durableOwner.versionId ||
            (!sharedHost && durableReadiness.activationDigest !== bound.activationDigest)
          ) {
            throw new Error("successor ownership and readiness are not durably exact");
          }
          const readiness = readyReceipt(true);
          await this.#dependencies.checkpoint?.("readiness-accepted", manifest);
          return readiness;
        }
      } catch (error) {
        if (
          error instanceof Error &&
          /wrong tenant or serving version|keys are invalid|is invalid|is missing/.test(
            error.message,
          )
        )
          throw error;
      }
      await this.#dependencies.sleep(this.#pollMs);
    }
    throw new Error(`local process readiness timed out after ${this.#timeoutMs}ms`);
  }

  /**
   * Waits until the fresh database `manifest` names is ready, then validates the manifest in full.
   * A failed start or validation, or a host that ended first, refuses the candidate; the host's
   * database admission channel is closed unanswered, so it ends without opening the database.
   * An unadmitted host reports nothing on `readiness` but a failure, and its channel ends with
   * it, so a settled `readiness` refuses the candidate with that host's own failure, if any.
   */
  async #admitFresh(
    manifest: LocalProcessResourceManifestV2,
    fresh: FreshPgliteV1,
    launched: LaunchedLocalProcess,
    readiness: Promise<unknown>,
    identity: LocalProcessChildFailureIdentity,
  ): Promise<void> {
    try {
      const ended = await Promise.race([
        fresh.ready.then(() => undefined),
        readiness.then(
          (row) => ({ row, error: undefined }),
          (error: unknown) => ({ row: undefined, error }),
        ),
      ]);
      if (ended !== undefined) {
        throw (
          childFailureFromReadiness(ended.row, identity) ??
          new Error("local process ended before its database was ready", { cause: ended.error })
        );
      }
      if (this.#fresh !== undefined && this.#freshOf(manifest) === this.#fresh)
        this.#fresh.settled = true;
      await this.validateManifest(manifest);
      const current = ownBorrowedPgliteBinding(await this.options.borrowedPglite!());
      if (canonicalDigest(current) !== canonicalDigest(manifest.pglite))
        throw new TypeError("PGlite worker binding differs from the candidate manifest");
    } catch (error) {
      launched.databaseCredential?.destroy();
      throw error;
    }
  }

  async validateReadiness(
    manifestValue: ProjectRuntimeManifestV1,
    readinessValue: ProjectReadinessReceiptV1,
  ): Promise<void> {
    const manifest = ownManifest(manifestValue);
    const readiness = ownReadiness(readinessValue);
    if (
      !sameLease(readiness.lease, manifest.lease) ||
      readiness.generation !== manifest.generation ||
      readiness.publicationRef !== manifest.publicationRef ||
      readiness.acceptedVersionId !== manifest.acceptedVersionId ||
      !sameFinalProjectHeadV2(readiness.acceptedHead, manifest.acceptedHead) ||
      readiness.acceptedRevisionId !== manifest.acceptedRevisionId ||
      readiness.acceptedRecordId !== manifest.acceptedRecordId ||
      readiness.manifestDigest !== manifest.manifestDigest ||
      readiness.evidence.responder.token !== manifest.token ||
      readiness.evidence.responder.generation !== manifest.generation ||
      readiness.evidence.responder.manifestDigest !== manifest.manifestDigest ||
      readiness.evidence.responder.versionId !== manifest.acceptedVersionId ||
      readiness.evidence.endpoint !==
        `http://${manifest.endpoint.host}:${manifest.endpoint.port}` ||
      !readinessDatabaseCorresponds(manifest, readiness)
    ) {
      throw new TypeError("readiness evidence does not correspond to the exact candidate manifest");
    }
  }

  async validatePublication(
    binding: ProjectPublicationBindingV1,
    manifestValue: ProjectRuntimeManifestV1,
    readinessValue: ProjectReadinessReceiptV1,
  ): Promise<void> {
    const manifest = ownManifest(manifestValue);
    const readiness = ownReadiness(readinessValue);
    const ownedBinding = ownPublication(binding);
    await this.validateReadiness(manifest, readiness);
    if (
      ownedBinding.publicationRef !== manifest.publicationRef ||
      ownedBinding.acceptedVersionId !== manifest.acceptedVersionId ||
      !sameFinalProjectHeadV2(ownedBinding.acceptedHead, manifest.acceptedHead) ||
      ownedBinding.acceptedRevisionId !== manifest.acceptedRevisionId ||
      ownedBinding.acceptedRecordId !== manifest.acceptedRecordId
    ) {
      throw new TypeError("durable publication binding differs from the active manifest");
    }
    await this.#publication(binding);
    // A retained live child received the successor inline; only fresh launches have a payload file.
    const retained = this.#children.get(this.#paths(manifest).launchOwnerPath);
    if (
      (retained === undefined || !noExitObserved(retained.child)) &&
      !(await recordExists(this.#paths(manifest).payloadPath))
    ) {
      if ((await this.observe(manifest)) === "absent") return;
      throw new TypeError("active boot envelope is absent");
    }
  }

  async #ensureRuntimeRoot(): Promise<void> {
    const runtime = dirname(this.#runtimeRoot);
    for (const directory of [runtime, this.#runtimeRoot]) {
      try {
        await mkdir(directory, { mode: 0o700 });
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
      }
      const observed = await lstat(directory);
      if (
        !observed.isDirectory() ||
        observed.isSymbolicLink() ||
        (await realpath(directory)) !== resolve(directory)
      ) {
        throw new Error("local process runtime root is not an exact directory");
      }
    }
  }

  async #pid(manifest: LocalProcessResourceManifestV2): Promise<number | null> {
    const value = await readJson(this.#paths(manifest).pidPath);
    if (value === null) return null;
    const row = exactKeys(value, ["revision", "token", "processId"], "process identity");
    if (
      row.revision !== 1 ||
      row.token !== manifest.token ||
      !Number.isSafeInteger(row.processId) ||
      (row.processId as number) < 1
    ) {
      throw new Error("recorded process identity is invalid");
    }
    return row.processId as number;
  }

  async #identityIsExact(manifest: LocalProcessResourceManifestV2, pid: number): Promise<boolean> {
    const owner = await this.#readLaunchOwner(manifest);
    if (owner === null || owner.processId !== pid) return false;
    const observed = await this.#dependencies.processIdentity.of(pid);
    if (observed === null || !sameProcessIdentity(owner, observed)) return false;
    const command = await this.#dependencies.processIdentity.commandLine(pid);
    return (
      command !== null &&
      command.includes(manifest.token) &&
      command.includes(
        join(
          this.#runtimeRoot,
          localProcessCandidateName(owner.generation, owner.token),
          "publication.json",
        ),
      ) &&
      command.includes(owner.manifestDigest) &&
      command.includes(owner.versionId)
    );
  }

  async observe(value: ProjectRuntimeManifestV1): Promise<ProjectRuntimeObservation> {
    const manifest = ownManifest(value);
    const retained = this.#children.get(this.#paths(manifest).launchOwnerPath);
    const activeManifest = LOCAL_PROCESS_ACTIVE_MANIFESTS.get(
      this.#paths(manifest).launchOwnerPath,
    );
    if (
      retained !== undefined &&
      noExitObserved(retained.child) &&
      activeManifest !== undefined &&
      activeManifest !== manifest.manifestDigest
    )
      return "absent";
    let processState: ManifestBoundProcessState;
    try {
      processState = await proveManifestBoundProcessState(manifest, {
        requireProcessRecord: false,
        projectRoot: this.options.project.root,
        dependencies: this.#dependencies,
      });
    } catch (error) {
      const retainedPid = retained?.child.processId;
      if (retained === undefined || !noExitObserved(retained.child) || retainedPid === undefined)
        return "unproved";
      const owner = await this.#readLaunchOwner(manifest);
      const observed = await this.#dependencies.processIdentity.of(retainedPid);
      if (observed === null) return "unproved";
      if (
        owner === null ||
        owner.processId !== retainedPid ||
        !sameProcessIdentity(owner, observed)
      )
        throw error;
      const recordedPid = await this.#pid(manifest);
      if (recordedPid === null) return "unproved";
      if (recordedPid !== retainedPid) throw error;
      processState = Object.freeze({
        kind: "live",
        processId: retainedPid,
        processRecord: true,
        owner,
      });
    }
    if (processState.kind === "absent") {
      if (retained !== undefined && noExitObserved(retained.child)) return "unproved";
      return "absent";
    }
    if (!processState.processRecord) return "unproved";
    const pid = processState.processId;
    publishEditStage("observe-process-proved");
    try {
      const response = await this.#healthResponse(manifest);
      publishEditStage("observe-health-responded");
      if (response.status !== 200) return "unproved";
      const identity = exactKeys(
        (await response.json()) as unknown,
        ["ok", "tenantId", "serving"],
        "server-host health response",
      );
      const readiness = await readJson(
        join(dirname(this.#paths(manifest).pidPath), "readiness.json"),
      );
      const responder = exactKeys(
        readiness,
        [
          "revision",
          "token",
          "processId",
          "generation",
          "manifestDigest",
          "versionId",
          "activationDigest",
        ],
        "owned readiness record",
      );
      return identity.ok === true &&
        identity.tenantId === this.#tenantId &&
        identity.serving === manifest.acceptedVersionId &&
        responder.revision === 2 &&
        responder.token === manifest.token &&
        responder.processId === pid &&
        responder.generation === processState.owner.generation &&
        responder.manifestDigest === processState.owner.manifestDigest &&
        responder.versionId === processState.owner.versionId
        ? "ready"
        : "unproved";
    } catch {
      return "unproved";
    }
  }

  /**
   * The proved process's `/health` response. The 2 s timer runs on this process's own event loop,
   * so a stall here (a browser service process committing history or installing a release) fires
   * it before a prompt answer is read; one aborted or refused connection is therefore retried,
   * up to three attempts. Any response, including a non-200 one, is returned as observed.
   */
  async #healthResponse(manifest: LocalProcessResourceManifestV2): Promise<Response> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.#dependencies.httpEndpoints.fetch(
          `http://${manifest.endpoint.host}:${manifest.endpoint.port}/health`,
          {
            headers: { authorization: `Bearer ${manifest.token}` },
            signal: AbortSignal.timeout(Math.max(1, Math.min(2_000, this.#timeoutMs))),
          },
        );
      } catch (error) {
        if (attempt >= 3) throw error;
      }
    }
  }

  /** Exact host-liveness evidence for a failed successor whose candidate metadata was removed. */
  async proveRetainedHost(value: ProjectLifecycleActiveV1): Promise<boolean> {
    const manifest = ownManifest(value.manifest);
    const readiness = ownReadiness(value.readiness);
    const retained = this.#children.get(this.#paths(manifest).launchOwnerPath);
    const retainedPid = retained?.child.processId;
    const identity = this.#hostStaticIdentityFor(
      manifest.managedDatabase,
      manifest.pglite,
      manifest.sqlite,
    );
    if (
      retained === undefined ||
      (retained.hostStaticIdentity !== identity &&
        LOCAL_PROCESS_ATTACHED_DATABASES.get(retained.child)?.hostStaticIdentity !== identity) ||
      !noExitObserved(retained.child) ||
      retainedPid === undefined
    ) {
      return false;
    }
    try {
      await this.validateReadiness(manifest, readiness);
      const owner = await this.#readLaunchOwner(manifest);
      const recordedPid = await this.#pid(manifest);
      const observed = await this.#dependencies.processIdentity.of(retainedPid);
      if (
        owner === null ||
        recordedPid !== retainedPid ||
        observed === null ||
        owner.processId !== retainedPid ||
        !sameProcessIdentity(owner, observed)
      ) {
        return false;
      }
      const response = await this.#dependencies.httpEndpoints.fetch(
        `http://${manifest.endpoint.host}:${manifest.endpoint.port}/health`,
        {
          headers: { authorization: `Bearer ${manifest.token}` },
          signal: AbortSignal.timeout(Math.max(1, Math.min(2_000, this.#timeoutMs))),
        },
      );
      if (response.status !== 200) return false;
      const identity = exactKeys(
        (await response.json()) as unknown,
        ["ok", "tenantId", "serving"],
        "retained server-host health response",
      );
      return (
        identity.ok === true &&
        identity.tenantId === this.#tenantId &&
        identity.serving === manifest.acceptedVersionId
      );
    } catch {
      return false;
    }
  }

  async #stopExact(manifest: LocalProcessResourceManifestV2): Promise<void> {
    const live = this.#children.get(this.#paths(manifest).launchOwnerPath);
    const successorPath = this.#sharedSuccessorByPrior.get(
      this.#paths(manifest).candidateDirectory,
    );
    const successor =
      successorPath === undefined
        ? undefined
        : this.#children.get(this.#paths(manifest).launchOwnerPath);
    if (
      live !== undefined &&
      successor === live &&
      noExitObserved(successor.child) &&
      !EXPECTED_HOST_EXITS.has(successor.child)
    ) {
      this.#sharedSuccessorByPrior.delete(this.#paths(manifest).candidateDirectory);
      return;
    }
    const owner = await this.#readLaunchOwner(manifest);
    const recordedPid = await this.#pid(manifest);
    if (recordedPid !== null && (owner === null || recordedPid !== owner.processId)) {
      throw new Error("process manifest differs from durable launch ownership");
    }
    // A retained child without an exit code (running, or ended by a signal) still names its pid.
    const pid =
      owner?.processId ??
      (live !== undefined && (live.child.exitState()?.code ?? null) === null
        ? (live.child.processId ?? null)
        : null);
    if (live !== undefined) EXPECTED_HOST_EXITS.add(live.child);
    if (pid !== null) {
      await stopExactHostProcess(
        {
          pid,
          owner,
          exact: await this.#identityIsExact(manifest, pid),
          ...(live === undefined ? {} : { live }),
        },
        this.#dependencies,
      );
    }
    live?.lifeline.destroy();
    LOCAL_PROCESS_ACTIVE_MANIFESTS.delete(this.#paths(manifest).launchOwnerPath);
    if (live === undefined) this.#children.delete(this.#paths(manifest).launchOwnerPath);
    else {
      for (const [path, retained] of this.#children) {
        if (retained === live) this.#children.delete(path);
      }
    }
  }

  async cleanupCandidate(
    value: ProjectRuntimeManifestV1,
    previousActive?: ProjectLifecycleActiveV1,
  ): Promise<void> {
    const manifest = ownManifest(value);
    await this.validateManifest(manifest, "explicit-teardown");
    try {
      await this.#removeCandidate(manifest, previousActive);
    } finally {
      // A removed or stopped candidate no longer holds its serving assets.
      const revision = servingAssetRevisionOf(this.#runtimeRoot, manifest.generation);
      releaseServingAssets(revision);
      if (LOCAL_PROCESS_SERVING_ASSETS.get(this.#runtimeRoot) === revision) {
        LOCAL_PROCESS_SERVING_ASSETS.delete(this.#runtimeRoot);
      }
    }
  }

  async #removeStoppedLaunch(manifest: LocalProcessResourceManifestV2): Promise<void> {
    const owner = await this.#readLaunchOwner(manifest);
    if (owner !== null && owner.generation !== manifest.generation) {
      // A failed successor can stop the launch before its boot candidate was retired.
      const bootDirectory = join(
        this.#runtimeRoot,
        localProcessCandidateName(owner.generation, owner.token),
      );
      await rm(bootDirectory, { recursive: true, force: true });
      this.#ownedCandidates.delete(bootDirectory);
    }
    await rm(dirname(this.#paths(manifest).pidPath), { recursive: true, force: true });
  }

  async #removeCandidate(
    manifest: LocalProcessResourceManifestV2,
    previousActive?: ProjectLifecycleActiveV1,
  ): Promise<void> {
    const previousManifest =
      previousActive === undefined ? undefined : ownManifest(previousActive.manifest);
    const candidateHost = this.#children.get(this.#paths(manifest).launchOwnerPath);
    const previousHost =
      previousManifest === undefined
        ? undefined
        : this.#children.get(this.#paths(previousManifest).launchOwnerPath);
    const failedSharedSuccessor =
      previousManifest !== undefined &&
      candidateHost !== undefined &&
      candidateHost === previousHost &&
      noExitObserved(candidateHost.child) &&
      !EXPECTED_HOST_EXITS.has(candidateHost.child) &&
      this.#sharedSuccessorByPrior.get(this.#paths(previousManifest).candidateDirectory) ===
        this.#paths(manifest).candidateDirectory;
    if (failedSharedSuccessor) {
      this.#sharedSuccessorByPrior.delete(this.#paths(previousManifest).candidateDirectory);
    }
    let parent;
    try {
      parent = await exactDirectory(dirname(this.#paths(manifest).candidateDirectory));
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        if (!failedSharedSuccessor) await this.#stopExact(manifest);
        return;
      }
      throw error;
    }
    try {
      let candidate;
      try {
        candidate = await nodeOwnedDirectory.open(
          parent,
          basename(this.#paths(manifest).candidateDirectory),
          constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
        );
      } catch (error) {
        if (errorCode(error) === "ENOENT") {
          if (!failedSharedSuccessor) {
            const preservesHost = this.#sharedSuccessorByPrior.has(
              this.#paths(manifest).candidateDirectory,
            );
            await this.#stopExact(manifest);
            if (!preservesHost) await this.#removeStoppedLaunch(manifest);
          }
          return;
        }
        throw error;
      }
      try {
        const observed = await candidate.stat();
        const expected =
          this.#ownedCandidates.get(this.#paths(manifest).candidateDirectory) ??
          ownedFileIdentity(observed);
        if (!sameOwnedFile(expected, observed))
          throw productionHostActivationFault(
            "artifact-path-refused",
            "candidate directory identity changed",
          );
        if (!this.#ownedCandidates.has(this.#paths(manifest).candidateDirectory)) {
          const payload = JSON.parse(
            (await readOwnedRegularFile(candidate, "publication.json")).toString("utf8"),
          ) as LocalProcessPayload;
          if (
            payload.token !== manifest.token ||
            payload.generation !== manifest.generation ||
            payload.manifestDigest !== manifest.manifestDigest ||
            payload.versionId !== manifest.acceptedVersionId
          ) {
            throw productionHostActivationFault(
              "artifact-path-refused",
              "recovered candidate has no exact owned payload",
            );
          }
        }
        const successorPath = this.#sharedSuccessorByPrior.get(
          this.#paths(manifest).candidateDirectory,
        );
        const successor =
          successorPath === undefined
            ? undefined
            : this.#children.get(this.#paths(manifest).launchOwnerPath);
        const preservesHost =
          successor !== undefined &&
          noExitObserved(successor.child) &&
          !EXPECTED_HOST_EXITS.has(successor.child);
        if (!failedSharedSuccessor) await this.#stopExact(manifest);
        await removeOwnedEntry(parent, basename(this.#paths(manifest).candidateDirectory), {
          expected,
        });
        this.#ownedCandidates.delete(this.#paths(manifest).candidateDirectory);
        if (!preservesHost && !failedSharedSuccessor) {
          await this.#removeStoppedLaunch(manifest);
        }
      } finally {
        await candidate.close();
      }
    } finally {
      await parent.close();
    }
  }

  stop(value: ProjectRuntimeManifestV1): Promise<void> {
    if (this.#acknowledged?.manifestDigest === value.manifestDigest) this.#acknowledged = undefined;
    return this.cleanupCandidate(value);
  }
}

export function createProjectLocalProcessLifecycle(
  options: LocalProcessAdapterOptions & {
    readonly lifecycleStore?: ProjectLifecycleStore;
    readonly mutationLeaseDependencies?: ProjectMutationLeaseDependencies;
  },
): ProjectLocalProcessLifecycle {
  const adapter = new NodeLocalProcessAdapter(options);
  const store =
    options.lifecycleStore ??
    new FsProjectLifecycleStore(
      join(options.project.karstDirectory, "state", "lifecycle", "local-process.json"),
    );
  const lease = leaseBinding(options.lease);
  const kernel = new ProjectLifecycleKernel({
    projectRoot: ".",
    lease,
    store,
    adapter,
    verifyLease: () =>
      verifyProjectMutationLease(
        options.project,
        options.lease,
        options.mutationLeaseDependencies ?? nodeProjectMutationLeaseDependencies,
      ),
  });
  const reconcile = async (
    publication: BoundProjectPublication,
    expected: ProjectPublicationActivationSelector,
    transitionObserver?: ProjectLifecycleTransitionObserver,
    deferRecords = false,
    whileActivating?: () => void,
    durable?: ProjectDurableGateV1,
  ): Promise<ProjectLifecycleReconcileResult> => {
    try {
      const receipt = publication.receipt;
      const selector = Object.freeze(expected);
      if (
        !sameFinalProjectHeadV2(receipt.acceptedHead, selector.head) ||
        receipt.acceptedRevisionId !== selector.acceptedRevisionId
      ) {
        throw productionHostActivationFault(
          "record-revision-head-mismatch",
          "accepted selector differs from the publication receipt",
        );
      }
      adapter.handPublication(publication, selector, whileActivating, durable);
      const before = await store.read();
      const priorActive = before?.phase.kind === "active" ? before.phase.active : undefined;
      // The kernel and host activation advance their record-bound manifests and receipts.
      const reconciled = await adapter.withApplicationPortRetry(() =>
        kernel.reconcileAccepted(
          Object.freeze({
            publicationRef: receipt.publicationRef,
            acceptedVersionId: receipt.versionId,
            acceptedHead: selector.head,
            acceptedRevisionId: selector.acceptedRevisionId,
            acceptedRecordId: selector.acceptedRecordId,
          }),
          transitionObserver,
          deferRecords,
          durable === undefined ? undefined : () => requireProjectDurable(durable),
        ),
      );
      if (
        !reconciled.ok &&
        !reconciled.priorActiveRetained &&
        priorActive !== undefined &&
        (await adapter.proveRetainedHost(priorActive))
      ) {
        return Object.freeze({ ...reconciled, priorActiveRetained: true });
      }
      if (!reconciled.ok && !reconciled.priorActiveRetained) {
        const current = await store.read();
        if (
          current?.phase.kind === "active" &&
          (await adapter.observe(current.phase.active.manifest)) === "ready"
        ) {
          return Object.freeze({ ...reconciled, priorActiveRetained: true });
        }
      }
      return reconciled;
    } catch (error) {
      const failure = projectLifecycleFailure(
        "profile-evidence-invalid",
        `project publication binding is invalid: ${error instanceof Error ? error.message : String(error)}`,
      );
      try {
        const current = await store.read();
        if (
          current?.phase.kind === "active" &&
          (await adapter.observe(current.phase.active.manifest)) === "ready"
        ) {
          return Object.freeze({ ...failure, priorActiveRetained: true });
        }
      } catch {
        // An unreadable record cannot prove a retained prior host; keep the coded failure.
      }
      return failure;
    } finally {
      adapter.releaseHanded();
    }
  };
  let reconciliationTail = Promise.resolve();
  const serializedReconcile = <T>(operation: () => Promise<T>): Promise<T> => {
    const run = reconciliationTail.then(operation, operation);
    reconciliationTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  let served: ProjectLifecycleActiveV1 | undefined;
  let recovery: Promise<void> = Promise.resolve();
  let unavailable: ProjectLifecycleFailure | undefined;
  let stopped = false;
  let recovering = false;
  let interrupted: string | undefined;
  let hostRecovered:
    | ((active: ProjectLifecycleActiveV1, previous: ProjectLifecycleActiveV1) => void)
    | undefined;
  adapter.onHostLoss((manifest, cause) => {
    if (stopped) return;
    if (recovering) {
      unavailable = projectLifecycleFailure(
        "runtime-unproved",
        `replacement application host lost: ${cause.message}`,
        false,
        "permanent",
      );
      return;
    }
    recovering = true;
    unavailable = undefined;
    interrupted = manifest.acceptedRecordId;
    const previous = served;
    let recovered: ProjectLifecycleActiveV1 | undefined;
    recovery = serializedReconcile(async () => {
      const stoppedResult = await kernel.stop();
      if (!stoppedResult.ok) {
        unavailable = stoppedResult;
        return;
      }
      if (served === undefined) {
        unavailable = projectLifecycleFailure(
          "runtime-unproved",
          cause.message,
          false,
          "permanent",
        );
        return;
      }
      const reopened = await adapter.withHostRecovery(served, () =>
        adapter.withApplicationPortRetry(() => kernel.reconcileAccepted(served!.publication)),
      );
      if (!reopened.ok) {
        unavailable = Object.freeze({ ...reopened, candidateDisposition: "permanent" as const });
        return;
      }
      if (unavailable !== undefined) return;
      adapter.assertActivationCurrent(reopened.active.manifest);
      recovered = reopened.active;
      // The gateway settles the new host binding at its broadcast boundary.
      unavailable = undefined;
    })
      .catch((error: unknown) => {
        unavailable = projectLifecycleFailure(
          "runtime-unproved",
          `browser-served revision is unavailable after host loss: ${error instanceof Error ? error.message : String(error)}`,
          false,
          "permanent",
        );
      })
      .finally(() => {
        recovering = false;
      });
    // A gateway reactivation may inspect the lifecycle; never await it inside recovery.
    void recovery.then(() => {
      if (recovered === undefined || previous === undefined || unavailable !== undefined) return;
      try {
        hostRecovered?.(recovered, previous);
      } catch (error) {
        unavailable = projectLifecycleFailure(
          "runtime-unproved",
          `recovered host binding was not delivered: ${error instanceof Error ? error.message : String(error)}`,
          false,
          "permanent",
        );
      }
    });
  });
  const finishReconcile = async (
    result: ProjectLifecycleReconcileResult,
  ): Promise<ProjectLifecycleReconcileResult> => {
    await recovery;
    if (result.ok) {
      if (result.kind === "active") {
        try {
          adapter.assertActivationCurrent(result.active.manifest);
        } catch (error) {
          return projectLifecycleFailure(
            "runtime-unproved",
            error instanceof Error ? error.message : String(error),
            served !== undefined && unavailable === undefined,
            "permanent",
          );
        }
      }
      unavailable = undefined;
      return result;
    }
    if (interrupted !== undefined)
      result = Object.freeze({ ...result, candidateDisposition: "permanent" as const });
    if (served !== undefined && unavailable === undefined)
      return Object.freeze({ ...result, priorActiveRetained: true });
    return result;
  };
  return Object.freeze({
    deliveryKey: store.serializationKey,
    assertActivationCurrent: (manifest: ProjectRuntimeManifestV1) =>
      adapter.assertActivationCurrent(manifest),
    settleBroadcast: (
      active: ProjectLifecycleActiveV1,
      outcome: { readonly broadcast: boolean },
    ) => {
      adapter.settleBroadcast(active.manifest, outcome.broadcast);
      if (outcome.broadcast) served = active;
    },
    reportHostLoss: (manifest: ProjectRuntimeManifestV1, cause: unknown) =>
      adapter.reportHostLoss(manifest, cause),
    recoverHostLoss: () => recovery,
    onHostRecovered: (
      listener: (active: ProjectLifecycleActiveV1, previous: ProjectLifecycleActiveV1) => void,
    ) => {
      hostRecovered = listener;
    },
    inspect: async () => {
      await recovery;
      return unavailable ?? kernel.inspect();
    },
    inspectSnapshot: async () => unavailable ?? kernel.inspectSnapshot(),
    readActiveRecord: () => kernel.readActiveRecord(),
    observeActive: (active: ProjectLifecycleActiveV1) => kernel.observeActive(active),
    // A host borrows the worker its manifest names, or one it attached.
    borrowsPglite: (active: ProjectLifecycleActiveV1) =>
      ownManifest(active.manifest).resources.database.kind === "borrowed-pglite" ||
      adapter.hostAttachedPglite(active.manifest),
    reconcileAccepted: (
      value: BoundProjectPublication,
      expected: ProjectPublicationActivationSelector,
      transitionObserver?: ProjectLifecycleTransitionObserver,
      deferRecords = false,
      whileActivating?: () => void,
      durable?: ProjectDurableGateV1,
    ) =>
      serializedReconcile(() => {
        stopped = false;
        interrupted = undefined;
        return reconcile(
          value,
          expected,
          transitionObserver,
          deferRecords,
          whileActivating,
          durable,
        );
      }).then(finishReconcile),
    reconcileHistorical: (
      value: BoundProjectPublication,
      expected: ProjectPublicationActivationSelector,
      transitionObserver?: ProjectLifecycleTransitionObserver,
      deferRecords = false,
    ) =>
      serializedReconcile(() => {
        stopped = false;
        interrupted = undefined;
        return adapter.withHistoricalSelector(expected, () =>
          reconcile(value, expected, transitionObserver, deferRecords),
        );
      }).then(finishReconcile),
    stop: async (stopOptions: { readonly deliveryAlreadyOrdered?: boolean } = {}) => {
      stopped = true;
      if (!stopOptions.deliveryAlreadyOrdered) await awaitProjectDelivery(store.serializationKey);
      await recovery;
      return kernel.stop();
    },
    withDatabaseCleanup: <T>(
      operation: (evidence: ProjectDatabaseCleanupLifecycleEvidenceV1) => Promise<T>,
    ) => kernel.withDatabaseCleanup(operation),
    acknowledgedShapeActivation: () => adapter.acknowledgedShapeActivation(),
    shapeStorageRead: () => adapter.shapeStorageRead(),
    committedActivation: () => adapter.committedActivation(),
    prepareEarlyCandidate: (publication: BoundProjectPublication) =>
      adapter.prepareEarlyCandidate(publication),
    discardEarlyCandidate: (publicationRef: ProjectPublicationRef) =>
      adapter.discardEarlyCandidate(publicationRef),
    applyPreview: (
      publication: BoundProjectPublication,
      binding: ProjectServiceHostChildPreviewBinding,
      shape?: ProjectServiceHostChildPreviewShape,
    ) => adapter.applyPreview(publication, binding, shape),
    previewBasis: (saved: BoundProjectPublication) => adapter.previewBasis(saved),
    abortPreview: (epoch: string) => adapter.abortPreview(epoch),
    onPreviewEnded: (
      listener: (epoch: string, reason: ProjectLocalProcessPreviewEndReasonV1) => void,
    ) => adapter.onPreviewEnded(listener),
    // On the reconcile order: a reconcile or a host recovery relaunch reads the file wholly before
    // or wholly after this apply, and the apply diffs against what that launch read.
    applyEnvironment: (
      projectEnvironment: Readonly<Record<string, string>>,
      serving?: ProjectRuntimeManifestV1,
    ) => serializedReconcile(() => adapter.applyEnvironment(projectEnvironment, serving)),
  });
}

export {
  bindProductionHostActivationInput,
  canonicalShapesForPublishedProject,
  createProductionHostActivationPublisher,
  openProductionHostActivationPublisher,
  PRODUCTION_HOST_PROCESS_TENANT_ID,
  productionHostActivationFault,
  publishedEntitiesFromPublication,
  type ProductionHostActivationInput,
} from "./production-host-activation.js";

/** Test/helper allocation only; production supplies its owned endpoint plan. */
export async function reserveLoopbackPort(): Promise<number> {
  const serving = await nodeHttpEndpoints.serve(
    { host: "127.0.0.1", port: 0 },
    async () => Response.error(),
    { keepsProcessAlive: false },
  );
  await serving.close();
  return serving.port;
}
