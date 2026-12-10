import type { EntityStatement } from "@karst/nf-core";
import { awaitProjectDelivery } from "./project-delivery-order.js";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, readFile, rm, writeFile } from "node:fs/promises";
import { endianness } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { nodeOwnedDirectory, nodeRuntimePaths } from "@karst/os/node";

import {
  parseProjectInstanceId,
  type ProjectDatabaseCleanupLifecycleEvidenceV1,
  type ProjectInstanceId,
  type ProjectDurableGateV1,
  type ProjectLifecycleFailure,
  type ProjectLifecycleInspectResult,
  type ProjectLifecycleReconcileResult,
  type ProjectLifecycleStopResult,
  type ProjectLifecycleTransitionObserver,
  type ProjectLifecycleStore,
} from "./project-lifecycle.js";
import {
  resolveProjectServiceShapeActivationRefs,
  withProjectServiceManagedDatabasePort,
  type DatabasePort,
} from "@karst/app-host/project-database";
import { openOwnedDirectory, writeOwnedImmutableFile } from "@karst/app-host/owned-filesystem";

import {
  canonicalDigest,
  canonicalJson,
  FsAtomicEnvelopeStore,
  type AtomicEnvelopeCodec,
} from "./atomic-store.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import { managedPostgresStatePath } from "./database-retention.js";
import type { ProjectMutationLease, ProjectMutationLeaseDependencies } from "./mutation-lease.js";
import type {
  BoundProjectPublication,
  ProjectPublicationActivationSelector,
} from "./publication-store.js";
import { PRODUCTION_HOST_PROCESS_TENANT_ID } from "./production-host-activation.js";
import {
  assessPublishedProjectShapeMisfits,
  assessPublishedProjectShapeRenames,
  assessPublishedProjectShapeTransition,
  NO_SHAPE_RENAMES,
  type ProjectShapeMisfitDatabaseAssessmentV1,
  type ProjectShapeRenameAssessmentV1,
  type ProjectShapeRenameInputV1,
  type ProjectShapeTransitionReadInputV1,
  type ProjectShapeTransitionDatabaseAssessmentV1,
} from "./project-shape-misfits.js";
import {
  NO_SHAPE_TRANSITION_READ,
  type AssessedShapeMisfit,
  type ShapeRename,
} from "@karst/app-host/shape-activation";
import {
  createProjectLocalProcessLifecycle,
  type AcknowledgedShapeActivationV1,
  type LocalProcessAdapterDependencies,
  type LocalProcessAdapterOptions,
  type ProjectLocalProcessLifecycle,
} from "./local-process-lifecycle.js";

const MANAGED_POSTGRES_ADAPTER = "postgres-managed-v1";
export const MANAGED_POSTGRES_IMAGE =
  "postgres@sha256:57c72fd2a128e416c7fcc499958864df5301e940bca0a56f58fddf30ffc07777";

const MANAGED_LABEL = "dev.karst.managed";
const INSTANCE_LABEL = "dev.karst.project-instance";
const CONFIGURATION_LABEL = "dev.karst.configuration";
const RESOURCE_LABEL = "dev.karst.resource";
const RESOURCE_ID_LABEL = "dev.karst.resource-id";
const PROFILE_LABEL = "dev.karst.profile";
const PROJECT_ROOT_LABEL = "dev.karst.project-root";
const CONTAINER_PASSWORD_PATH = "/run/secrets/karst-postgres-password";
const VOLUME_ANCHOR_PATH = "/var/lib/postgresql/data/.karst-volume-anchor-v1";
const POSTGRES_CONTROL_PATH = "/var/lib/postgresql/data/pgdata/global/pg_control";
const POSTGRES_CONTAINER_ENVIRONMENT = Object.freeze([
  "POSTGRES_USER=karst",
  "POSTGRES_DB=karst",
  `POSTGRES_PASSWORD_FILE=${CONTAINER_PASSWORD_PATH}`,
  "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  "GOSU_VERSION=1.19",
  "LANG=en_US.utf8",
  "PG_MAJOR=16",
  "PG_VERSION=16.14",
  "PG_SHA256=f6d077142737920858ce958ccdb75c6ee137a63b5b0853c70693d401ac7e3471",
  "DOCKER_PG_LLVM_DEPS=llvm21-dev \t\tclang21",
  "PGDATA=/var/lib/postgresql/data/pgdata",
]);
const POSTGRES_CONTAINER_COMMAND = Object.freeze(["postgres"]);
const POSTGRES_CONTAINER_ENTRYPOINT = Object.freeze(["docker-entrypoint.sh"]);
const B3 = /^b3:[0-9a-f]{32}$/u;
const PASSWORD = /^[0-9a-f]{64}$/u;
const VOLUME_ANCHOR_NONCE = /^[0-9a-f]{64}$/u;
const POSTGRES_SYSTEM_IDENTIFIER = /^[1-9][0-9]{10,}$/u;
const execFileAsync = promisify(execFile);

type ManagedPostgresEnvironment = "local" | "production";

export interface ManagedPostgresResourceV1 {
  readonly kind: "container" | "volume";
  readonly resourceId: string;
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
}

export interface ManagedPostgresResourceManifestV1 {
  readonly revision: 1;
  readonly adapter: typeof MANAGED_POSTGRES_ADAPTER;
  readonly projectInstanceId: ProjectInstanceId;
  readonly projectRootDigest: `b3:${string}`;
  readonly configurationDigest: `b3:${string}`;
  readonly environment: ManagedPostgresEnvironment;
  readonly image: typeof MANAGED_POSTGRES_IMAGE;
  readonly endpoint: Readonly<{
    readonly host: "127.0.0.1";
    readonly port: number;
    readonly macAddress: string;
  }>;
  readonly database: "karst";
  readonly user: "karst";
  readonly resources: readonly [ManagedPostgresResourceV1, ManagedPostgresResourceV1];
  readonly credential: Readonly<{
    readonly kind: "owned-secret-file";
    readonly resourceId: string;
    readonly path: string;
    readonly digest: `b3:${string}`;
    readonly mode: "0600";
  }>;
  readonly volumeAnchor: Readonly<{
    readonly path: typeof VOLUME_ANCHOR_PATH;
    readonly digest: `b3:${string}`;
  }>;
  readonly manifestDigest: `b3:${string}`;
}

export interface ManagedPostgresReadinessV1 {
  readonly revision: 1;
  readonly adapter: typeof MANAGED_POSTGRES_ADAPTER;
  readonly projectInstanceId: ProjectInstanceId;
  readonly configurationDigest: `b3:${string}`;
  readonly manifestDigest: `b3:${string}`;
  readonly database: "karst";
  readonly user: "karst";
}

export interface ManagedPostgresConnectionV1 {
  readonly kind: "postgres-managed";
  readonly projectInstanceId: ProjectInstanceId;
  readonly resourceManifestDigest: `b3:${string}`;
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly user: "karst";
  readonly password: string;
  readonly database: "karst";
}

interface ManagedPostgresStateV1 {
  readonly revision: 1;
  readonly phase:
    | "prepared"
    | "credential-owned"
    | "volume-creating"
    | "volume-created"
    | "volume-owned"
    | "cluster-initializing"
    | "cluster-owned";
  readonly pendingPassword?: string;
  readonly pendingVolumeAnchor?: string;
  readonly volumeIdentity?: Readonly<{
    readonly createdAt: string;
    readonly commitment: `b3:${string}`;
  }>;
  readonly clusterIdentity?: Readonly<{
    readonly systemIdentifier: string;
    readonly commitment: `b3:${string}`;
  }>;
  readonly projectRoot: string;
  readonly projectInstanceId: ProjectInstanceId;
  readonly configurationDigest: `b3:${string}`;
  readonly manifest: ManagedPostgresResourceManifestV1;
}

export interface ManagedPostgresObservedResource {
  readonly kind: "container" | "volume";
  readonly dockerId?: string;
  readonly name: string;
  readonly image?: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly driver?: string;
  readonly scope?: string;
  readonly optionsEmpty?: boolean;
  readonly mountpoint?: string;
  readonly createdAt?: string;
  readonly volumeShapeClosed?: boolean;
  readonly mountCount?: number;
  readonly volumeName?: string;
  readonly volumeMountType?: string;
  readonly volumeMountSource?: string;
  readonly volumeMountDriver?: string;
  readonly volumeMountMode?: string;
  readonly volumeMountPropagation?: string;
  readonly volumeDestination?: string;
  readonly volumeReadOnly?: boolean;
  readonly credentialSource?: string;
  readonly credentialMountType?: string;
  readonly credentialMountMode?: string;
  readonly credentialMountPropagation?: string;
  readonly credentialDestination?: string;
  readonly credentialReadOnly?: boolean;
  readonly configuredMounts?: readonly Readonly<Record<string, unknown>>[];
  readonly publishedContainerPorts?: readonly string[];
  readonly publishedBindingCount?: number;
  readonly publishedHost?: string;
  readonly publishedPort?: number;
  readonly environment?: readonly string[];
  readonly command?: readonly string[] | null;
  readonly entrypoint?: readonly string[] | null;
  readonly defaultHostname?: boolean;
  readonly domainName?: string;
  readonly containerUser?: string;
  readonly workingDirectory?: string;
  readonly stopSignal?: string;
  readonly healthcheckAbsent?: boolean;
  readonly attachStdin?: boolean;
  readonly attachStdout?: boolean;
  readonly attachStderr?: boolean;
  readonly tty?: boolean;
  readonly openStdin?: boolean;
  readonly stdinOnce?: boolean;
  readonly exposedPorts?: readonly string[];
  readonly declaredVolumes?: readonly string[];
  readonly networkMode?: string;
  readonly networkAttachments?: readonly string[];
  readonly networkEndpointAuthority?: Readonly<Record<string, unknown>>;
  readonly networkEndpointShapeClosed?: boolean;
  readonly networkEndpointMacAddress?: string;
  readonly containerMacAddress?: string;
  readonly restartPolicy?: string;
  readonly logDriver?: string;
  readonly logOptionsEmpty?: boolean;
  readonly autoRemove?: boolean;
  readonly privileged?: boolean;
  readonly readOnlyRootFilesystem?: boolean;
  readonly hostAuthorityOverridesAbsent?: boolean;
  readonly resourceOverridesAbsent?: boolean;
  readonly running?: boolean;
}

export interface ManagedPostgresDockerPort {
  discover(projectRootDigest: `b3:${string}`): Promise<readonly ManagedPostgresObservedResource[]>;
  observe(
    kind: "container" | "volume",
    name: string,
  ): Promise<ManagedPostgresObservedResource | null>;
  createVolume(resource: ManagedPostgresResourceV1): Promise<void>;
  createContainer(input: {
    readonly resource: ManagedPostgresResourceV1;
    readonly volume: ManagedPostgresResourceV1;
    readonly image: string;
    readonly port: number;
    readonly macAddress: string;
    readonly user: string;
    readonly database: string;
    readonly credentialPath: string;
  }): Promise<void>;
  startContainer(name: string): Promise<void>;
  stopAndRemoveContainer(name: string): Promise<void>;
  readVolumeAnchor(containerName: string): Promise<string | null>;
  writeVolumeAnchor(containerName: string, value: string): Promise<void>;
  readClusterSystemIdentifier(containerName: string): Promise<string | null>;
  probe(
    name: string,
    user: string,
    database: string,
  ): Promise<{
    readonly database: string;
    readonly user: string;
    readonly systemIdentifier: string;
  }>;
}

export interface ManagedPostgresSecretStore {
  readonly path: string;
  read(): Promise<string | null>;
  create(password: string): Promise<void>;
}

export interface ManagedPostgresStateStore {
  readonly serializationKey: string;
  read(): Promise<ManagedPostgresStateV1 | null>;
  create(state: ManagedPostgresStateV1): Promise<"created" | "exists">;
  replace(state: ManagedPostgresStateV1): Promise<void>;
}

export interface ManagedPostgresOptions {
  readonly project: ValidatedProjectRoot;
  readonly environment: ManagedPostgresEnvironment;
  readonly docker?: ManagedPostgresDockerPort;
  readonly store?: ManagedPostgresStateStore;
  readonly secretStore?: ManagedPostgresSecretStore;
  readonly mintProjectInstanceId?: () => string;
  readonly mintPassword?: () => string;
  readonly mintVolumeAnchorNonce?: () => string;
  readonly now?: () => number;
  readonly wallNow?: () => number;
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly readinessTimeoutMs?: number;
}

export interface ProjectManagedPostgresLifecycle extends Pick<
  ProjectLocalProcessLifecycle,
  | "assertActivationCurrent"
  | "settleBroadcast"
  | "recoverHostLoss"
  | "reportHostLoss"
  | "onHostRecovered"
  | "deliveryKey"
  | "prepareEarlyCandidate"
  | "discardEarlyCandidate"
  | "applyPreview"
  | "previewBasis"
  | "abortPreview"
  | "onPreviewEnded"
  | "applyEnvironment"
  | "committedActivation"
> {
  inspect(): Promise<ProjectLifecycleInspectResult>;
  reconcileAccepted(
    publication: BoundProjectPublication,
    selector: ProjectPublicationActivationSelector,
    observer?: ProjectLifecycleTransitionObserver,
    deferRecords?: boolean,
    whileActivating?: () => void,
    durable?: ProjectDurableGateV1,
  ): Promise<ProjectLifecycleReconcileResult>;
  reconcileHistorical(
    publication: BoundProjectPublication,
    selector: ProjectPublicationActivationSelector,
    observer?: ProjectLifecycleTransitionObserver,
    deferRecords?: boolean,
  ): Promise<ProjectLifecycleReconcileResult>;
  stop(): Promise<ProjectLifecycleStopResult>;
  withDatabaseCleanup<T>(
    operation: (evidence: ProjectDatabaseCleanupLifecycleEvidenceV1) => Promise<T>,
  ): Promise<T | ProjectLifecycleFailure>;
  withDatabasePort<T>(operation: (port: DatabasePort) => Promise<T>): Promise<T>;
  inspectDatabaseState(): Promise<"configured-not-started" | "running" | "stopped">;
  /**
   * The rows that do not fit `target`, read from the project database. A stopped
   * database is started, as reconcile starts it; a database never started has none.
   */
  assessShapeMisfits: ProjectShapeMisfitDatabaseAssessmentV1;
  /** The rename questions of a transition to `target`, read as `assessShapeMisfits` reads. */
  assessShapeRenames: ProjectShapeRenameAssessmentV1;
  /** Both, in one snapshot, read as `assessShapeMisfits` reads. */
  assessShapeTransition: ProjectShapeTransitionDatabaseAssessmentV1;
  /** See {@link ProjectLocalProcessLifecycle.acknowledgedShapeActivation}. */
  acknowledgedShapeActivation?(): Promise<AcknowledgedShapeActivationV1 | undefined>;
}

export interface ProjectManagedPostgresLifecycleOptions extends ManagedPostgresOptions {
  readonly verifyServing?: boolean;
  readonly installationEpochIdentity?: string | (() => string);
  readonly lease: ProjectMutationLease;
  readonly publicationAt: LocalProcessAdapterOptions["publicationAt"];
  readonly portForGeneration: (generation: number) => number;
  /** See `LocalProcessAdapterOptions.environmentPath`. */
  readonly environmentPath?: string;
  /** See `LocalProcessAdapterOptions.userAssertion`. */
  readonly userAssertion?: LocalProcessAdapterOptions["userAssertion"];
  /** See `LocalProcessAdapterOptions.runtimeOnlyPackages`. */
  readonly runtimeOnlyPackages?: () => Promise<readonly string[]>;
  readonly processTenantId?: string;
  readonly serverHostChildEntryPath?: string;
  /** See `LocalProcessAdapterOptions.onHandlerFailure`. */
  readonly onHandlerFailure?: LocalProcessAdapterOptions["onHandlerFailure"];
  /** See `LocalProcessAdapterOptions.acceptedRowRules`. */
  readonly acceptedRowRules?: LocalProcessAdapterOptions["acceptedRowRules"];
  /** See `LocalProcessAdapterOptions.acceptedRenames`. */
  readonly acceptedRenames?: LocalProcessAdapterOptions["acceptedRenames"];
  readonly processDependencies?: Partial<LocalProcessAdapterDependencies>;
  readonly lifecycleStore?: ProjectLifecycleStore;
  readonly mutationLeaseDependencies?: ProjectMutationLeaseDependencies;
  readonly infrastructure?: ManagedPostgresInfrastructure;
  readonly processLifecycle?: ProjectLocalProcessLifecycle;
}

function exactRecord(value: unknown, keys: readonly string[], at: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  const row = value as Record<string, unknown>;
  const actual = Object.keys(row).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new TypeError(`${at} keys are invalid`);
  }
  return row;
}

function exactRecordWithOptional(
  value: unknown,
  keys: readonly string[],
  optional: readonly string[],
  at: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  const row = value as Record<string, unknown>;
  const allowed = new Set([...keys, ...optional]);
  if (
    keys.some((key) => !Object.hasOwn(row, key)) ||
    Object.keys(row).some((key) => !allowed.has(key))
  ) {
    throw new TypeError(`${at} keys are invalid`);
  }
  return row;
}

function ownString(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0) throw new TypeError(`${at} is invalid`);
  return value;
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

function ownLabels(value: unknown, at: string): Readonly<Record<string, string>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} is invalid`);
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (
    entries.some(
      ([key, entry]) => key.length === 0 || typeof entry !== "string" || entry.length === 0,
    )
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  return Object.freeze(
    Object.fromEntries(entries.sort(([left], [right]) => left.localeCompare(right))) as Record<
      string,
      string
    >,
  );
}

function ownResource(value: unknown, at: string): ManagedPostgresResourceV1 {
  const row = exactRecord(value, ["kind", "resourceId", "name", "labels"], at);
  if (row.kind !== "container" && row.kind !== "volume")
    throw new TypeError(`${at}.kind is invalid`);
  return Object.freeze({
    kind: row.kind,
    resourceId: ownString(row.resourceId, `${at}.resourceId`),
    name: ownString(row.name, `${at}.name`),
    labels: ownLabels(row.labels, `${at}.labels`),
  });
}

function manifestProjection(
  value: Omit<ManagedPostgresResourceManifestV1, "manifestDigest">,
): unknown {
  return value;
}

function volumeAnchorValue(
  projectInstanceId: ProjectInstanceId,
  configurationDigest: `b3:${string}`,
  nonce: string,
): string {
  if (!VOLUME_ANCHOR_NONCE.test(nonce))
    throw new TypeError("managed Postgres volume anchor nonce is invalid");
  return `${canonicalJson(
    Object.freeze({
      revision: 1,
      adapter: MANAGED_POSTGRES_ADAPTER,
      projectInstanceId,
      configurationDigest,
      resourceId: `postgres-managed:${projectInstanceId}:${configurationDigest}:volume`,
      nonce,
    }),
  )}\n`;
}

function volumeAnchorDigest(value: string): `b3:${string}` {
  return canonicalDigest({ kind: "managed-postgres-volume-anchor", value });
}

function assertVolumeAnchorValue(value: string, manifest: ManagedPostgresResourceManifestV1): void {
  if (volumeAnchorDigest(value) !== manifest.volumeAnchor.digest) {
    throw new TypeError(
      "managed Postgres volume identity anchor differs from its durable commitment",
    );
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(value);
  } catch {
    throw new TypeError("managed Postgres volume identity anchor is invalid");
  }
  const row = exactRecord(
    decoded,
    ["revision", "adapter", "projectInstanceId", "configurationDigest", "resourceId", "nonce"],
    "managed Postgres volume identity anchor",
  );
  if (
    row.revision !== 1 ||
    row.adapter !== MANAGED_POSTGRES_ADAPTER ||
    row.projectInstanceId !== manifest.projectInstanceId ||
    row.configurationDigest !== manifest.configurationDigest ||
    row.resourceId !== manifest.resources[1].resourceId ||
    typeof row.nonce !== "string" ||
    !VOLUME_ANCHOR_NONCE.test(row.nonce)
  ) {
    throw new TypeError("managed Postgres volume identity anchor binding is invalid");
  }
}

function volumeCreationIdentity(
  manifest: ManagedPostgresResourceManifestV1,
  observed: ManagedPostgresObservedResource,
): NonNullable<ManagedPostgresStateV1["volumeIdentity"]> {
  if (typeof observed.createdAt !== "string" || !Number.isFinite(Date.parse(observed.createdAt))) {
    throw new TypeError("managed Postgres volume creation identity is unavailable");
  }
  const projection = Object.freeze({
    kind: "managed-postgres-volume-creation-identity",
    manifestDigest: manifest.manifestDigest,
    resourceId: manifest.resources[1].resourceId,
    createdAt: observed.createdAt,
    driver: "local",
    scope: "local",
    options: Object.freeze({}),
  });
  return Object.freeze({
    createdAt: observed.createdAt,
    commitment: canonicalDigest(projection),
  });
}

function clusterIdentity(
  manifest: ManagedPostgresResourceManifestV1,
  volumeIdentity: NonNullable<ManagedPostgresStateV1["volumeIdentity"]>,
  systemIdentifier: string,
): NonNullable<ManagedPostgresStateV1["clusterIdentity"]> {
  if (!POSTGRES_SYSTEM_IDENTIFIER.test(systemIdentifier)) {
    throw new TypeError("managed Postgres cluster system identifier is invalid");
  }
  return Object.freeze({
    systemIdentifier,
    commitment: canonicalDigest({
      kind: "managed-postgres-cluster-identity",
      manifestDigest: manifest.manifestDigest,
      volumeCommitment: volumeIdentity.commitment,
      systemIdentifier,
    }),
  });
}

function ownManagedPostgresManifest(value: unknown): ManagedPostgresResourceManifestV1 {
  const row = exactRecord(
    value,
    [
      "revision",
      "adapter",
      "projectInstanceId",
      "projectRootDigest",
      "configurationDigest",
      "environment",
      "image",
      "endpoint",
      "database",
      "user",
      "resources",
      "credential",
      "volumeAnchor",
      "manifestDigest",
    ],
    "managed Postgres manifest",
  );
  const parsed = parseProjectInstanceId(row.projectInstanceId);
  if (
    !parsed.ok ||
    row.revision !== 1 ||
    row.adapter !== MANAGED_POSTGRES_ADAPTER ||
    typeof row.projectRootDigest !== "string" ||
    !B3.test(row.projectRootDigest) ||
    typeof row.configurationDigest !== "string" ||
    !B3.test(row.configurationDigest) ||
    (row.environment !== "local" && row.environment !== "production") ||
    row.image !== MANAGED_POSTGRES_IMAGE ||
    row.database !== "karst" ||
    row.user !== "karst" ||
    typeof row.manifestDigest !== "string" ||
    !B3.test(row.manifestDigest) ||
    !Array.isArray(row.resources) ||
    row.resources.length !== 2
  ) {
    throw new TypeError("managed Postgres manifest identity is invalid");
  }
  const endpoint = exactRecord(
    row.endpoint,
    ["host", "port", "macAddress"],
    "managed Postgres endpoint",
  );
  if (
    endpoint.host !== "127.0.0.1" ||
    !Number.isInteger(endpoint.port) ||
    (endpoint.port as number) < 1024 ||
    (endpoint.port as number) > 65_535 ||
    typeof endpoint.macAddress !== "string" ||
    !/^02(?::[0-9a-f]{2}){5}$/u.test(endpoint.macAddress)
  ) {
    throw new TypeError("managed Postgres endpoint is invalid");
  }
  const resources = (row.resources as unknown[]).map((resource, index) =>
    ownResource(resource, `managed Postgres resources[${String(index)}]`),
  );
  if (resources[0]?.kind !== "container" || resources[1]?.kind !== "volume") {
    throw new TypeError("managed Postgres resource roster is not canonical");
  }
  const credential = exactRecord(
    row.credential,
    ["kind", "resourceId", "path", "digest", "mode"],
    "managed Postgres credential",
  );
  if (
    credential.kind !== "owned-secret-file" ||
    credential.mode !== "0600" ||
    typeof credential.digest !== "string" ||
    !B3.test(credential.digest)
  ) {
    throw new TypeError("managed Postgres credential identity is invalid");
  }
  const credentialPath = ownString(credential.path, "managed Postgres credential.path");
  const volumeAnchor = exactRecord(
    row.volumeAnchor,
    ["path", "digest"],
    "managed Postgres volume identity anchor commitment",
  );
  if (
    volumeAnchor.path !== VOLUME_ANCHOR_PATH ||
    typeof volumeAnchor.digest !== "string" ||
    !B3.test(volumeAnchor.digest)
  ) {
    throw new TypeError("managed Postgres volume identity anchor commitment is invalid");
  }
  const result = Object.freeze({
    revision: 1 as const,
    adapter: MANAGED_POSTGRES_ADAPTER,
    projectInstanceId: parsed.value,
    projectRootDigest: row.projectRootDigest as `b3:${string}`,
    configurationDigest: row.configurationDigest as `b3:${string}`,
    environment: row.environment,
    image: MANAGED_POSTGRES_IMAGE,
    endpoint: Object.freeze({
      host: "127.0.0.1" as const,
      port: endpoint.port as number,
      macAddress: endpoint.macAddress,
    }),
    database: "karst" as const,
    user: "karst" as const,
    resources: Object.freeze([
      resources[0],
      resources[1],
    ]) as ManagedPostgresResourceManifestV1["resources"],
    credential: Object.freeze({
      kind: "owned-secret-file" as const,
      resourceId: ownString(credential.resourceId, "managed Postgres credential.resourceId"),
      path: credentialPath,
      digest: credential.digest as `b3:${string}`,
      mode: "0600" as const,
    }),
    volumeAnchor: Object.freeze({
      path: VOLUME_ANCHOR_PATH,
      digest: volumeAnchor.digest as `b3:${string}`,
    }),
    manifestDigest: row.manifestDigest as `b3:${string}`,
  }) satisfies ManagedPostgresResourceManifestV1;
  const { manifestDigest, ...projection } = result;
  if (canonicalDigest(manifestProjection(projection)) !== manifestDigest) {
    throw new TypeError("managed Postgres manifest digest does not re-derive");
  }
  const expectedLabels = labelsFor(
    result.projectInstanceId,
    result.projectRootDigest,
    result.configurationDigest,
  );
  const suffix = identitySuffix(result.projectInstanceId, result.configurationDigest);
  const expected = [
    Object.freeze({
      kind: "container" as const,
      resourceId: `postgres-managed:${result.projectInstanceId}:${result.configurationDigest}:container`,
      name: `karst-pg-${suffix}`,
      labels: Object.freeze({
        ...expectedLabels,
        [RESOURCE_LABEL]: "container",
        [RESOURCE_ID_LABEL]: `postgres-managed:${result.projectInstanceId}:${result.configurationDigest}:container`,
      }),
    }),
    Object.freeze({
      kind: "volume" as const,
      resourceId: `postgres-managed:${result.projectInstanceId}:${result.configurationDigest}:volume`,
      name: `karst-pgdata-${suffix}`,
      labels: Object.freeze({
        ...expectedLabels,
        [RESOURCE_LABEL]: "volume",
        [RESOURCE_ID_LABEL]: `postgres-managed:${result.projectInstanceId}:${result.configurationDigest}:volume`,
      }),
    }),
  ] as const;
  if (
    canonicalJson(result.resources) !== canonicalJson(expected) ||
    result.endpoint.port !== portFor(result.projectInstanceId, result.configurationDigest) ||
    result.endpoint.macAddress !==
      macAddressFor(result.projectInstanceId, result.configurationDigest) ||
    result.credential.resourceId !==
      `postgres-managed:${result.projectInstanceId}:${result.configurationDigest}:credential`
  ) {
    throw new TypeError("managed Postgres resource identities do not re-derive");
  }
  return result;
}

function ownState(value: unknown): ManagedPostgresStateV1 {
  const row = exactRecordWithOptional(
    value,
    ["revision", "phase", "projectRoot", "projectInstanceId", "configurationDigest", "manifest"],
    ["pendingPassword", "pendingVolumeAnchor", "volumeIdentity", "clusterIdentity"],
    "managed Postgres state",
  );
  const manifest = ownManagedPostgresManifest(row.manifest);
  const parsed = parseProjectInstanceId(row.projectInstanceId);
  if (
    row.revision !== 1 ||
    (row.phase !== "prepared" &&
      row.phase !== "credential-owned" &&
      row.phase !== "volume-creating" &&
      row.phase !== "volume-created" &&
      row.phase !== "volume-owned" &&
      row.phase !== "cluster-initializing" &&
      row.phase !== "cluster-owned") ||
    !parsed.ok ||
    typeof row.configurationDigest !== "string" ||
    !B3.test(row.configurationDigest) ||
    parsed.value !== manifest.projectInstanceId ||
    row.configurationDigest !== manifest.configurationDigest
  ) {
    throw new TypeError("managed Postgres state identity is invalid");
  }
  const pendingPassword = row.pendingPassword;
  if (
    (row.phase === "prepared") !==
    (typeof pendingPassword === "string" && PASSWORD.test(pendingPassword))
  ) {
    throw new TypeError("managed Postgres pending credential phase is invalid");
  }
  const pendingVolumeAnchor = row.pendingVolumeAnchor;
  const requiresPendingAnchor =
    row.phase === "prepared" ||
    row.phase === "credential-owned" ||
    row.phase === "volume-creating" ||
    row.phase === "volume-created";
  if (
    requiresPendingAnchor !== (typeof pendingVolumeAnchor === "string") ||
    (typeof pendingVolumeAnchor === "string" &&
      (row.phase === "volume-owned" ||
        row.phase === "cluster-initializing" ||
        row.phase === "cluster-owned"))
  ) {
    throw new TypeError("managed Postgres pending volume identity anchor phase is invalid");
  }
  if (typeof pendingVolumeAnchor === "string")
    assertVolumeAnchorValue(pendingVolumeAnchor, manifest);
  let volumeIdentity: ManagedPostgresStateV1["volumeIdentity"];
  const requiresVolumeIdentity =
    row.phase === "volume-created" ||
    row.phase === "volume-owned" ||
    row.phase === "cluster-initializing" ||
    row.phase === "cluster-owned";
  if (row.volumeIdentity !== undefined) {
    const volumeRow = exactRecord(
      row.volumeIdentity,
      ["createdAt", "commitment"],
      "managed Postgres volume creation identity",
    );
    const parsedVolume = volumeCreationIdentity(manifest, {
      kind: "volume",
      name: manifest.resources[1].name,
      labels: manifest.resources[1].labels,
      createdAt: ownString(volumeRow.createdAt, "managed Postgres volume creation time"),
    });
    if (volumeRow.commitment !== parsedVolume.commitment) {
      throw new TypeError("managed Postgres volume creation identity commitment is invalid");
    }
    volumeIdentity = parsedVolume;
  }
  if (
    (requiresVolumeIdentity && volumeIdentity === undefined) ||
    (!requiresVolumeIdentity && volumeIdentity !== undefined)
  ) {
    throw new TypeError("managed Postgres volume creation identity phase is invalid");
  }
  let clusterIdentityValue: ManagedPostgresStateV1["clusterIdentity"];
  if (row.clusterIdentity !== undefined) {
    if (volumeIdentity === undefined)
      throw new TypeError("managed Postgres cluster identity has no volume identity");
    const clusterRow = exactRecord(
      row.clusterIdentity,
      ["systemIdentifier", "commitment"],
      "managed Postgres cluster identity",
    );
    const parsedCluster = clusterIdentity(
      manifest,
      volumeIdentity,
      ownString(clusterRow.systemIdentifier, "managed Postgres cluster system identifier"),
    );
    if (clusterRow.commitment !== parsedCluster.commitment) {
      throw new TypeError("managed Postgres cluster identity commitment is invalid");
    }
    clusterIdentityValue = parsedCluster;
  }
  if (
    (row.phase === "cluster-owned" && clusterIdentityValue === undefined) ||
    (row.phase !== "cluster-owned" && clusterIdentityValue !== undefined)
  ) {
    throw new TypeError("managed Postgres cluster identity phase is invalid");
  }
  return Object.freeze({
    revision: 1 as const,
    phase: row.phase,
    projectRoot: ownString(row.projectRoot, "managed Postgres projectRoot"),
    projectInstanceId: parsed.value,
    configurationDigest: row.configurationDigest as `b3:${string}`,
    manifest,
    ...(typeof pendingPassword === "string" ? { pendingPassword } : {}),
    ...(typeof pendingVolumeAnchor === "string" ? { pendingVolumeAnchor } : {}),
    ...(volumeIdentity === undefined ? {} : { volumeIdentity }),
    ...(clusterIdentityValue === undefined ? {} : { clusterIdentity: clusterIdentityValue }),
  });
}

const STATE_CODEC: AtomicEnvelopeCodec<ManagedPostgresStateV1> = Object.freeze({
  format: 1,
  kind: "project-managed-postgres",
  maxBytes: 64 * 1024,
  own: ownState,
});

export class FsManagedPostgresStateStore implements ManagedPostgresStateStore {
  readonly #store: FsAtomicEnvelopeStore<ManagedPostgresStateV1>;
  readonly serializationKey: string;

  constructor(readonly path: string) {
    this.serializationKey = `fs:${resolve(path)}`;
    this.#store = new FsAtomicEnvelopeStore(path, STATE_CODEC);
  }

  read(): Promise<ManagedPostgresStateV1 | null> {
    return this.#store.read();
  }

  async create(state: ManagedPostgresStateV1): Promise<"created" | "exists"> {
    return (await this.#store.createNew(state)).kind;
  }

  async replace(state: ManagedPostgresStateV1): Promise<void> {
    await this.#store.replace(state);
  }
}

export class MemoryManagedPostgresStateStore implements ManagedPostgresStateStore {
  #state: ManagedPostgresStateV1 | null = null;
  readonly serializationKey = `memory:${globalThis.crypto.randomUUID()}`;

  async read(): Promise<ManagedPostgresStateV1 | null> {
    return this.#state;
  }
  async create(state: ManagedPostgresStateV1): Promise<"created" | "exists"> {
    if (this.#state !== null) return "exists";
    this.#state = ownState(state);
    return "created";
  }
  async replace(state: ManagedPostgresStateV1): Promise<void> {
    if (this.#state === null) throw new TypeError("managed Postgres state is absent");
    this.#state = ownState(state);
  }
}

function credentialDigest(password: string): `b3:${string}` {
  return canonicalDigest({ kind: "managed-postgres-password", password });
}

export class FsManagedPostgresSecretStore implements ManagedPostgresSecretStore {
  constructor(readonly path: string) {}

  async read(): Promise<string | null> {
    let directory;
    try {
      directory = await openOwnedDirectory(dirname(this.path));
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    }
    try {
      let file;
      try {
        file = await nodeOwnedDirectory.open(
          directory,
          basename(this.path),
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
      } catch (error) {
        if (errorCode(error) === "ENOENT") return null;
        throw error;
      }
      try {
        const observed = await file.stat();
        const effectiveUser = process.geteuid?.();
        if (
          !observed.isFile() ||
          observed.nlink !== 1 ||
          (observed.mode & 0o777) !== 0o600 ||
          (effectiveUser !== undefined && observed.uid !== effectiveUser)
        ) {
          throw new TypeError("managed Postgres credential is not an owned mode-0600 regular file");
        }
        const bytes = await file.readFile();
        const encoded = bytes.toString("utf8");
        if (!/^[0-9a-f]{64}\n$/u.test(encoded)) {
          throw new TypeError("managed Postgres credential bytes are invalid");
        }
        return encoded.slice(0, -1);
      } finally {
        await file.close();
      }
    } finally {
      await directory.close();
    }
  }

  async create(password: string): Promise<void> {
    if (!PASSWORD.test(password)) throw new TypeError("managed Postgres credential is invalid");
    const directory = await openOwnedDirectory(dirname(this.path), true);
    try {
      await writeOwnedImmutableFile(directory, basename(this.path), `${password}\n`);
    } finally {
      await directory.close();
    }
    if ((await this.read()) !== password)
      throw new TypeError("managed Postgres credential creation is unproved");
  }
}

export class MemoryManagedPostgresSecretStore implements ManagedPostgresSecretStore {
  #password: string | null = null;

  constructor(
    readonly path = `/memory/managed-postgres-${globalThis.crypto.randomUUID()}.password`,
  ) {}

  async read(): Promise<string | null> {
    return this.#password;
  }
  async create(password: string): Promise<void> {
    if (!PASSWORD.test(password)) throw new TypeError("managed Postgres credential is invalid");
    if (this.#password !== null && this.#password !== password) {
      throw new TypeError("managed Postgres credential already differs");
    }
    this.#password = password;
  }
}

function labelsFor(
  projectInstanceId: ProjectInstanceId,
  projectRootDigest: `b3:${string}`,
  configurationDigest: string,
): Readonly<Record<string, string>> {
  return Object.freeze({
    [MANAGED_LABEL]: "true",
    [PROFILE_LABEL]: "postgres-managed",
    [INSTANCE_LABEL]: projectInstanceId,
    [PROJECT_ROOT_LABEL]: projectRootDigest,
    [CONFIGURATION_LABEL]: configurationDigest,
  });
}

function identitySuffix(projectInstanceId: ProjectInstanceId, configurationDigest: string): string {
  return canonicalDigest({ projectInstanceId, configurationDigest }).slice(
    "b3:".length,
    "b3:".length + 20,
  );
}

function portFor(projectInstanceId: ProjectInstanceId, configurationDigest: string): number {
  const prefix = canonicalDigest({
    projectInstanceId,
    configurationDigest,
    endpoint: "postgres",
  }).slice("b3:".length, "b3:".length + 8);
  return 20_000 + (Number.parseInt(prefix, 16) % 20_000);
}

function macAddressFor(projectInstanceId: ProjectInstanceId, configurationDigest: string): string {
  const suffix = canonicalDigest({
    projectInstanceId,
    configurationDigest,
    endpoint: "postgres-mac",
  }).slice("b3:".length, "b3:".length + 10);
  return `02:${suffix.match(/.{2}/gu)!.join(":")}`;
}

function deriveManifest(
  projectRoot: string,
  projectInstanceId: ProjectInstanceId,
  configurationDigest: `b3:${string}`,
  environment: ManagedPostgresEnvironment,
  credentialPath: string,
  credentialDigest: `b3:${string}`,
  anchorDigest: `b3:${string}`,
): ManagedPostgresResourceManifestV1 {
  const projectRootDigest = canonicalDigest({
    kind: "project-root",
    projectRoot: resolve(projectRoot),
  });
  const labels = labelsFor(projectInstanceId, projectRootDigest, configurationDigest);
  const suffix = identitySuffix(projectInstanceId, configurationDigest);
  const projection = Object.freeze({
    revision: 1 as const,
    adapter: MANAGED_POSTGRES_ADAPTER,
    projectInstanceId,
    projectRootDigest,
    configurationDigest,
    environment,
    image: MANAGED_POSTGRES_IMAGE,
    endpoint: Object.freeze({
      host: "127.0.0.1" as const,
      port: portFor(projectInstanceId, configurationDigest),
      macAddress: macAddressFor(projectInstanceId, configurationDigest),
    }),
    database: "karst" as const,
    user: "karst" as const,
    resources: Object.freeze([
      Object.freeze({
        kind: "container" as const,
        resourceId: `postgres-managed:${projectInstanceId}:${configurationDigest}:container`,
        name: `karst-pg-${suffix}`,
        labels: Object.freeze({
          ...labels,
          [RESOURCE_LABEL]: "container",
          [RESOURCE_ID_LABEL]: `postgres-managed:${projectInstanceId}:${configurationDigest}:container`,
        }),
      }),
      Object.freeze({
        kind: "volume" as const,
        resourceId: `postgres-managed:${projectInstanceId}:${configurationDigest}:volume`,
        name: `karst-pgdata-${suffix}`,
        labels: Object.freeze({
          ...labels,
          [RESOURCE_LABEL]: "volume",
          [RESOURCE_ID_LABEL]: `postgres-managed:${projectInstanceId}:${configurationDigest}:volume`,
        }),
      }),
    ] as const),
    credential: Object.freeze({
      kind: "owned-secret-file" as const,
      resourceId: `postgres-managed:${projectInstanceId}:${configurationDigest}:credential`,
      path: relative(projectRoot, credentialPath),
      digest: credentialDigest,
      mode: "0600" as const,
    }),
    volumeAnchor: Object.freeze({
      path: VOLUME_ANCHOR_PATH,
      digest: anchorDigest,
    }),
  });
  return ownManagedPostgresManifest(
    Object.freeze({
      ...projection,
      manifestDigest: canonicalDigest(manifestProjection(projection)),
    }),
  );
}

function labelArguments(labels: Readonly<Record<string, string>>): string[] {
  return Object.entries(labels)
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([key, value]) => ["--label", `${key}=${value}`]);
}

function observedStringArray(value: unknown): readonly string[] | null | undefined {
  if (value === null) return null;
  return Array.isArray(value) && value.every((entry) => typeof entry === "string")
    ? (Object.freeze([...value]) as readonly string[])
    : undefined;
}

function observedRecordArray(
  value: unknown,
): readonly Readonly<Record<string, unknown>>[] | undefined {
  if (
    !Array.isArray(value) ||
    value.some((entry) => entry === null || typeof entry !== "object" || Array.isArray(entry))
  )
    return undefined;
  return Object.freeze(
    value.map((entry) => Object.freeze({ ...(entry as Record<string, unknown>) })),
  );
}

function emptyArray(value: unknown): boolean {
  return Array.isArray(value) && value.length === 0;
}

function emptyObject(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  );
}

const NETWORK_ENDPOINT_KEYS = Object.freeze([
  "IPAMConfig",
  "Links",
  "Aliases",
  "DriverOpts",
  "GwPriority",
  "NetworkID",
  "EndpointID",
  "Gateway",
  "IPAddress",
  "MacAddress",
  "IPPrefixLen",
  "IPv6Gateway",
  "GlobalIPv6Address",
  "GlobalIPv6PrefixLen",
  "DNSNames",
]);

function observeNetworkEndpoint(networks: unknown): Readonly<{
  attachments?: readonly string[];
  authority?: Readonly<Record<string, unknown>>;
  shapeClosed: boolean;
}> {
  if (networks === null || typeof networks !== "object" || Array.isArray(networks)) {
    return Object.freeze({ shapeClosed: false });
  }
  const roster = Object.keys(networks as Record<string, unknown>).sort();
  if (roster.length !== 1 || roster[0] !== "bridge") {
    return Object.freeze({ attachments: Object.freeze(roster), shapeClosed: false });
  }
  const endpoint = (networks as Record<string, unknown>).bridge;
  if (endpoint === null || typeof endpoint !== "object" || Array.isArray(endpoint)) {
    return Object.freeze({ attachments: Object.freeze(roster), shapeClosed: false });
  }
  const row = endpoint as Record<string, unknown>;
  const keysClosed =
    canonicalJson(Object.keys(row).sort()) === canonicalJson([...NETWORK_ENDPOINT_KEYS].sort());
  const stringsValid = [
    "NetworkID",
    "EndpointID",
    "Gateway",
    "IPAddress",
    "MacAddress",
    "IPv6Gateway",
    "GlobalIPv6Address",
  ].every((key) => typeof row[key] === "string");
  const integersValid = ["IPPrefixLen", "GlobalIPv6PrefixLen"].every((key) =>
    Number.isInteger(row[key]),
  );
  const dnsValid =
    row.DNSNames === null ||
    (Array.isArray(row.DNSNames) && row.DNSNames.every((entry) => typeof entry === "string"));
  return Object.freeze({
    attachments: Object.freeze(roster),
    authority: Object.freeze({
      IPAMConfig: row.IPAMConfig,
      Links: row.Links,
      Aliases: row.Aliases,
      DriverOpts: row.DriverOpts,
      GwPriority: row.GwPriority,
    }),
    shapeClosed: keysClosed && stringsValid && integersValid && dnsValid,
  });
}

function parseInspect(
  stdout: string,
  kind: "container" | "volume",
): ManagedPostgresObservedResource {
  const decoded = JSON.parse(stdout) as unknown;
  if (!Array.isArray(decoded) || decoded.length !== 1)
    throw new TypeError(`docker ${kind} inspect is invalid`);
  const row = decoded[0] as Record<string, unknown>;
  if (kind === "volume") {
    const labels = ownLabels(row.Labels ?? {}, "docker volume labels");
    const options = row.Options;
    return Object.freeze({
      kind,
      dockerId: ownString(row.Name, "docker volume identity"),
      name: ownString(row.Name, "docker volume name"),
      labels,
      driver: ownString(row.Driver, "docker volume driver"),
      scope: ownString(row.Scope, "docker volume scope"),
      mountpoint: resolve(ownString(row.Mountpoint, "docker volume mountpoint")),
      createdAt: ownString(row.CreatedAt, "docker volume creation time"),
      volumeShapeClosed:
        canonicalJson(Object.keys(row).sort()) ===
        canonicalJson(
          ["CreatedAt", "Driver", "Labels", "Mountpoint", "Name", "Options", "Scope"].sort(),
        ),
      optionsEmpty:
        options === null ||
        (typeof options === "object" &&
          options !== null &&
          !Array.isArray(options) &&
          Object.keys(options).length === 0),
    });
  }
  const config = row.Config as Record<string, unknown>;
  const state = row.State as Record<string, unknown>;
  const hostConfig = row.HostConfig as Record<string, unknown>;
  const containerId = ownString(row.Id, "docker container identity");
  const networkSettings = row.NetworkSettings as Record<string, unknown>;
  const networks = networkSettings.Networks;
  const networkEndpoint = observeNetworkEndpoint(networks);
  const ports = hostConfig.PortBindings as Record<string, unknown>;
  const bindings = ports["5432/tcp"];
  const publishedContainerPorts = Object.keys(ports).sort();
  const publishedBindingCount = Object.values(ports).reduce<number>(
    (count, value) => count + (Array.isArray(value) ? value.length : 0),
    0,
  );
  const mounts = Array.isArray(row.Mounts) ? (row.Mounts as Array<Record<string, unknown>>) : [];
  const dataMounts = mounts.filter((entry) => entry.Destination === "/var/lib/postgresql/data");
  const credentialMounts = mounts.filter((entry) => entry.Destination === CONTAINER_PASSWORD_PATH);
  const dataMount = dataMounts.length === 1 ? dataMounts[0] : undefined;
  const credentialMount = credentialMounts.length === 1 ? credentialMounts[0] : undefined;
  let publishedPort: number | undefined;
  let publishedHost: string | undefined;
  if (Array.isArray(bindings) && bindings.length === 1) {
    const binding = bindings[0] as Record<string, unknown>;
    const parsed = Number(binding.HostPort);
    if (typeof binding.HostIp === "string" && Number.isInteger(parsed)) {
      publishedHost = binding.HostIp;
      publishedPort = parsed;
    }
  }
  const environment =
    Array.isArray(config.Env) && config.Env.every((entry) => typeof entry === "string")
      ? (config.Env as string[])
      : [];
  return Object.freeze({
    kind,
    dockerId: containerId,
    name: ownString(row.Name, "docker container name").replace(/^\//u, ""),
    image: ownString(config.Image, "docker container image"),
    labels: ownLabels(config.Labels ?? {}, "docker container labels"),
    mountCount: mounts.length,
    ...(dataMount === undefined
      ? {}
      : {
          volumeName: ownString(dataMount.Name, "docker volume mount"),
          volumeMountType: ownString(dataMount.Type, "docker volume mount type"),
          volumeMountSource: resolve(ownString(dataMount.Source, "docker volume mount source")),
          volumeMountDriver: ownString(dataMount.Driver, "docker volume mount driver"),
          volumeMountMode: typeof dataMount.Mode === "string" ? dataMount.Mode : undefined,
          volumeMountPropagation:
            typeof dataMount.Propagation === "string" ? dataMount.Propagation : undefined,
          volumeDestination: ownString(dataMount.Destination, "docker volume destination"),
          volumeReadOnly: dataMount.RW === false,
        }),
    ...(credentialMount === undefined
      ? {}
      : {
          credentialSource: resolve(ownString(credentialMount.Source, "docker credential source")),
          credentialMountType: ownString(credentialMount.Type, "docker credential mount type"),
          credentialMountMode:
            typeof credentialMount.Mode === "string" ? credentialMount.Mode : undefined,
          credentialMountPropagation:
            typeof credentialMount.Propagation === "string"
              ? credentialMount.Propagation
              : undefined,
          credentialDestination: ownString(
            credentialMount.Destination,
            "docker credential destination",
          ),
          credentialReadOnly: credentialMount.RW === false,
        }),
    configuredMounts: observedRecordArray(hostConfig.Mounts),
    publishedContainerPorts: Object.freeze(publishedContainerPorts),
    publishedBindingCount,
    ...(publishedPort === undefined ? {} : { publishedHost, publishedPort }),
    environment: Object.freeze([...environment]),
    command: observedStringArray(config.Cmd),
    entrypoint: observedStringArray(config.Entrypoint),
    defaultHostname:
      typeof config.Hostname === "string" &&
      containerId.length >= 12 &&
      config.Hostname === containerId.slice(0, 12),
    domainName: typeof config.Domainname === "string" ? config.Domainname : undefined,
    containerUser: typeof config.User === "string" ? config.User : undefined,
    containerMacAddress: typeof config.MacAddress === "string" ? config.MacAddress : undefined,
    workingDirectory: typeof config.WorkingDir === "string" ? config.WorkingDir : undefined,
    stopSignal: typeof config.StopSignal === "string" ? config.StopSignal : undefined,
    healthcheckAbsent: config.Healthcheck === null || config.Healthcheck === undefined,
    attachStdin: config.AttachStdin === true,
    attachStdout: config.AttachStdout === true,
    attachStderr: config.AttachStderr === true,
    tty: config.Tty === true,
    openStdin: config.OpenStdin === true,
    stdinOnce: config.StdinOnce === true,
    exposedPorts: Object.freeze(Object.keys(config.ExposedPorts as Record<string, unknown>).sort()),
    declaredVolumes: Object.freeze(Object.keys(config.Volumes as Record<string, unknown>).sort()),
    networkMode: typeof hostConfig.NetworkMode === "string" ? hostConfig.NetworkMode : undefined,
    networkAttachments: networkEndpoint.attachments,
    networkEndpointAuthority: networkEndpoint.authority,
    networkEndpointShapeClosed: networkEndpoint.shapeClosed,
    networkEndpointMacAddress:
      typeof (networks as Record<string, unknown> | undefined)?.bridge === "object" &&
      (networks as Record<string, Record<string, unknown>>).bridge !== null &&
      typeof (networks as Record<string, Record<string, unknown>>).bridge.MacAddress === "string"
        ? String((networks as Record<string, Record<string, unknown>>).bridge.MacAddress)
        : undefined,
    restartPolicy:
      typeof (hostConfig.RestartPolicy as Record<string, unknown> | undefined)?.Name === "string"
        ? String((hostConfig.RestartPolicy as Record<string, unknown>).Name)
        : undefined,
    logDriver:
      typeof (hostConfig.LogConfig as Record<string, unknown> | undefined)?.Type === "string"
        ? String((hostConfig.LogConfig as Record<string, unknown>).Type)
        : undefined,
    logOptionsEmpty: emptyObject(
      (hostConfig.LogConfig as Record<string, unknown> | undefined)?.Config,
    ),
    autoRemove: hostConfig.AutoRemove === true,
    privileged: hostConfig.Privileged === true,
    readOnlyRootFilesystem: hostConfig.ReadonlyRootfs === true,
    hostAuthorityOverridesAbsent:
      hostConfig.Binds === null &&
      hostConfig.ContainerIDFile === "" &&
      hostConfig.VolumeDriver === "" &&
      hostConfig.VolumesFrom === null &&
      hostConfig.CapAdd === null &&
      hostConfig.CapDrop === null &&
      hostConfig.CgroupnsMode === "private" &&
      hostConfig.Dns === null &&
      emptyArray(hostConfig.DnsOptions) &&
      emptyArray(hostConfig.DnsSearch) &&
      hostConfig.ExtraHosts === null &&
      hostConfig.GroupAdd === null &&
      hostConfig.IpcMode === "private" &&
      hostConfig.Cgroup === "" &&
      hostConfig.Links === null &&
      hostConfig.PidMode === "" &&
      hostConfig.PublishAllPorts === false &&
      hostConfig.SecurityOpt === null &&
      hostConfig.UTSMode === "" &&
      hostConfig.UsernsMode === "" &&
      emptyArray(hostConfig.Devices) &&
      hostConfig.DeviceCgroupRules === null &&
      hostConfig.DeviceRequests === null &&
      (hostConfig.Ulimits === null || emptyArray(hostConfig.Ulimits)) &&
      (hostConfig.Init === null || hostConfig.Init === undefined) &&
      (hostConfig.Sysctls === null || hostConfig.Sysctls === undefined) &&
      (hostConfig.StorageOpt === null ||
        hostConfig.StorageOpt === undefined ||
        emptyObject(hostConfig.StorageOpt)) &&
      (hostConfig.Tmpfs === null ||
        hostConfig.Tmpfs === undefined ||
        emptyObject(hostConfig.Tmpfs)) &&
      (hostConfig.Annotations === null ||
        hostConfig.Annotations === undefined ||
        emptyObject(hostConfig.Annotations)) &&
      (config.StopTimeout === null || config.StopTimeout === undefined),
    resourceOverridesAbsent:
      hostConfig.OomScoreAdj === 0 &&
      hostConfig.ShmSize === 67_108_864 &&
      hostConfig.Runtime === "runc" &&
      hostConfig.Isolation === "" &&
      hostConfig.CpuShares === 0 &&
      hostConfig.Memory === 0 &&
      hostConfig.NanoCpus === 0 &&
      hostConfig.CgroupParent === "" &&
      hostConfig.BlkioWeight === 0 &&
      emptyArray(hostConfig.BlkioWeightDevice) &&
      emptyArray(hostConfig.BlkioDeviceReadBps) &&
      emptyArray(hostConfig.BlkioDeviceWriteBps) &&
      emptyArray(hostConfig.BlkioDeviceReadIOps) &&
      emptyArray(hostConfig.BlkioDeviceWriteIOps) &&
      hostConfig.CpuPeriod === 0 &&
      hostConfig.CpuQuota === 0 &&
      hostConfig.CpuRealtimePeriod === 0 &&
      hostConfig.CpuRealtimeRuntime === 0 &&
      hostConfig.CpusetCpus === "" &&
      hostConfig.CpusetMems === "" &&
      hostConfig.MemoryReservation === 0 &&
      hostConfig.MemorySwap === 0 &&
      hostConfig.MemorySwappiness === null &&
      hostConfig.OomKillDisable !== true &&
      hostConfig.PidsLimit === null &&
      hostConfig.CpuCount === 0 &&
      hostConfig.CpuPercent === 0 &&
      hostConfig.IOMaximumIOps === 0 &&
      hostConfig.IOMaximumBandwidth === 0,
    running: state.Running === true,
  });
}

async function docker(args: readonly string[]): Promise<string> {
  const result = await execFileAsync("docker", [...args], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    timeout: 30_000,
  });
  return result.stdout;
}

function isMissingVolumeAnchor(error: unknown): boolean {
  if (
    processFailureCode(error) !== 1 ||
    typeof error !== "object" ||
    error === null ||
    !("stderr" in error)
  ) {
    return false;
  }
  const stderr = (error as { readonly stderr?: unknown }).stderr;
  return (
    typeof stderr === "string" &&
    stderr.includes(VOLUME_ANCHOR_PATH) &&
    (stderr.includes("Could not find the file") || stderr.includes("No such file or directory"))
  );
}

async function readDockerVolumeAnchor(containerName: string): Promise<string | null> {
  const directory = nodeRuntimePaths.scratchDirectory("postgres-anchor-read-");
  const destination = join(directory, "anchor");
  try {
    try {
      await docker(["cp", `${containerName}:${VOLUME_ANCHOR_PATH}`, destination]);
    } catch (error) {
      if (isMissingVolumeAnchor(error)) return null;
      throw error;
    }
    const observed = await lstat(destination);
    if (!observed.isFile() || observed.nlink !== 1 || observed.size > 4_096) {
      throw new TypeError("managed Postgres volume identity anchor is not an exact regular file");
    }
    return await readFile(destination, "utf8");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function writeDockerVolumeAnchor(containerName: string, value: string): Promise<void> {
  const directory = nodeRuntimePaths.scratchDirectory("postgres-anchor-write-");
  const source = join(directory, "anchor");
  try {
    await writeFile(source, value, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await docker(["cp", source, `${containerName}:${VOLUME_ANCHOR_PATH}`]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function readDockerClusterSystemIdentifier(containerName: string): Promise<string | null> {
  const directory = nodeRuntimePaths.scratchDirectory("postgres-control-read-");
  const destination = join(directory, "pg_control");
  try {
    try {
      await docker(["cp", `${containerName}:${POSTGRES_CONTROL_PATH}`, destination]);
    } catch (error) {
      if (
        processFailureCode(error) === 1 &&
        typeof error === "object" &&
        error !== null &&
        "stderr" in error &&
        typeof (error as { readonly stderr?: unknown }).stderr === "string" &&
        ((error as { readonly stderr: string }).stderr.includes("Could not find the file") ||
          (error as { readonly stderr: string }).stderr.includes("No such file or directory"))
      )
        return null;
      throw error;
    }
    const observed = await lstat(destination);
    if (!observed.isFile() || observed.nlink !== 1 || observed.size < 8 || observed.size > 16_384) {
      throw new TypeError("managed Postgres control file is not an exact regular file");
    }
    const bytes = await readFile(destination);
    const systemIdentifier = (
      endianness() === "LE" ? bytes.readBigUInt64LE(0) : bytes.readBigUInt64BE(0)
    ).toString();
    if (!POSTGRES_SYSTEM_IDENTIFIER.test(systemIdentifier)) {
      throw new TypeError("managed Postgres control file system identifier is invalid");
    }
    return systemIdentifier;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function processFailureCode(error: unknown): number | undefined {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { readonly code?: unknown }).code === "number"
    ? (error as { readonly code: number }).code
    : undefined;
}

function isMissingDockerResource(
  error: unknown,
  kind: "container" | "volume",
  name: string,
): boolean {
  if (
    processFailureCode(error) !== 1 ||
    typeof error !== "object" ||
    error === null ||
    !("stderr" in error)
  ) {
    return false;
  }
  const stderr = (error as { readonly stderr?: unknown }).stderr;
  if (typeof stderr !== "string") return false;
  const expected =
    kind === "container"
      ? [`Error: No such object: ${name}`, `Error response from daemon: No such container: ${name}`]
      : [
          `Error: No such volume: ${name}`,
          `Error response from daemon: get ${name}: no such volume`,
        ];
  return expected.includes(stderr.trim());
}

async function observeDockerResource(
  kind: "container" | "volume",
  name: string,
): Promise<ManagedPostgresObservedResource | null> {
  try {
    return parseInspect(await docker([kind, "inspect", name]), kind);
  } catch (error) {
    if (isMissingDockerResource(error, kind, name)) return null;
    throw error;
  }
}

export const nodeManagedPostgresDockerPort: ManagedPostgresDockerPort = Object.freeze({
  async discover(projectRootDigest: `b3:${string}`) {
    const filter = ["--filter", `label=${PROJECT_ROOT_LABEL}=${projectRootDigest}`];
    const [containerNames, volumeNames] = await Promise.all([
      docker(["container", "ls", "--all", ...filter, "--format", "{{.Names}}"]),
      docker(["volume", "ls", ...filter, "--format", "{{.Name}}"]),
    ]);
    const resources = await Promise.all([
      ...containerNames
        .split("\n")
        .filter(Boolean)
        .map((name) => observeDockerResource("container", name)),
      ...volumeNames
        .split("\n")
        .filter(Boolean)
        .map((name) => observeDockerResource("volume", name)),
    ]);
    return Object.freeze(
      resources.filter(
        (resource): resource is ManagedPostgresObservedResource => resource !== null,
      ),
    );
  },
  observe: observeDockerResource,
  async createVolume(resource: ManagedPostgresResourceV1) {
    await docker(["volume", "create", ...labelArguments(resource.labels), resource.name]);
  },
  async createContainer(input: Parameters<ManagedPostgresDockerPort["createContainer"]>[0]) {
    await docker([
      "create",
      "--name",
      input.resource.name,
      ...labelArguments(input.resource.labels),
      "--network",
      "bridge",
      "--mac-address",
      input.macAddress,
      "--restart",
      "no",
      "--log-driver",
      "none",
      "--workdir",
      "/",
      "--entrypoint",
      "docker-entrypoint.sh",
      "--publish",
      `127.0.0.1:${String(input.port)}:5432`,
      "--mount",
      `type=volume,source=${input.volume.name},target=/var/lib/postgresql/data`,
      "--mount",
      `type=bind,source=${resolve(input.credentialPath)},target=${CONTAINER_PASSWORD_PATH},readonly`,
      "--env",
      `POSTGRES_USER=${input.user}`,
      "--env",
      `POSTGRES_DB=${input.database}`,
      "--env",
      `POSTGRES_PASSWORD_FILE=${CONTAINER_PASSWORD_PATH}`,
      "--env",
      "PGDATA=/var/lib/postgresql/data/pgdata",
      input.image,
      "postgres",
    ]);
  },
  async startContainer(name: string) {
    await docker(["start", name]);
  },
  async stopAndRemoveContainer(name: string) {
    await docker(["rm", "--force", name]);
  },
  readVolumeAnchor: readDockerVolumeAnchor,
  writeVolumeAnchor: writeDockerVolumeAnchor,
  readClusterSystemIdentifier: readDockerClusterSystemIdentifier,
  async probe(name: string, user: string, database: string) {
    const stdout = await docker([
      "exec",
      name,
      "psql",
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      user,
      "-d",
      database,
      "-At",
      "-F",
      "\t",
      "-c",
      "select current_database(), current_user, " +
        "(select system_identifier from pg_catalog.pg_control_system())",
    ]);
    const fields = stdout.trim().split("\t");
    if (fields.length !== 3 || !POSTGRES_SYSTEM_IDENTIFIER.test(fields[2]!)) {
      throw new TypeError("managed Postgres readiness row is invalid");
    }
    return Object.freeze({
      database: fields[0]!,
      user: fields[1]!,
      systemIdentifier: fields[2]!,
    });
  },
});

function sameLabels(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>,
): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

const MANAGED_POSTGRES_TAILS = new Map<string, Promise<void>>();
const MANAGED_POSTGRES_LIFECYCLE_TAILS = new Map<string, Promise<void>>();

function serialize<T>(
  tails: Map<string, Promise<void>>,
  key: string,
  operation: () => Promise<T>,
): Promise<T> {
  const prior = tails.get(key) ?? Promise.resolve();
  const run = prior.then(operation, operation);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  tails.set(key, tail);
  void tail.finally(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return run;
}

export class ManagedPostgresInfrastructure {
  readonly #docker: ManagedPostgresDockerPort;
  readonly #store: ManagedPostgresStateStore;
  readonly #secretStore: ManagedPostgresSecretStore;
  readonly #projectRootDigest: `b3:${string}`;
  readonly #configurationDigest: `b3:${string}`;
  readonly #mintProjectInstanceId: () => string;
  readonly #mintPassword: () => string;
  readonly #mintVolumeAnchorNonce: () => string;
  readonly #now: () => number;
  readonly #wallNow: () => number;
  readonly #sleep: (milliseconds: number) => Promise<void>;
  readonly #timeoutMs: number;

  constructor(readonly options: ManagedPostgresOptions) {
    if (options.project.configuration.data.database.kind !== "postgres-managed") {
      throw new TypeError("managed Postgres requires exact postgres-managed configuration");
    }
    this.#docker = options.docker ?? nodeManagedPostgresDockerPort;
    this.#store =
      options.store ??
      new FsManagedPostgresStateStore(managedPostgresStatePath(options.project.karstDirectory));
    this.#secretStore =
      options.secretStore ??
      new FsManagedPostgresSecretStore(
        join(options.project.karstDirectory, "state", "lifecycle", "postgres-managed.password"),
      );
    this.#projectRootDigest = canonicalDigest({
      kind: "project-root",
      projectRoot: options.project.root,
    });
    // Only the database kind identifies the managed database; `removedData` and other settings may change.
    this.#configurationDigest = canonicalDigest({
      databaseKind: options.project.configuration.data.database.kind,
    });
    this.#mintProjectInstanceId =
      options.mintProjectInstanceId ??
      (() => `local-app:${globalThis.crypto.randomUUID().replaceAll("-", "")}`);
    this.#mintPassword =
      options.mintPassword ?? (() => globalThis.crypto.randomUUID().replaceAll("-", "").repeat(2));
    this.#mintVolumeAnchorNonce =
      options.mintVolumeAnchorNonce ??
      (() => globalThis.crypto.randomUUID().replaceAll("-", "").repeat(2));
    this.#now = options.now ?? Date.now;
    this.#wallNow = options.wallNow ?? Date.now;
    this.#sleep =
      options.sleep ??
      ((milliseconds) => new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds)));
    this.#timeoutMs = options.readinessTimeoutMs ?? 30_000;
  }

  #serialized<T>(operation: () => Promise<T>): Promise<T> {
    return serialize(MANAGED_POSTGRES_TAILS, this.#store.serializationKey, operation);
  }

  #assertStateOwned(state: ManagedPostgresStateV1): void {
    if (
      state.configurationDigest !== this.#configurationDigest ||
      state.manifest.environment !== this.options.environment
    ) {
      throw new TypeError("managed Postgres state belongs to another configuration");
    }
  }

  async #readStateOrProveFresh(): Promise<ManagedPostgresStateV1 | null> {
    const current = await this.#store.read();
    if (current !== null) {
      this.#assertStateOwned(current);
      await this.#observeInventory(current);
      return current;
    }
    const [credential, discovered] = await Promise.all([
      this.#secretStore.read(),
      this.#docker.discover(this.#projectRootDigest),
    ]);
    if (credential !== null || discovered.length !== 0) {
      throw new TypeError(
        "managed Postgres project identity is missing while owned resources remain",
      );
    }
    return null;
  }

  async #state(): Promise<ManagedPostgresStateV1> {
    const current = await this.#readStateOrProveFresh();
    if (current !== null) return current;
    const parsed = parseProjectInstanceId(this.#mintProjectInstanceId());
    if (!parsed.ok) throw new TypeError("project instance identity mint returned an invalid value");
    const password = this.#mintPassword();
    if (!PASSWORD.test(password))
      throw new TypeError("managed Postgres password mint returned an invalid value");
    const anchorNonce = this.#mintVolumeAnchorNonce();
    const pendingVolumeAnchor = volumeAnchorValue(
      parsed.value,
      this.#configurationDigest,
      anchorNonce,
    );
    const manifest = deriveManifest(
      this.options.project.root,
      parsed.value,
      this.#configurationDigest,
      this.options.environment,
      this.#secretStore.path,
      credentialDigest(password),
      volumeAnchorDigest(pendingVolumeAnchor),
    );
    const candidate = ownState(
      Object.freeze({
        revision: 1 as const,
        phase: "prepared" as const,
        pendingPassword: password,
        pendingVolumeAnchor,
        projectRoot: ".",
        projectInstanceId: parsed.value,
        configurationDigest: this.#configurationDigest,
        manifest,
      }),
    );
    if ((await this.#store.create(candidate)) === "created") return candidate;
    const raced = await this.#store.read();
    if (raced === null) throw new TypeError("project instance identity creation was not durable");
    return this.#state();
  }

  async manifest(): Promise<ManagedPostgresResourceManifestV1> {
    return (
      await this.#serialized(async () => (await this.#ensureCredential(await this.#state())).state)
    ).manifest;
  }

  async #observeExact(
    resource: ManagedPostgresResourceV1,
  ): Promise<ManagedPostgresObservedResource | null> {
    const observed = await this.#docker.observe(resource.kind, resource.name);
    if (observed === null) return null;
    if (
      observed.kind !== resource.kind ||
      observed.name !== resource.name ||
      !sameLabels(observed.labels, resource.labels)
    ) {
      throw new TypeError(`refusing foreign or mismatched managed Postgres ${resource.kind}`);
    }
    return observed;
  }

  async #observeInventory(state: ManagedPostgresStateV1): Promise<
    Readonly<{
      container: ManagedPostgresObservedResource | null;
      volume: ManagedPostgresObservedResource | null;
    }>
  > {
    const discovered = await this.#docker.discover(state.manifest.projectRootDigest);
    const [containerResource, volumeResource] = state.manifest.resources;
    for (const observed of discovered) {
      const expected = observed.kind === "container" ? containerResource : volumeResource;
      if (
        observed.name !== expected.name ||
        !sameLabels(observed.labels, expected.labels) ||
        typeof observed.dockerId !== "string" ||
        observed.dockerId.length === 0
      ) {
        throw new TypeError("managed Postgres Docker inventory differs from its exact manifest");
      }
    }
    const volume = await this.#observeExactVolume(volumeResource);
    const container = await this.#observeExact(containerResource);
    if (container !== null) {
      if (volume === null) {
        throw new TypeError(
          "managed Postgres lost its durable volume; durable volume missing from exact container manifest",
        );
      }
      this.#attestContainer(state, container, volume);
    }
    const identities = (resources: readonly ManagedPostgresObservedResource[]) =>
      resources
        .map((resource) => `${resource.kind}:${resource.name}:${resource.dockerId ?? ""}`)
        .sort();
    const exact = [container, volume].filter(
      (resource): resource is ManagedPostgresObservedResource => resource !== null,
    );
    if (canonicalJson(identities(discovered)) !== canonicalJson(identities(exact))) {
      throw new TypeError("managed Postgres Docker inventory differs from its exact manifest");
    }
    return Object.freeze({ container, volume });
  }

  async #ensureCredential(state: ManagedPostgresStateV1): Promise<{
    readonly state: ManagedPostgresStateV1;
    readonly password: string;
  }> {
    let password = await this.#secretStore.read();
    if (password === null) {
      if (state.phase !== "prepared" || state.pendingPassword === undefined) {
        throw new TypeError("managed Postgres lost its owned credential");
      }
      await this.#secretStore.create(state.pendingPassword);
      password = await this.#secretStore.read();
    }
    if (password === null || credentialDigest(password) !== state.manifest.credential.digest) {
      throw new TypeError("managed Postgres credential differs from its exact manifest");
    }
    if (state.phase !== "prepared") return Object.freeze({ state, password });
    const updated = ownState(
      Object.freeze({
        ...state,
        phase: "credential-owned" as const,
        pendingPassword: undefined,
      }),
    );
    await this.#store.replace(updated);
    return Object.freeze({ state: updated, password });
  }

  async #credentialPresentAndExact(state: ManagedPostgresStateV1): Promise<boolean> {
    const password = await this.#secretStore.read();
    if (password === null) return false;
    if (credentialDigest(password) !== state.manifest.credential.digest) {
      throw new TypeError("managed Postgres credential differs from its exact manifest");
    }
    return true;
  }

  #attestContainer(
    state: ManagedPostgresStateV1,
    observed: ManagedPostgresObservedResource,
    observedVolume: ManagedPostgresObservedResource,
  ): void {
    const [, volume] = state.manifest.resources;
    if (
      observed.image !== state.manifest.image ||
      observed.mountCount !== 2 ||
      observed.volumeName !== volume.name ||
      observed.volumeMountType !== "volume" ||
      observed.volumeMountSource !== observedVolume.mountpoint ||
      observed.volumeMountDriver !== "local" ||
      observed.volumeMountMode !== "z" ||
      observed.volumeMountPropagation !== "" ||
      observed.volumeDestination !== "/var/lib/postgresql/data" ||
      observed.volumeReadOnly !== false ||
      observed.credentialSource !== resolve(this.#secretStore.path) ||
      observed.credentialMountType !== "bind" ||
      observed.credentialMountMode !== "" ||
      observed.credentialMountPropagation !== "rprivate" ||
      observed.credentialDestination !== CONTAINER_PASSWORD_PATH ||
      observed.credentialReadOnly !== true ||
      canonicalJson(observed.configuredMounts) !==
        canonicalJson([
          { Type: "volume", Source: volume.name, Target: "/var/lib/postgresql/data" },
          {
            Type: "bind",
            Source: resolve(this.#secretStore.path),
            Target: CONTAINER_PASSWORD_PATH,
            ReadOnly: true,
          },
        ]) ||
      canonicalJson(observed.publishedContainerPorts) !== canonicalJson(["5432/tcp"]) ||
      observed.publishedBindingCount !== 1 ||
      observed.publishedHost !== state.manifest.endpoint.host ||
      observed.publishedPort !== state.manifest.endpoint.port ||
      canonicalJson([...(observed.environment ?? [])].sort()) !==
        canonicalJson([...POSTGRES_CONTAINER_ENVIRONMENT].sort()) ||
      canonicalJson(observed.command) !== canonicalJson(POSTGRES_CONTAINER_COMMAND) ||
      canonicalJson(observed.entrypoint) !== canonicalJson(POSTGRES_CONTAINER_ENTRYPOINT) ||
      observed.defaultHostname !== true ||
      observed.domainName !== "" ||
      observed.containerUser !== "" ||
      observed.containerMacAddress !== undefined ||
      observed.workingDirectory !== "/" ||
      observed.stopSignal !== "SIGINT" ||
      observed.healthcheckAbsent !== true ||
      observed.attachStdin !== false ||
      observed.attachStdout !== true ||
      observed.attachStderr !== true ||
      observed.tty !== false ||
      observed.openStdin !== false ||
      observed.stdinOnce !== false ||
      canonicalJson(observed.exposedPorts) !== canonicalJson(["5432/tcp"]) ||
      canonicalJson(observed.declaredVolumes) !== canonicalJson(["/var/lib/postgresql/data"]) ||
      observed.networkMode !== "bridge" ||
      canonicalJson(observed.networkAttachments) !== canonicalJson(["bridge"]) ||
      observed.networkEndpointShapeClosed !== true ||
      observed.networkEndpointMacAddress !== state.manifest.endpoint.macAddress ||
      canonicalJson(observed.networkEndpointAuthority) !==
        canonicalJson({
          IPAMConfig: null,
          Links: null,
          Aliases: null,
          DriverOpts: null,
          GwPriority: 0,
        }) ||
      observed.restartPolicy !== "no" ||
      observed.logDriver !== "none" ||
      observed.logOptionsEmpty !== true ||
      observed.autoRemove !== false ||
      observed.privileged !== false ||
      observed.readOnlyRootFilesystem !== false ||
      observed.hostAuthorityOverridesAbsent !== true ||
      observed.resourceOverridesAbsent !== true
    ) {
      throw new TypeError("managed Postgres container differs from its full exact manifest");
    }
  }

  async #observeExactContainer(
    state: ManagedPostgresStateV1,
  ): Promise<ManagedPostgresObservedResource | null> {
    const observed = await this.#observeExact(state.manifest.resources[0]);
    if (observed !== null) {
      const volume = await this.#observeExactVolume(state.manifest.resources[1]);
      if (volume === null)
        throw new TypeError("managed Postgres container has no exact manifest volume");
      this.#attestContainer(state, observed, volume);
    }
    return observed;
  }

  async #observeExactVolume(
    resource: ManagedPostgresResourceV1,
  ): Promise<ManagedPostgresObservedResource | null> {
    const observed = await this.#observeExact(resource);
    if (
      observed !== null &&
      (observed.driver !== "local" ||
        observed.scope !== "local" ||
        observed.optionsEmpty !== true ||
        observed.volumeShapeClosed !== true)
    ) {
      throw new TypeError("managed Postgres volume differs from its full exact manifest");
    }
    return observed;
  }

  #assertVolumeIdentity(
    state: ManagedPostgresStateV1,
    observed: ManagedPostgresObservedResource,
  ): NonNullable<ManagedPostgresStateV1["volumeIdentity"]> {
    if (
      state.volumeIdentity === undefined ||
      canonicalJson(volumeCreationIdentity(state.manifest, observed)) !==
        canonicalJson(state.volumeIdentity)
    ) {
      throw new TypeError(
        "managed Postgres volume creation identity differs from its durable commitment",
      );
    }
    return state.volumeIdentity;
  }

  async #observeOwnedVolume(
    state: ManagedPostgresStateV1,
  ): Promise<ManagedPostgresObservedResource> {
    const observed = await this.#observeExactVolume(state.manifest.resources[1]);
    if (observed === null) throw new TypeError("managed Postgres lost its durable volume");
    this.#assertVolumeIdentity(state, observed);
    return observed;
  }

  async #settleVolumeCreationTimestamp(state: ManagedPostgresStateV1): Promise<void> {
    if (state.volumeIdentity === undefined)
      throw new TypeError("managed Postgres volume creation identity is missing");
    const exclusiveBoundary = Date.parse(state.volumeIdentity.createdAt) + 1_001;
    const remaining = exclusiveBoundary - this.#wallNow();
    if (remaining > 0) await this.#sleep(remaining);
    if (this.#wallNow() < exclusiveBoundary) {
      throw new TypeError(
        "managed Postgres volume creation identity has not reached a unique time boundary",
      );
    }
  }

  async #ensureVolume(state: ManagedPostgresStateV1): Promise<ManagedPostgresStateV1> {
    const volume = state.manifest.resources[1];
    let observed = await this.#observeExactVolume(volume);
    if (
      state.phase === "volume-created" ||
      state.phase === "volume-owned" ||
      state.phase === "cluster-initializing" ||
      state.phase === "cluster-owned"
    ) {
      if (observed === null) throw new TypeError("managed Postgres lost its durable volume");
      this.#assertVolumeIdentity(state, observed);
      return state;
    }
    if (state.phase !== "credential-owned" && state.phase !== "volume-creating") {
      throw new TypeError("managed Postgres cannot create a volume in its current phase");
    }
    if (state.phase === "credential-owned") {
      if (observed !== null) {
        throw new TypeError("managed Postgres found an unjournaled volume before creation");
      }
      state = ownState(Object.freeze({ ...state, phase: "volume-creating" as const }));
      await this.#store.replace(state);
    }
    if (observed === null) {
      await this.#docker.createVolume(volume);
      observed = await this.#observeExactVolume(volume);
      if (observed === null) {
        throw new TypeError("managed Postgres volume creation is unproved");
      }
    }
    const identity = volumeCreationIdentity(state.manifest, observed);
    const updated = ownState(
      Object.freeze({
        ...state,
        phase: "volume-created" as const,
        volumeIdentity: identity,
      }),
    );
    await this.#store.replace(updated);
    return updated;
  }

  async #ensureContainerCreated(
    state: ManagedPostgresStateV1,
  ): Promise<ManagedPostgresObservedResource> {
    const [container, volume] = state.manifest.resources;
    let observed = await this.#observeExactContainer(state);
    if (observed === null) {
      await this.#docker.createContainer({
        resource: container,
        volume,
        image: state.manifest.image,
        port: state.manifest.endpoint.port,
        macAddress: state.manifest.endpoint.macAddress,
        user: state.manifest.user,
        database: state.manifest.database,
        credentialPath: resolve(this.#secretStore.path),
      });
      observed = await this.#observeExactContainer(state);
    }
    if (observed === null) {
      throw new TypeError("managed Postgres container does not match its exact manifest");
    }
    return observed;
  }

  async #ensureVolumeAnchor(state: ManagedPostgresStateV1): Promise<ManagedPostgresStateV1> {
    if (
      state.phase !== "volume-created" &&
      state.phase !== "volume-owned" &&
      state.phase !== "cluster-initializing" &&
      state.phase !== "cluster-owned"
    ) {
      throw new TypeError(
        "managed Postgres volume identity anchor is unavailable in its current phase",
      );
    }
    await this.#observeOwnedVolume(state);
    const container = await this.#ensureContainerCreated(state);
    if (container.running === true && state.phase === "volume-created") {
      throw new TypeError("managed Postgres cannot anchor a volume after database startup");
    }
    if (
      state.phase === "volume-created" &&
      (await this.#docker.readClusterSystemIdentifier(state.manifest.resources[0].name)) !== null
    ) {
      throw new TypeError(
        "managed Postgres refuses an initialized cluster before ownership was committed",
      );
    }
    let observed = await this.#docker.readVolumeAnchor(state.manifest.resources[0].name);
    if (state.phase === "volume-created" && observed === null) {
      if (state.pendingVolumeAnchor === undefined) {
        throw new TypeError("managed Postgres pending volume identity anchor is missing");
      }
      await this.#docker.writeVolumeAnchor(
        state.manifest.resources[0].name,
        state.pendingVolumeAnchor,
      );
      observed = await this.#docker.readVolumeAnchor(state.manifest.resources[0].name);
    }
    if (observed === null) {
      throw new TypeError("managed Postgres volume identity anchor is missing");
    }
    assertVolumeAnchorValue(observed, state.manifest);
    if (state.phase !== "volume-created") return state;
    const updated = ownState(
      Object.freeze({
        ...state,
        phase: "volume-owned" as const,
        pendingVolumeAnchor: undefined,
      }),
    );
    await this.#store.replace(updated);
    return updated;
  }

  async #prepareCluster(state: ManagedPostgresStateV1): Promise<ManagedPostgresStateV1> {
    if (state.phase === "cluster-initializing" || state.phase === "cluster-owned") return state;
    if (state.phase !== "volume-owned") {
      throw new TypeError("managed Postgres cannot initialize a cluster in its current phase");
    }
    if (
      (await this.#docker.readClusterSystemIdentifier(state.manifest.resources[0].name)) !== null
    ) {
      throw new TypeError(
        "managed Postgres refuses an initialized cluster before initialization was journaled",
      );
    }
    const updated = ownState(Object.freeze({ ...state, phase: "cluster-initializing" as const }));
    await this.#store.replace(updated);
    return updated;
  }

  #assertClusterSystemIdentity(state: ManagedPostgresStateV1, observed: string | null): void {
    if (
      observed === null ||
      state.volumeIdentity === undefined ||
      state.clusterIdentity === undefined ||
      canonicalJson(clusterIdentity(state.manifest, state.volumeIdentity, observed)) !==
        canonicalJson(state.clusterIdentity)
    ) {
      throw new TypeError("managed Postgres cluster identity differs from its durable commitment");
    }
  }

  async #verifyOrCommitCluster(
    state: ManagedPostgresStateV1,
    systemIdentifier?: string | null,
  ): Promise<ManagedPostgresStateV1> {
    if (state.phase !== "cluster-initializing" && state.phase !== "cluster-owned") {
      throw new TypeError("managed Postgres cluster identity is unavailable in its current phase");
    }
    await this.#observeOwnedVolume(state);
    const observed =
      systemIdentifier === undefined
        ? await this.#docker.readClusterSystemIdentifier(state.manifest.resources[0].name)
        : systemIdentifier;
    if (state.phase === "cluster-owned") {
      this.#assertClusterSystemIdentity(state, observed);
      return state;
    }
    if (observed === null) return state;
    const updated = ownState(
      Object.freeze({
        ...state,
        phase: "cluster-owned" as const,
        clusterIdentity: clusterIdentity(state.manifest, state.volumeIdentity!, observed),
      }),
    );
    await this.#store.replace(updated);
    return updated;
  }

  async #startContainer(state: ManagedPostgresStateV1): Promise<void> {
    const container = state.manifest.resources[0];
    const observed = await this.#ensureContainerCreated(state);
    if (observed.running !== true) await this.#docker.startContainer(container.name);
    const running = await this.#observeExactContainer(state);
    if (running === null || running.running !== true) {
      throw new TypeError("managed Postgres running endpoint does not match its exact manifest");
    }
  }

  startAndProveReady(): Promise<ManagedPostgresReadinessV1> {
    return this.#serialized(async () => {
      let state = await this.#state();
      ({ state } = await this.#ensureCredential(state));
      state = await this.#ensureVolume(state);
      await this.#settleVolumeCreationTimestamp(state);
      await this.#ensureContainerCreated(state);
      state = await this.#ensureVolumeAnchor(state);
      state = await this.#prepareCluster(state);
      state = await this.#verifyOrCommitCluster(state);
      await this.#startContainer(state);
      state = await this.#ensureVolumeAnchor(state);
      await this.#observeInventory(state);
      const deadline = this.#now() + this.#timeoutMs;
      let last: unknown;
      while (this.#now() < deadline) {
        try {
          const probe = await this.#docker.probe(
            state.manifest.resources[0].name,
            state.manifest.user,
            state.manifest.database,
          );
          if (probe.database !== state.manifest.database || probe.user !== state.manifest.user) {
            throw new TypeError("managed Postgres readiness names another database or user");
          }
          state = await this.#verifyOrCommitCluster(state, probe.systemIdentifier);
          return Object.freeze({
            revision: 1 as const,
            adapter: MANAGED_POSTGRES_ADAPTER,
            projectInstanceId: state.projectInstanceId,
            configurationDigest: state.configurationDigest,
            manifestDigest: state.manifest.manifestDigest,
            database: "karst" as const,
            user: "karst" as const,
          });
        } catch (error) {
          last = error;
          await this.#sleep(100);
        }
      }
      throw new Error("managed Postgres readiness timed out", { cause: last });
    });
  }

  connection(): Promise<ManagedPostgresConnectionV1> {
    return this.#serialized(async () => {
      const { state, password } = await this.#ensureCredential(await this.#state());
      return Object.freeze({
        kind: "postgres-managed" as const,
        projectInstanceId: state.projectInstanceId,
        resourceManifestDigest: state.manifest.manifestDigest,
        host: state.manifest.endpoint.host,
        port: state.manifest.endpoint.port,
        user: state.manifest.user,
        password,
        database: state.manifest.database,
      });
    });
  }

  inspectState(): Promise<"configured-not-started" | "running" | "stopped"> {
    return this.#serialized(async () => {
      const state = await this.#readStateOrProveFresh();
      if (state === null) return "configured-not-started";
      const container = await this.#observeExactContainer(state);
      return container?.running === true ? "running" : "stopped";
    });
  }

  stop(): Promise<void> {
    return this.#serialized(async () => {
      let state = await this.#readStateOrProveFresh();
      if (state === null) return;
      const credentialPresent = await this.#credentialPresentAndExact(state);
      if (state.phase === "prepared" && !credentialPresent) {
        if ((await this.#docker.discover(state.manifest.projectRootDigest)).length !== 0) {
          throw new TypeError("managed Postgres prepared state has unexpected owned resources");
        }
        return;
      }
      if (!credentialPresent)
        throw new TypeError("managed Postgres normal stop found its credential missing");
      if (state.phase === "prepared") ({ state } = await this.#ensureCredential(state));
      const [container, volume] = state.manifest.resources;
      const observedVolume = await this.#observeExactVolume(volume);
      if (
        (state.phase === "volume-creating" ||
          state.phase === "volume-created" ||
          state.phase === "volume-owned" ||
          state.phase === "cluster-initializing" ||
          state.phase === "cluster-owned") &&
        observedVolume === null
      ) {
        throw new TypeError("managed Postgres normal stop found its durable volume missing");
      }
      if (observedVolume === null) return;
      state = await this.#ensureVolume(state);
      await this.#ensureContainerCreated(state);
      state = await this.#ensureVolumeAnchor(state);
      if (
        state.phase === "volume-owned" &&
        (await this.#docker.readClusterSystemIdentifier(container.name)) !== null
      ) {
        throw new TypeError(
          "managed Postgres normal stop found an unjournaled initialized cluster",
        );
      }
      if (state.phase === "cluster-initializing" || state.phase === "cluster-owned") {
        state = await this.#verifyOrCommitCluster(state);
      }
      if ((await this.#observeExactContainer(state)) !== null) {
        await this.#docker.stopAndRemoveContainer(container.name);
      }
      if ((await this.#observeInventory(state)).container !== null) {
        throw new TypeError("managed Postgres container stop is unproved");
      }
      if ((await this.#observeExactVolume(volume)) === null) {
        throw new TypeError("managed Postgres normal stop lost its durable volume");
      }
    });
  }
}

/**
 * One project-service profile composition. Database infrastructure is durable
 * across application candidates, while the existing activation lifecycle owns
 * each exact host child. Candidate cleanup therefore cannot erase or replace
 * the prior active database.
 */
export function createProjectManagedPostgresLifecycle(
  options: ProjectManagedPostgresLifecycleOptions,
): ProjectManagedPostgresLifecycle {
  const infrastructure = options.infrastructure ?? new ManagedPostgresInfrastructure(options);
  const processLifecycle: ProjectLocalProcessLifecycle =
    options.processLifecycle ??
    createProjectLocalProcessLifecycle({
      project: options.project,
      lease: options.lease,
      publicationAt: options.publicationAt,
      verifyServing: options.verifyServing,
      portForGeneration: options.portForGeneration,
      ...(options.environmentPath === undefined
        ? {}
        : { environmentPath: options.environmentPath }),
      ...(options.userAssertion === undefined ? {} : { userAssertion: options.userAssertion }),
      ...(options.runtimeOnlyPackages === undefined
        ? {}
        : { runtimeOnlyPackages: options.runtimeOnlyPackages }),
      ...(options.installationEpochIdentity === undefined
        ? {}
        : { installationEpochIdentity: options.installationEpochIdentity }),
      ...(options.processTenantId === undefined
        ? {}
        : { processTenantId: options.processTenantId }),
      ...(options.serverHostChildEntryPath === undefined
        ? {}
        : { serverHostChildEntryPath: options.serverHostChildEntryPath }),
      ...(options.onHandlerFailure === undefined
        ? {}
        : { onHandlerFailure: options.onHandlerFailure }),
      ...(options.acceptedRowRules === undefined
        ? {}
        : { acceptedRowRules: options.acceptedRowRules }),
      ...(options.acceptedRenames === undefined
        ? {}
        : { acceptedRenames: options.acceptedRenames }),
      ...(options.processDependencies === undefined
        ? {}
        : { dependencies: options.processDependencies }),
      ...(options.lifecycleStore === undefined ? {} : { lifecycleStore: options.lifecycleStore }),
      ...(options.mutationLeaseDependencies === undefined
        ? {}
        : { mutationLeaseDependencies: options.mutationLeaseDependencies }),
      managedDatabase: () => infrastructure.connection(),
      resolveShapeActivationRefs: async (entities, refs, renames) => {
        const connection = await infrastructure.connection();
        return withProjectServiceManagedDatabasePort(connection, (port) =>
          resolveProjectServiceShapeActivationRefs(port, entities, refs, renames),
        );
      },
    });
  // One project's lifecycle operations serialize on its own directory, not on the infrastructure:
  // two projects' lifecycles sharing one database must not wait on each other's reconcile.
  const lifecycleKey = resolve(options.project.karstDirectory);
  const serialized = <T>(operation: () => Promise<T>) =>
    serialize(MANAGED_POSTGRES_LIFECYCLE_TAILS, lifecycleKey, operation);
  /**
   * Reconcile starts the database first. A failed start stops it again unless an active
   * generation still uses it, as a failed reconcile does.
   */
  const startForReconcile = async (): Promise<void> => {
    try {
      await infrastructure.startAndProveReady();
    } catch (error) {
      const process = await processLifecycle.inspect();
      if (!process.ok || process.status === "active") throw error;
      try {
        await infrastructure.stop();
      } catch (stopError) {
        throw new AggregateError(
          [error, stopError],
          "managed Postgres start failed and its stop failed",
        );
      }
      throw error;
    }
  };
  const admissionPublications = {
    tenantId: options.processTenantId ?? PRODUCTION_HOST_PROCESS_TENANT_ID,
    publicationAt: options.publicationAt,
  };
  /** Admission's read of the realized database: `absent` before it is ever started. */
  const readAdmissionDatabase = <T>(
    absent: T,
    read: (port: DatabasePort) => Promise<T>,
  ): Promise<T> =>
    serialized(async () => {
      const state = await infrastructure.inspectState();
      if (state === "configured-not-started") return absent;
      // Starting a stopped managed database for the read is accepted: it stops no application
      // (reconcile starts it the same way) and stays running for the activation that follows.
      if (state === "stopped") await infrastructure.startAndProveReady();
      return withProjectServiceManagedDatabasePort(await infrastructure.connection(), read);
    });
  return Object.freeze({
    ...(processLifecycle.deliveryKey === undefined
      ? {}
      : { deliveryKey: processLifecycle.deliveryKey }),
    ...(processLifecycle.assertActivationCurrent === undefined
      ? {}
      : { assertActivationCurrent: processLifecycle.assertActivationCurrent }),
    ...(processLifecycle.settleBroadcast === undefined
      ? {}
      : { settleBroadcast: processLifecycle.settleBroadcast }),
    ...(processLifecycle.recoverHostLoss === undefined
      ? {}
      : { recoverHostLoss: processLifecycle.recoverHostLoss }),
    ...(processLifecycle.reportHostLoss === undefined
      ? {}
      : { reportHostLoss: processLifecycle.reportHostLoss }),
    ...(processLifecycle.onHostRecovered === undefined
      ? {}
      : { onHostRecovered: processLifecycle.onHostRecovered }),
    inspect: () => serialized(() => processLifecycle.inspect()),
    // Every argument passes through, so a new one cannot be dropped here.
    reconcileAccepted(...args: Parameters<ProjectLocalProcessLifecycle["reconcileAccepted"]>) {
      return serialized(async () => {
        await startForReconcile();
        const result = await processLifecycle.reconcileAccepted(...args);
        if (!result.ok && !result.priorActiveRetained) await infrastructure.stop();
        return result;
      });
    },
    reconcileHistorical(
      publication: BoundProjectPublication,
      selector: ProjectPublicationActivationSelector,
      observer?: ProjectLifecycleTransitionObserver,
      deferRecords = false,
    ) {
      return serialized(async () => {
        await startForReconcile();
        const result = await processLifecycle.reconcileHistorical!(
          publication,
          selector,
          observer,
          deferRecords,
        );
        if (!result.ok && !result.priorActiveRetained) await infrastructure.stop();
        return result;
      });
    },
    committedActivation() {
      return serialized(async () => {
        await startForReconcile();
        return processLifecycle.committedActivation!();
      });
    },
    async stop() {
      await awaitProjectDelivery(processLifecycle.deliveryKey ?? processLifecycle);
      return serialized(async () => {
        const processResult = await processLifecycle.stop({ deliveryAlreadyOrdered: true });
        if (!processResult.ok) return processResult;
        await infrastructure.stop();
        return processResult;
      });
    },
    withDatabaseCleanup<T>(
      operation: (evidence: ProjectDatabaseCleanupLifecycleEvidenceV1) => Promise<T>,
    ) {
      return serialized(() => processLifecycle.withDatabaseCleanup(operation));
    },
    async withDatabasePort<T>(operation: (port: DatabasePort) => Promise<T>): Promise<T> {
      const connection = await infrastructure.connection();
      return withProjectServiceManagedDatabasePort(connection, operation);
    },
    inspectDatabaseState: () => infrastructure.inspectState(),
    assessShapeMisfits: (
      target: readonly EntityStatement[],
      signal: AbortSignal,
      renames?: readonly ShapeRename[],
      removedData?: "retain" | "delete",
    ) =>
      readAdmissionDatabase(Object.freeze([]) as readonly AssessedShapeMisfit[], (port) =>
        assessPublishedProjectShapeMisfits({
          ...admissionPublications,
          port,
          target,
          ...(renames === undefined ? {} : { renames }),
          ...(removedData === undefined ? {} : { removedData }),
          signal,
        }),
      ),
    assessShapeRenames: (
      target: readonly EntityStatement[],
      renames: ProjectShapeRenameInputV1,
      signal: AbortSignal,
    ) =>
      readAdmissionDatabase(NO_SHAPE_RENAMES, (port) =>
        assessPublishedProjectShapeRenames({
          ...admissionPublications,
          port,
          target,
          renames,
          signal,
        }),
      ),
    assessShapeTransition: (
      target: readonly EntityStatement[],
      renames: ProjectShapeTransitionReadInputV1,
      signal: AbortSignal,
      removedData?: "retain" | "delete",
    ) =>
      readAdmissionDatabase(NO_SHAPE_TRANSITION_READ, (port) =>
        assessPublishedProjectShapeTransition({
          ...admissionPublications,
          port,
          target,
          renames,
          ...(removedData === undefined ? {} : { removedData }),
          ...(processLifecycle.shapeStorageRead === undefined
            ? {}
            : { noteRealized: processLifecycle.shapeStorageRead() }),
          signal,
        }),
      ),
    ...(processLifecycle.acknowledgedShapeActivation === undefined
      ? {}
      : {
          acknowledgedShapeActivation: () => processLifecycle.acknowledgedShapeActivation!(),
        }),
    prepareEarlyCandidate: (
      publication: Parameters<ProjectLocalProcessLifecycle["prepareEarlyCandidate"]>[0],
    ) => processLifecycle.prepareEarlyCandidate(publication),
    discardEarlyCandidate: (
      publicationRef: Parameters<ProjectLocalProcessLifecycle["discardEarlyCandidate"]>[0],
    ) => processLifecycle.discardEarlyCandidate(publicationRef),
    applyPreview: (...args: Parameters<ProjectLocalProcessLifecycle["applyPreview"]>) =>
      processLifecycle.applyPreview(...args),
    previewBasis: (...args: Parameters<ProjectLocalProcessLifecycle["previewBasis"]>) =>
      processLifecycle.previewBasis(...args),
    abortPreview: (epoch: string) => processLifecycle.abortPreview(epoch),
    onPreviewEnded: (...args: Parameters<ProjectLocalProcessLifecycle["onPreviewEnded"]>) =>
      processLifecycle.onPreviewEnded(...args),
    applyEnvironment: (...args: Parameters<ProjectLocalProcessLifecycle["applyEnvironment"]>) =>
      processLifecycle.applyEnvironment(...args),
  });
}
