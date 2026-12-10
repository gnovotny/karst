import { constants } from "node:fs";
import { basename, dirname, join } from "node:path";
import { unlink } from "node:fs/promises";
import type { ChildChannels, ProcessIdentity } from "@karst/os";
import { nodeOwnedDirectory, nodeProcessIdentity } from "@karst/os/node";
import {
  workCount,
  workEnd,
  workMark,
  workStart,
  workTimed,
  workTimedAsync,
  type WorkMarkFieldsV1,
} from "@karst/crypto/work";
import { operationPinsOf, type ArtifactPins, type VersionArtifact } from "./artifact.js";
import type { UserAssertionVerification } from "./user-assertion.js";
import { releaseImageIdOfArtifact } from "./artifact-image.js";
import {
  FsArtifactStore,
  openArtifactDirectory,
  readArtifactRegularFile,
} from "./artifact-store.js";
import {
  SHUTDOWN_DRAIN_MS,
  type EarlyHostPreparationV1,
  type ServerHostActivationReceiptV1,
  type ServerHostAdmittedImageV1,
} from "./host.js";
import { main, type ProductionHostConfig } from "./main.js";
import {
  InterpretedClosureMissingError,
  parseCandidateServerSuccessor,
} from "./interpreted-install.js";
import { localStorageConfiguration } from "./local-storage.js";
import {
  HostContent,
  decodeSignedProductionDeployArtifact,
  decodeIssuerProductionDeployArtifact,
  retainProductionDeployArtifactContent,
} from "./production-deploy-artifact.js";
import { requireProductionActivationInputForArtifact } from "./shape-activation.js";
import type { EntityStatement } from "@karst/nf-core";
import { ownShapeRenames, ownShapeRowRules, type ActivationInput } from "@karst/db/shape";
import { projectShapeOnce } from "./project-shape-once.js";
import type { DatabasePort } from "./database-port.js";
import { withProjectServiceManagedDatabasePort } from "./project-database.js";
import {
  productionHostBootFromProof,
  acceptProductionHostChannelSuccessor,
  productionHostBootFault,
  verifyProductionHostBootEnvelope,
  verifyServerSuccessorDigest,
  type SignedProductionHostBootEnvelopeV4,
  type ProductionHostChannelSuccessorV1,
} from "./production-host-boot.js";
import {
  runProductionProjectShapeLifecycle,
  startShapeSuccessorContext,
  type ShapeSuccessorContextRead,
  warmProductionShapePlanner,
} from "./shape-activation.js";
import {
  PROJECT_SERVICE_HOST_CHILD_PREVIEW_EPOCH_LIMIT,
  ServerPreviewHeld,
  ownProjectServiceHostChildEnvironmentApply,
  projectServiceHostChildActivationCommands,
  projectServiceHostChildActivationRefusal,
  projectServiceHostChildCommandRefusal,
  projectServiceHostChildFailureRow,
  readProjectServiceHostChildCredential,
  writeProjectServiceHostChildActivationReply,
  writeProjectServiceHostChildHandlerFailure,
  writeProjectServiceHostChildDatabaseAttached,
  writeProjectServiceHostChildEnvironmentApplied,
  writeProjectServiceHostChildResources,
  writeProjectServiceHostChildPreviewEnded,
  writeProjectServiceHostChildPreviewResult,
  writeProjectServiceHostChildReadiness,
  type ProjectServiceHostChildEnvironmentApply,
  type ProjectServiceHostChildPreviewBinding,
  type ProjectServiceHostChildPreviewShape,
} from "./project-service-child-channels.js";

// The project-service-only child entry is the narrow composition boundary for
// its local database vehicle. Keep these helpers off the supported host API.
export { createPGliteDatabasePort } from "./database-port.js";
export type { DatabasePort, PGliteDatabaseSource } from "./database-port.js";
export { INVOCATION_JOURNAL_DDL } from "./invocation-journal-pg.js";
export { createProjectServiceShapeDatabaseCleanupBinding } from "./shape-database.js";
export { resolveProjectServiceShapeActivationRefs } from "./shape-database.js";
export type {
  ResolvedShapeActivationRef,
  ShapeActivationIdentityRef,
  ShapeColumnCleanupV1,
  ShapeDatabaseCleanupBinding,
} from "./shape-database.js";

export { withProjectServiceManagedDatabasePort } from "./project-database.js";

export interface ProjectServiceHostBootEnvelopeV3 {
  readonly revision: 3;
  readonly hostStaticIdentity: string;
  readonly enableUiPlanBinding?: true;
  /**
   * The parent observes this child's lifecycle checkpoints (a test's fault or ordering hook).
   * Absent: the child reports none and never waits for the parent at one.
   */
  readonly childCheckpoints?: true;
  readonly runtimePackageMaterialIdentity: `b3:${string}`;
  readonly token: string;
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly generation: number;
  readonly versionId: string;
  readonly manifestDigest: string;
  readonly productionHostBootEnvelope: SignedProductionHostBootEnvelopeV4;
  /** Present only with auth enabled. The host holds it for its lifetime, so no successor carries one. */
  readonly userAssertion?: UserAssertionVerification;
  readonly database?: Readonly<{
    readonly kind: "postgres-managed";
    readonly projectInstanceId: string;
    readonly resourceManifestDigest: `b3:${string}`;
    readonly host: "127.0.0.1";
    readonly port: number;
    readonly user: "karst";
    readonly database: "karst";
  }>;
  /**
   * The project's database file, relative to the project root (this child's cwd), or on a browser host
   * its store, whose Worker this child reaches over the frame transport.
   */
  readonly sqlite?:
    | Readonly<{
        readonly kind: "sqlite-file";
        readonly path: string;
        readonly projectInstanceId: string;
        readonly resourceManifestDigest: `b3:${string}`;
      }>
    | Readonly<{
        readonly kind: "sqlite-browser-store";
        readonly storeName: string;
        readonly projectInstanceId: string;
        readonly resourceManifestDigest: `b3:${string}`;
        readonly socketPath: string;
        readonly worker: Readonly<{
          readonly revision: 1;
          readonly projectInstanceId: string;
          readonly incarnation: string;
          readonly token: string;
          readonly manifestDigest: string;
        }>;
      }>;
  readonly pglite?: Readonly<{
    readonly kind: "pglite-project";
    readonly resourceManifestDigest: `b3:${string}`;
    readonly socketPath: string;
    /** Selected browser PGlite store; absent for the Node-owned data directory. */
    readonly storeName?: string;
    readonly binding: Readonly<{
      readonly revision: 1;
      readonly projectInstanceId: string;
      readonly incarnation: string;
      readonly token: string;
      readonly manifestDigest: string;
    }>;
  }>;
  readonly artifactBase64: string;
  /**
   * The server successor message (`NfSuccessorV1`, projection `server`) of an artifact that
   * names a server NF record; its content id is the signed publication's
   * `serverSuccessorDigest`.
   */
  readonly serverSuccessorBase64?: string;
  readonly runtimeManifest: unknown;
  readonly priorArtifact?: Readonly<{
    readonly contentBase64: string;
    readonly digest: string;
    /** The prior artifact's pieces, base64 by piece id. */
    readonly piecesBase64: Readonly<Record<string, string>>;
  }>;
}

function exactRecord(
  value: unknown,
  keys: readonly string[],
  at: string,
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record).sort();
  const allowed = new Set([...keys, ...optional]);
  if (actual.some((key) => !allowed.has(key)) || keys.some((key) => !Object.hasOwn(record, key))) {
    throw new TypeError(`${at} has an invalid shape`);
  }
  return record;
}

function ownBrowserSqliteStoreBinding(
  raw: unknown,
): NonNullable<ProjectServiceHostBootEnvelopeV3["sqlite"]> {
  const value = exactRecord(
    raw,
    ["kind", "storeName", "projectInstanceId", "resourceManifestDigest", "socketPath", "worker"],
    "project-service SQLite store binding",
  );
  const worker = exactRecord(
    value.worker,
    ["revision", "projectInstanceId", "incarnation", "token", "manifestDigest"],
    "project-service SQLite worker binding",
  );
  if (
    value.kind !== "sqlite-browser-store" ||
    typeof value.storeName !== "string" ||
    !/^\.karst-sqlite-[0-9a-f]{32}$/u.test(value.storeName) ||
    typeof value.projectInstanceId !== "string" ||
    !/^local-app:[a-z0-9][a-z0-9_-]{0,127}$/u.test(value.projectInstanceId) ||
    typeof value.resourceManifestDigest !== "string" ||
    !/^b3:[0-9a-f]{32}$/u.test(value.resourceManifestDigest) ||
    typeof value.socketPath !== "string" ||
    value.socketPath.length === 0 ||
    worker.revision !== 1 ||
    worker.projectInstanceId !== value.projectInstanceId ||
    typeof worker.incarnation !== "string" ||
    !/^\d+$/u.test(worker.incarnation) ||
    typeof worker.token !== "string" ||
    !/^[0-9a-f]{32}$/u.test(worker.token) ||
    typeof worker.manifestDigest !== "string" ||
    !/^b3:[0-9a-f]{32}$/u.test(worker.manifestDigest)
  ) {
    throw new TypeError("project-service SQLite store binding is invalid");
  }
  return Object.freeze({
    kind: "sqlite-browser-store" as const,
    storeName: value.storeName,
    projectInstanceId: value.projectInstanceId,
    resourceManifestDigest: value.resourceManifestDigest as `b3:${string}`,
    socketPath: value.socketPath,
    worker: Object.freeze({
      revision: 1 as const,
      projectInstanceId: worker.projectInstanceId,
      incarnation: worker.incarnation,
      token: worker.token,
      manifestDigest: worker.manifestDigest,
    }),
  });
}

/** A PGlite worker binding, as a launch or an attach names it. */
function ownPgliteBinding(raw: unknown): NonNullable<ProjectServiceHostBootEnvelopeV3["pglite"]> {
  const value = exactRecord(
    raw,
    ["kind", "resourceManifestDigest", "socketPath", "binding"],
    "project-service PGlite binding",
    ["storeName"],
  );
  const binding = exactRecord(
    value.binding,
    ["revision", "projectInstanceId", "incarnation", "token", "manifestDigest"],
    "project-service PGlite worker binding",
  );
  if (
    value.kind !== "pglite-project" ||
    typeof value.resourceManifestDigest !== "string" ||
    !/^b3:[0-9a-f]{32}$/u.test(value.resourceManifestDigest) ||
    typeof value.socketPath !== "string" ||
    value.socketPath.length === 0 ||
    (value.storeName !== undefined &&
      (typeof value.storeName !== "string" ||
        !/^opfs-ahp:\/\/\.karst-pglite-[0-9a-f]{32}$/u.test(value.storeName))) ||
    binding.revision !== 1 ||
    typeof binding.projectInstanceId !== "string" ||
    !/^local-app:[a-z0-9][a-z0-9_-]{0,127}$/u.test(binding.projectInstanceId) ||
    typeof binding.incarnation !== "string" ||
    !/^\d+$/u.test(binding.incarnation) ||
    typeof binding.token !== "string" ||
    !/^[0-9a-f]{32}$/u.test(binding.token) ||
    typeof binding.manifestDigest !== "string" ||
    !/^b3:[0-9a-f]{32}$/u.test(binding.manifestDigest)
  ) {
    throw new TypeError("project-service PGlite binding is invalid");
  }
  return Object.freeze({
    kind: "pglite-project" as const,
    resourceManifestDigest: value.resourceManifestDigest as `b3:${string}`,
    socketPath: value.socketPath,
    ...(value.storeName === undefined ? {} : { storeName: value.storeName as string }),
    binding: Object.freeze({
      revision: 1 as const,
      projectInstanceId: binding.projectInstanceId,
      incarnation: binding.incarnation,
      token: binding.token,
      manifestDigest: binding.manifestDigest as `b3:${string}`,
    }),
  });
}

/** A SQLite binding (a file or a browser store), as a launch or an attach names it. */
function ownSqliteBinding(raw: unknown): NonNullable<ProjectServiceHostBootEnvelopeV3["sqlite"]> {
  if ((raw as { readonly kind?: unknown } | null)?.kind === "sqlite-browser-store") {
    return ownBrowserSqliteStoreBinding(raw);
  }
  const value = exactRecord(
    raw,
    ["kind", "path", "projectInstanceId", "resourceManifestDigest"],
    "project-service SQLite binding",
  );
  if (
    value.kind !== "sqlite-file" ||
    typeof value.path !== "string" ||
    value.path.length === 0 ||
    typeof value.projectInstanceId !== "string" ||
    !/^local-app:[a-z0-9][a-z0-9_-]{0,127}$/u.test(value.projectInstanceId) ||
    typeof value.resourceManifestDigest !== "string" ||
    !/^b3:[0-9a-f]{32}$/u.test(value.resourceManifestDigest)
  ) {
    throw new TypeError("project-service SQLite binding is invalid");
  }
  return Object.freeze({
    kind: "sqlite-file" as const,
    path: value.path,
    projectInstanceId: value.projectInstanceId,
    resourceManifestDigest: value.resourceManifestDigest as `b3:${string}`,
  });
}

function ownHostIdentity(row: Record<string, unknown>) {
  if (
    row.host !== "127.0.0.1" ||
    typeof row.token !== "string" ||
    !/^[0-9a-f]{32}$/u.test(row.token) ||
    !Number.isInteger(row.port) ||
    (row.port as number) < 1 ||
    (row.port as number) > 65_535 ||
    !Number.isSafeInteger(row.generation) ||
    (row.generation as number) < 1 ||
    typeof row.versionId !== "string" ||
    row.versionId.length === 0 ||
    typeof row.hostStaticIdentity !== "string" ||
    !/^b3:[0-9a-f]{32}$/u.test(row.hostStaticIdentity) ||
    typeof row.runtimePackageMaterialIdentity !== "string" ||
    !/^b3:[0-9a-f]{32}$/u.test(row.runtimePackageMaterialIdentity) ||
    typeof row.manifestDigest !== "string"
  ) {
    throw new TypeError("project-service host boot envelope identity is invalid");
  }
  if (row.enableUiPlanBinding !== undefined && row.enableUiPlanBinding !== true) {
    throw new TypeError("project-service host UI settings are invalid");
  }
  const database =
    row.database === undefined
      ? undefined
      : (() => {
          const binding = exactRecord(
            row.database,
            [
              "kind",
              "projectInstanceId",
              "resourceManifestDigest",
              "host",
              "port",
              "user",
              "database",
            ],
            "project-service database binding",
          );
          if (
            binding.kind !== "postgres-managed" ||
            binding.host !== "127.0.0.1" ||
            binding.user !== "karst" ||
            binding.database !== "karst" ||
            typeof binding.projectInstanceId !== "string" ||
            !/^local-app:[a-z0-9][a-z0-9_-]{0,127}$/u.test(binding.projectInstanceId) ||
            typeof binding.resourceManifestDigest !== "string" ||
            !/^b3:[0-9a-f]{32}$/u.test(binding.resourceManifestDigest) ||
            !Number.isInteger(binding.port) ||
            (binding.port as number) < 1024 ||
            (binding.port as number) > 65_535
          ) {
            throw new TypeError("project-service database binding is invalid");
          }
          return Object.freeze({
            kind: "postgres-managed" as const,
            projectInstanceId: binding.projectInstanceId,
            resourceManifestDigest: binding.resourceManifestDigest as `b3:${string}`,
            host: "127.0.0.1" as const,
            port: binding.port as number,
            user: "karst" as const,
            database: "karst" as const,
          });
        })();
  const pglite = row.pglite === undefined ? undefined : ownPgliteBinding(row.pglite);
  const sqlite = row.sqlite === undefined ? undefined : ownSqliteBinding(row.sqlite);
  if ([database, pglite, sqlite].filter((vehicle) => vehicle !== undefined).length > 1) {
    throw new TypeError("project-service host boot envelope selected two database vehicles");
  }
  return Object.freeze({
    hostStaticIdentity: row.hostStaticIdentity,
    ...(row.enableUiPlanBinding === true ? { enableUiPlanBinding: true as const } : {}),
    runtimePackageMaterialIdentity: row.runtimePackageMaterialIdentity as `b3:${string}`,
    token: row.token,
    host: "127.0.0.1" as const,
    port: row.port as number,
    generation: row.generation as number,
    versionId: row.versionId,
    manifestDigest: row.manifestDigest,
    ...(database === undefined ? {} : { database }),
    ...(pglite === undefined ? {} : { pglite }),
    ...(sqlite === undefined ? {} : { sqlite }),
  });
}

/** Inline successor data has no file envelope, carrier base64 or envelope digest. */
export type ProjectServiceHostSuccessorV1 = Omit<
  ProjectServiceHostBootEnvelopeV3,
  | "revision"
  | "productionHostBootEnvelope"
  | "artifactBase64"
  | "serverSuccessorBase64"
  | "priorArtifact"
  | "runtimeManifest"
  | "userAssertion"
> & {
  readonly revision: 2;
  readonly activation: ProductionHostChannelSuccessorV1;
  /** The revision-4 deploy wire, decoded by the host content intake. */
  readonly artifact: unknown;
  readonly serverSuccessorJson?: string;
  /**
   * Sent before the service's history COMMIT of this revision: the host admits and prepares it,
   * but commits no shape, publishes nothing and replies only after a `durable` line for this
   * generation; an `abandon` line refuses the successor.
   */
  readonly awaitDurable?: true;
};

function ownUserAssertion(value: unknown): UserAssertionVerification {
  const row = exactRecord(value, ["publicKey", "audience"], "project-service host user assertion");
  if (typeof row.publicKey !== "string" || typeof row.audience !== "string") {
    throw new TypeError("project-service host user assertion is invalid");
  }
  return Object.freeze({ publicKey: row.publicKey, audience: row.audience });
}

function ownBootEnvelope(value: unknown): ProjectServiceHostBootEnvelopeV3 {
  const row = exactRecord(
    value,
    [
      "revision",
      "hostStaticIdentity",
      "runtimePackageMaterialIdentity",
      "token",
      "host",
      "port",
      "generation",
      "versionId",
      "manifestDigest",
      "productionHostBootEnvelope",
      "artifactBase64",
      "runtimeManifest",
    ],
    "project-service host boot envelope",
    [
      "database",
      "pglite",
      "sqlite",
      "priorArtifact",
      "enableUiPlanBinding",
      "serverSuccessorBase64",
      "childCheckpoints",
      "userAssertion",
    ],
  );
  if (
    row.revision !== 3 ||
    (row.childCheckpoints !== undefined && row.childCheckpoints !== true) ||
    typeof row.artifactBase64 !== "string" ||
    row.artifactBase64.length === 0 ||
    (row.serverSuccessorBase64 !== undefined &&
      (typeof row.serverSuccessorBase64 !== "string" || row.serverSuccessorBase64.length === 0))
  ) {
    throw new TypeError("project-service host boot envelope identity is invalid");
  }
  const priorArtifact =
    row.priorArtifact === undefined
      ? undefined
      : exactRecord(
          row.priorArtifact,
          ["contentBase64", "digest", "piecesBase64"],
          "prior artifact",
        );
  const priorPieces = priorArtifact?.piecesBase64;
  if (
    priorArtifact !== undefined &&
    (typeof priorArtifact.contentBase64 !== "string" ||
      typeof priorArtifact.digest !== "string" ||
      priorPieces === null ||
      typeof priorPieces !== "object" ||
      Array.isArray(priorPieces) ||
      Object.values(priorPieces as object).some((piece) => typeof piece !== "string"))
  ) {
    throw new TypeError("project-service host prior artifact is invalid");
  }
  return Object.freeze({
    ...ownHostIdentity(row),
    revision: 3,
    runtimeManifest: row.runtimeManifest,
    productionHostBootEnvelope:
      row.productionHostBootEnvelope as SignedProductionHostBootEnvelopeV4,
    artifactBase64: row.artifactBase64,
    ...(row.userAssertion === undefined
      ? {}
      : { userAssertion: ownUserAssertion(row.userAssertion) }),
    ...(row.childCheckpoints === true ? { childCheckpoints: true as const } : {}),
    ...(row.serverSuccessorBase64 === undefined
      ? {}
      : { serverSuccessorBase64: row.serverSuccessorBase64 as string }),
    ...(priorArtifact === undefined
      ? {}
      : {
          priorArtifact: Object.freeze({
            contentBase64: priorArtifact.contentBase64 as string,
            digest: priorArtifact.digest as string,
            piecesBase64: Object.freeze({ ...(priorPieces as Record<string, string>) }),
          }),
        }),
  });
}

function ownSuccessor(value: unknown): ProjectServiceHostSuccessorV1 {
  const row = exactRecord(
    value,
    [
      "revision",
      "hostStaticIdentity",
      "runtimePackageMaterialIdentity",
      "token",
      "host",
      "port",
      "generation",
      "versionId",
      "manifestDigest",
      "activation",
      "artifact",
    ],
    "project-service host successor",
    ["database", "pglite", "sqlite", "enableUiPlanBinding", "serverSuccessorJson", "awaitDurable"],
  );
  if (
    row.revision !== 2 ||
    (row.awaitDurable !== undefined && row.awaitDurable !== true) ||
    typeof row.artifact !== "object" ||
    row.artifact === null ||
    (row.serverSuccessorJson !== undefined &&
      (typeof row.serverSuccessorJson !== "string" || row.serverSuccessorJson.length === 0))
  ) {
    throw new TypeError("project-service host successor identity is invalid");
  }
  return Object.freeze({
    ...ownHostIdentity(row),
    revision: 2,
    activation: row.activation as ProductionHostChannelSuccessorV1,
    artifact: row.artifact,
    ...(row.serverSuccessorJson === undefined
      ? {}
      : { serverSuccessorJson: row.serverSuccessorJson as string }),
    ...(row.awaitDurable === true ? { awaitDurable: true as const } : {}),
  });
}

/** The envelope's server successor bytes, bound once to the signed publication. */
function serverSuccessorOf(
  envelope: ProjectServiceHostBootEnvelopeV3,
  publication: Parameters<typeof verifyServerSuccessorDigest>[0],
): Uint8Array | undefined {
  const bytes =
    envelope.serverSuccessorBase64 === undefined
      ? undefined
      : Buffer.from(envelope.serverSuccessorBase64, "base64");
  if (bytes !== undefined && bytes.toString("base64") !== envelope.serverSuccessorBase64) {
    throw new TypeError("project-service server successor is not canonical base64");
  }
  verifyServerSuccessorDigest(publication, bytes);
  return bytes;
}

/**
 * The interpreted server record `recordId` of an early or preview candidate, from its line's server
 * successor message (`serverSuccessorJson`, binding `release`): the record and the units it
 * carries. The issuer omits the units of its basis, the live image's record; the host's hold of the
 * record refuses KST_HISTORY_INTEGRITY_FAILED `missing-closure` for an omitted unit it does not hold.
 */
function candidateServerRecord(
  recordId: string,
  serverSuccessorJson: string | undefined,
): Pick<ReturnType<typeof parseCandidateServerSuccessor>, "record" | "units"> & {
  readonly id: ReturnType<typeof parseCandidateServerSuccessor>["recordId"];
} {
  if (serverSuccessorJson === undefined) throw new InterpretedClosureMissingError(recordId, null);
  const parsed = parseCandidateServerSuccessor(Buffer.from(serverSuccessorJson, "utf8"));
  if (parsed.recordId !== recordId)
    throw new TypeError(`the line's server record ${parsed.recordId} is not ${recordId}`);
  return Object.freeze({ id: parsed.recordId, record: parsed.record, units: parsed.units });
}

/**
 * The content this host holds, received in its lines. Each activation candidate holds its content
 * under its signed ReleaseImageId while pending and, once admitted, until the host retires that
 * image; an early or preview candidate under its own key until it ends.
 */
const hostContent = new HostContent();

/** How long a ready host waits with no activation line before its idle warm work. */
const HOST_WARM_QUIET_MS = 100;

/**
 * Resolves once the event loop has run the I/O callbacks pending now. This thread pumps every
 * frame of the database port and forwards every read, so a long synchronous step queues them:
 * a candidate's intake yields here between its steps. A line arrives in the poll phase, and an
 * immediate set there runs in the same turn's check phase, before any further I/O; one set from
 * that immediate runs only after the next poll phase.
 */
const pumpPendingFrames = (): Promise<void> =>
  new Promise((resolve) => setImmediate(() => setImmediate(resolve)));

/**
 * Decode the file-delivered artifact. The decoder binds the wire bytes to the signed
 * `artifactDigest` by content id before treating the artifact as the issuer's signed
 * data: it counts as preview-admitted, and host admission does not re-derive its operation rows.
 */
function artifactOf(
  envelope: ProjectServiceHostBootEnvelopeV3,
  tenantId: string,
  expectedDigest: string,
  revision: string,
): VersionArtifact {
  const bytes = workTimed("project-service.deploy-envelope-base64-decode", () =>
    Buffer.from(envelope.artifactBase64, "base64"),
  );
  workCount("project-service.deploy-envelope-base64-decode.bytes", bytes.length);
  const artifact = decodeSignedProductionDeployArtifact(
    bytes,
    expectedDigest,
    hostContent,
    revision,
  );
  if (artifact.v !== envelope.versionId || artifact.tenantId !== tenantId) {
    throw new TypeError("project-service deploy artifact identity mismatch");
  }
  return artifact;
}

export interface ProjectServiceHostChildComposition {
  /** The child ends of `PROJECT_SERVICE_HOST_CHILD_CHANNELS`. */
  readonly channels: ChildChannels;
  readonly processIdentity?: ProcessIdentity;
  /**
   * Reports a lifecycle checkpoint and waits for the parent's acknowledgement. Called only when
   * the boot envelope sets `childCheckpoints`.
   */
  readonly checkpoint?: (
    point: ProjectServiceHostChildCheckpoint,
    envelope: ProjectServiceHostBootEnvelopeV3 | ProjectServiceHostSuccessorV1,
  ) => Promise<void>;
  readonly openApplicationDatabase?: (
    envelope: ProjectServiceHostBootEnvelopeV3,
    tenantId: string,
    activationInput: ActivationInput,
  ) => Promise<
    | Readonly<{
        port?: DatabasePort;
        close: () => Promise<void>;
        priorEntities?: readonly EntityStatement[];
        anonymousPerimeter?: NonNullable<ProductionHostConfig["anonymousPerimeter"]>;
        operationJournalDatabase?: DatabasePort;
        storageDatabase?: ProductionHostConfig["storageDatabase"];
        storageReadClient?: ProductionHostConfig["storageReadClient"];
        databaseEngine?: "sqlite";
      }>
    | undefined
  >;
  /**
   * Opens the database a host launched without one attaches (`database-attach`): the SQLite file
   * lazily, so nothing is created before a write, or the running PGlite worker. Absent: every
   * attach is refused.
   */
  readonly attachApplicationDatabase?: (
    binding: ProjectServiceHostChildDatabaseBinding,
    envelope: ProjectServiceHostBootEnvelopeV3,
    tenantId: string,
  ) => Promise<ProjectServiceHostChildAttachedDatabase>;
}

/** The database a host launched without one attaches, as a `database-attach` line names it. */
export type ProjectServiceHostChildDatabaseBinding =
  | Readonly<{ sqlite: NonNullable<ProjectServiceHostBootEnvelopeV3["sqlite"]>; pglite?: never }>
  | Readonly<{ pglite: NonNullable<ProjectServiceHostBootEnvelopeV3["pglite"]>; sqlite?: never }>;

/** What an attach opened (`ProjectServiceHostChildComposition.attachApplicationDatabase`). */
export type ProjectServiceHostChildAttachedDatabase = Readonly<{
  port: DatabasePort;
  close: () => Promise<void>;
  anonymousPerimeter: NonNullable<ProductionHostConfig["anonymousPerimeter"]>;
  operationJournalDatabase: DatabasePort;
  storageDatabase: NonNullable<ProductionHostConfig["storageDatabase"]>;
  storageReadClient: NonNullable<ProductionHostConfig["storageReadClient"]>;
  databaseEngine?: "sqlite";
}>;

export type ProjectServiceHostChildCheckpoint =
  | "database-open-before"
  | "database-open-after"
  | "shape-activation-insert-before"
  | "shape-activation-insert-conflict"
  | "shape-listen-ready"
  | "process-manifest-before"
  | "process-manifest-after"
  | "successor-host-activated"
  | "successor-reply-before"
  | "early-discard-before";

/** A successor line with the early lines received before it, which it waits for before adoption. */
interface SuccessorLine {
  readonly line: string;
  readonly earlyBefore: Promise<void>;
  /** The content key of the last early line before it, which it releases once its line is held. */
  readonly earlyContent: string | undefined;
}

/**
 * Successor lines in arrival order, read by the activation loop one at a time. A line has settled
 * once the loop asks for the next one or stops.
 */
function activationLineQueue(): AsyncIterable<SuccessorLine> & {
  push(line: SuccessorLine): void;
  end(): void;
  /** Lines pushed so far. */
  pushed(): number;
  /** Lines settled so far; they settle in push order. */
  settled(): number;
  /** Settles once every line pushed so far has settled. */
  drained(): Promise<void>;
} {
  const lines: { readonly line: SuccessorLine; readonly settle: () => void }[] = [];
  let ended = false;
  /** The loop stopped: no line is read again, so every line settles at once. */
  let stopped = false;
  let wake: (() => void) | undefined;
  let pushed = 0;
  let settled = 0;
  let drained: Promise<void> = Promise.resolve();
  const signal = (): void => {
    const waiting = wake;
    wake = undefined;
    waiting?.();
  };
  return {
    push(line: SuccessorLine): void {
      let settle!: () => void;
      drained = new Promise<void>((resolve) => {
        settle = () => {
          settled += 1;
          resolve();
        };
      });
      pushed += 1;
      if (stopped) settle();
      else lines.push({ line, settle });
      signal();
    },
    end(): void {
      ended = true;
      signal();
    },
    pushed: () => pushed,
    settled: () => settled,
    drained: () => drained,
    async *[Symbol.asyncIterator]() {
      try {
        for (;;) {
          const next = lines.shift();
          if (next !== undefined) {
            try {
              yield next.line;
            } finally {
              // The loop asked for the next line, or stopped on a throw.
              next.settle();
            }
            continue;
          }
          if (ended) return;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      } finally {
        // Nothing waits forever on a line the loop will never read.
        stopped = true;
        for (const left of lines.splice(0)) left.settle();
      }
    },
  };
}

/** A hold before the host saw the preview, as `ServerHost.applyPreview` holds one. */
function previewHeldBeforeHost(
  reason: "activation-pending" | "executor",
  message: string,
  detail?: string,
): ServerPreviewHeld {
  workCount(`server-host.preview.refused.${reason}`);
  return new ServerPreviewHeld(reason, message, detail);
}

/** A `database-attach` command line's identity and binding; a malformed one throws. */
function databaseAttachOf(message: Readonly<Record<string, unknown>>): Readonly<{
  hostStaticIdentity: string;
  binding: ProjectServiceHostChildDatabaseBinding;
}> {
  const row = exactRecord(
    message,
    ["revision", "kind", "hostStaticIdentity"],
    "project-service database attach",
    ["sqlite", "pglite"],
  );
  if (
    typeof row.hostStaticIdentity !== "string" ||
    !/^b3:[0-9a-f]{32}$/u.test(row.hostStaticIdentity) ||
    (row.sqlite === undefined) === (row.pglite === undefined)
  )
    throw new TypeError("project-service database attach is invalid");
  return Object.freeze({
    hostStaticIdentity: row.hostStaticIdentity,
    binding: Object.freeze(
      row.sqlite !== undefined
        ? { sqlite: ownSqliteBinding(row.sqlite) }
        : { pglite: ownPgliteBinding(row.pglite) },
    ),
  });
}

/** A `preview-apply` or `preview-abort` command line, or undefined for any other line. */
function previewCommandOf(message: Readonly<Record<string, unknown>>):
  | Readonly<{
      kind: "preview-apply";
      binding: ProjectServiceHostChildPreviewBinding;
      artifactPins?: ArtifactPins;
      artifact: unknown;
      serverSuccessorJson?: string;
      shape: ProjectServiceHostChildPreviewShape;
    }>
  | Readonly<{ kind: "preview-abort"; epoch: string }>
  | Readonly<{ kind: "malformed"; epoch: string }>
  | undefined {
  const { kind, epoch } = message;
  if (kind !== "preview-apply" && kind !== "preview-abort") return undefined;
  if (
    typeof epoch !== "string" ||
    epoch.length === 0 ||
    epoch.length > PROJECT_SERVICE_HOST_CHILD_PREVIEW_EPOCH_LIMIT
  )
    return undefined;
  if (kind === "preview-abort") {
    return Object.keys(message).length === 3
      ? Object.freeze({ kind, epoch })
      : Object.freeze({ kind: "malformed", epoch });
  }
  const basis = message.basis as Readonly<Record<string, unknown>> | null | undefined;
  // The candidate's operation pins, as a successor carries its activation's; null without rows.
  const pins = message.artifactPins as Readonly<Record<string, unknown>> | null | undefined;
  const shape = previewShapeOf(message.shape);
  const serverSuccessorJson = message.serverSuccessorJson;
  return Object.keys(message).length === (serverSuccessorJson === undefined ? 8 : 9) &&
    (serverSuccessorJson === undefined || typeof serverSuccessorJson === "string") &&
    shape !== undefined &&
    typeof message.callId === "string" &&
    (pins === null ||
      (typeof pins === "object" &&
        Object.keys(pins).length === 2 &&
        typeof pins.programId === "string" &&
        typeof pins.activationId === "string")) &&
    typeof basis === "object" &&
    basis !== null &&
    Object.keys(basis).length === 2 &&
    (typeof basis.recordId === "string" || basis.recordId === null) &&
    typeof basis.releaseImageId === "string" &&
    typeof message.artifact === "object" &&
    message.artifact !== null
    ? Object.freeze({
        kind,
        binding: Object.freeze({
          epoch,
          callId: message.callId,
          basis: Object.freeze({ recordId: basis.recordId, releaseImageId: basis.releaseImageId }),
        }),
        ...(pins === null
          ? {}
          : {
              artifactPins: Object.freeze({
                programId: pins!.programId as string,
                activationId: pins!.activationId as string,
              }),
            }),
        artifact: message.artifact,
        ...(serverSuccessorJson === undefined
          ? {}
          : { serverSuccessorJson: serverSuccessorJson as string }),
        shape,
      })
    : Object.freeze({ kind: "malformed", epoch });
}

/** A `preview-apply` line's `shape`: two lists, each empty or owned as activation owns it. */
function previewShapeOf(value: unknown): ProjectServiceHostChildPreviewShape | undefined {
  const shape = value as Readonly<Record<string, unknown>> | null | undefined;
  if (
    typeof shape !== "object" ||
    shape === null ||
    Object.keys(shape).length !== 2 ||
    !Array.isArray(shape.renames) ||
    !Array.isArray(shape.rowRules)
  )
    return undefined;
  try {
    return Object.freeze({
      renames: shape.renames.length === 0 ? Object.freeze([]) : ownShapeRenames(shape.renames),
      rowRules: shape.rowRules.length === 0 ? Object.freeze([]) : ownShapeRowRules(shape.rowRules),
    });
  } catch {
    return undefined;
  }
}

/**
 * Create-once record write. The bytes are synced under a temporary name and atomically published,
 * so a reader sees the record absent or complete, never empty.
 */
async function writeDurableRecord(path: string, value: unknown): Promise<void> {
  const directory = await openArtifactDirectory(dirname(path));
  try {
    const temporaryName = `.${basename(path)}.${process.pid}.${globalThis.crypto.randomUUID()}.tmp`;
    const temporary = nodeOwnedDirectory.pathWithin(directory, temporaryName);
    const file = await nodeOwnedDirectory.open(
      directory,
      temporaryName,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    let publication: "linked" | "moved" | undefined;
    try {
      try {
        await file.writeFile(`${JSON.stringify(value)}\n`);
        await file.sync();
      } finally {
        await file.close();
      }
      publication = await nodeOwnedDirectory.publishNoReplace(
        directory,
        temporaryName,
        basename(path),
      );
    } finally {
      if (publication !== "moved") await unlink(temporary);
    }
    await directory.sync();
  } finally {
    await directory.close();
  }
}

/** Required version identity consumed by main when the host launches. */
async function writeLaunchPublicationIdentity(
  artifactRoot: string,
  tenantId: string,
  versionId: string,
  publication: unknown,
): Promise<void> {
  const versionRoot = join(artifactRoot, tenantId, versionId);
  await (await openArtifactDirectory(versionRoot, true)).close();
  const publicationRecord = Object.freeze({ revision: 4, versionId, ...(publication as object) });
  try {
    await writeDurableRecord(join(versionRoot, "publication.json"), publicationRecord);
  } catch (error) {
    if (
      typeof error !== "object" ||
      error === null ||
      (error as { readonly code?: unknown }).code !== "EEXIST"
    ) {
      throw error;
    }
    const existing = JSON.parse(
      await readArtifactRegularFile(join(versionRoot, "publication.json"), "utf8"),
    ) as { readonly versionId?: unknown };
    if (existing.versionId !== versionId) {
      throw new TypeError("version-local publication identity names a different version");
    }
  }
}

interface RuntimeSuccessorCommandV2 {
  readonly revision: 2;
  readonly successor: ProjectServiceHostSuccessorV1;
}

function ownRuntimeSuccessorCommand(value: unknown): RuntimeSuccessorCommandV2 {
  const row = exactRecord(value, ["revision", "successor"], "runtime successor command");
  if (row.revision !== 2) {
    throw new TypeError("runtime successor command is invalid");
  }
  return Object.freeze({ revision: 2, successor: ownSuccessor(row.successor) });
}

export async function runProjectServiceHostChild(
  argv: readonly string[],
  composition: ProjectServiceHostChildComposition,
): Promise<void> {
  const processIdentity = composition.processIdentity ?? nodeProcessIdentity;
  const launchedProcessId = processIdentity.self()?.processId;
  if (launchedProcessId === undefined)
    throw new TypeError("project-service child process identity is malformed");
  const [marker, payloadPath, pidPath, token, manifestDigest, versionId, generationText] = argv;
  if (marker !== "--project-service-child" || payloadPath === undefined || pidPath === undefined) {
    throw new TypeError("project-service child arguments are invalid");
  }
  const envelope = ownBootEnvelope(
    JSON.parse(await readArtifactRegularFile(payloadPath, "utf8")) as unknown,
  );
  if (
    envelope.token !== token ||
    envelope.manifestDigest !== manifestDigest ||
    envelope.versionId !== versionId ||
    envelope.generation !== Number(generationText)
  ) {
    throw new TypeError("project-service child arguments differ from the boot envelope");
  }
  // Without an observing parent the child never blocks on it: the parent's thread may be busy
  // with recovery, and every wait would delay serving.
  const checkpoint = envelope.childCheckpoints === true ? composition.checkpoint : undefined;
  const verificationCredential = readProjectServiceHostChildCredential(
    composition.channels,
    "credential",
  );
  if (
    verificationCredential.length > 2_048 ||
    !verificationCredential.endsWith("\n") ||
    verificationCredential.slice(0, -1).includes("\n")
  ) {
    throw new TypeError("project-service child verification credential is invalid");
  }
  const verificationKey = verificationCredential.slice(0, -1);
  const productionHostBootProof = verifyProductionHostBootEnvelope(
    envelope.productionHostBootEnvelope,
    verificationKey,
  );
  const verifiedBoot = productionHostBootFromProof(productionHostBootProof);
  if (
    verifiedBoot.launch.token !== envelope.token ||
    verifiedBoot.launch.generation !== envelope.generation ||
    verifiedBoot.launch.manifestDigest !== envelope.manifestDigest
  ) {
    throw new TypeError("project-service child launch identity differs from authenticated boot");
  }
  if (verifiedBoot.publication.artifactDigest === undefined)
    throw new TypeError("file boot has no artifact digest");
  const artifact = artifactOf(
    envelope,
    verifiedBoot.activationInput.tenantId,
    verifiedBoot.publication.artifactDigest,
    verifiedBoot.publication.releaseImageId,
  );
  const bootServerSuccessor = serverSuccessorOf(envelope, verifiedBoot.publication);
  const entities = artifact.entities ?? [];
  const projectShapeActivationInput = requireProductionActivationInputForArtifact(
    "project-session",
    envelope.versionId,
    verifiedBoot.activationInput,
    entities,
  );
  // Host-owned artifacts outlive any one publication candidate directory.
  // The authenticated process token is the host-static namespace.
  const artifactRoot = join(dirname(dirname(payloadPath)), `.host-${envelope.token}`, "artifacts");
  // Nothing reads this root after the process ends: the lifecycle removes it on stop, and the
  // next start publishes again under a new token. Its images are not fsynced.
  const store = new FsArtifactStore(artifactRoot, { durable: false });
  const publishedReleaseImageId = await store.publish(artifact);
  if (publishedReleaseImageId !== verifiedBoot.publication.releaseImageId) {
    throw productionHostBootFault(
      "release-image-mismatch",
      `local child published ReleaseImage ${publishedReleaseImageId} differs from authenticated ${verifiedBoot.publication.releaseImageId}`,
    );
  }
  await writeLaunchPublicationIdentity(
    artifactRoot,
    projectShapeActivationInput.tenantId,
    envelope.versionId,
    verifiedBoot.publication,
  );
  await store.setActive(projectShapeActivationInput.tenantId, envelope.versionId);
  let activeArtifact = artifact;
  const entitiesByVersion = new Map<string, readonly EntityStatement[]>([
    [artifact.v, artifact.entities ?? []],
  ]);
  let databasePassword: string | undefined;
  if (envelope.database !== undefined) {
    const credential = readProjectServiceHostChildCredential(
      composition.channels,
      "database-credential",
    );
    if (!/^[0-9a-f]{64}\n$/u.test(credential)) {
      throw new TypeError("project-service managed database credential is invalid");
    }
    databasePassword = credential.slice(0, -1);
  } else if (envelope.pglite !== undefined) {
    // The parent may launch this host while the PGlite worker starts. It ends this channel with
    // the launch token once the worker is ready; nothing opens the database before that.
    const admission = readProjectServiceHostChildCredential(
      composition.channels,
      "database-credential",
    );
    if (admission !== `${envelope.token}\n`) {
      throw new TypeError("project-service PGlite database was not admitted");
    }
  }
  await checkpoint?.("database-open-before", envelope);
  const applicationDatabase = await composition.openApplicationDatabase?.(
    envelope,
    projectShapeActivationInput.tenantId,
    projectShapeActivationInput,
  );
  try {
    await checkpoint?.("database-open-after", envelope);
  } catch (error) {
    await applicationDatabase?.close().catch(() => {});
    throw error;
  }
  let started;
  try {
    started = await main(
      {
        tenantId: projectShapeActivationInput.tenantId,
        artifactRoot,
        processScopedArtifactRoot: true,
        justPublishedImage: Object.freeze({ artifact, releaseImageId: publishedReleaseImageId }),
        ...(bootServerSuccessor === undefined
          ? {}
          : { justPublishedServerSuccessor: bootServerSuccessor }),
        port: envelope.port,
        bindAddress: envelope.host,
        pg:
          envelope.database === undefined
            ? { host: "127.0.0.1", port: 1, user: "absent", password: "absent", database: "absent" }
            : {
                host: envelope.database.host,
                port: envelope.database.port,
                user: envelope.database.user,
                password: databasePassword!,
                database: envelope.database.database,
              },
        authToken: envelope.token,
        runtimePackageMaterialIdentity: envelope.runtimePackageMaterialIdentity,
        ...(envelope.userAssertion === undefined
          ? {}
          : {
              userAssertion: (await import("./user-assertion.js")).createUserAssertionVerifier(
                envelope.userAssertion,
              ),
            }),
        ...(envelope.enableUiPlanBinding === true ? { enableUiPlanBinding: true } : {}),
        budgets: {
          allocPerRequest: 4_000_000,
          residueDeadlineMs: 5_000,
        },
        // Storage lives in the project database. A project without one has stored nothing yet;
        // its first collection or server function starts the database before that revision serves.
        ...(applicationDatabase === undefined && envelope.database === undefined
          ? { storageUnprovisioned: true as const }
          : await localStorageConfiguration(process.cwd())),
        ...(applicationDatabase?.storageDatabase === undefined
          ? {}
          : {
              storageDatabase: applicationDatabase.storageDatabase,
              storageReadClient: applicationDatabase.storageReadClient,
            }),
        ...(applicationDatabase?.port === undefined
          ? {}
          : { applicationDatabasePort: applicationDatabase.port }),
        ...(applicationDatabase?.databaseEngine === undefined
          ? {}
          : { databaseEngine: applicationDatabase.databaseEngine }),
        ...(envelope.database === undefined && applicationDatabase === undefined
          ? { projectServiceSourceOnly: true as const }
          : {}),
        ...(applicationDatabase?.anonymousPerimeter === undefined
          ? {}
          : {
              anonymousPerimeter: applicationDatabase.anonymousPerimeter,
              anonymousPerimeterRecordSink: () => undefined,
            }),
        ...(applicationDatabase?.operationJournalDatabase === undefined
          ? {}
          : { operationJournalDatabase: applicationDatabase.operationJournalDatabase }),
        projectShapeActivationProof: productionHostBootProof,
        ...(checkpoint === undefined
          ? {}
          : {
              projectShapeActivationWriteCheckpoint: (stage) =>
                checkpoint(`shape-activation-${stage}`, envelope),
            }),
        // An empty prior roster is verified material, not an absent predecessor.
        ...(applicationDatabase?.priorEntities === undefined
          ? {}
          : { projectShapePriorEntities: applicationDatabase.priorEntities }),
      },
      {
        processIdentity,
        reportHandlerFailure: (failure) =>
          writeProjectServiceHostChildHandlerFailure(composition.channels, failure),
      },
    );
    await checkpoint?.("shape-listen-ready", envelope);
  } catch (error) {
    await applicationDatabase?.close().catch(() => {});
    throw error;
  }
  try {
    await checkpoint?.("process-manifest-before", envelope);
    await writeDurableRecord(pidPath, {
      revision: 1,
      token: envelope.token,
      processId: launchedProcessId,
    });
    await checkpoint?.("process-manifest-after", envelope);
    const readiness = Object.freeze({
      revision: 2 as const,
      token: envelope.token,
      processId: launchedProcessId,
      generation: envelope.generation,
      manifestDigest: envelope.manifestDigest,
      versionId: envelope.versionId,
      activationDigest: verifiedBoot.activationDigest,
    });
    await writeDurableRecord(join(dirname(pidPath), "readiness.json"), readiness);
    writeProjectServiceHostChildReadiness(composition.channels, readiness);
  } catch (error) {
    await started.shutdown().catch(() => {});
    await applicationDatabase?.close().catch(() => {});
    throw error;
  }
  // Idle warm work: the shape planner a successor's first shape transition loads (drizzle-kit,
  // about 40 ms). It starts once the host has been ready for `HOST_WARM_QUIET_MS` with no
  // activation line; a line before that runs first and loads the planner itself if it needs it.
  let activationLineSeen = false;
  const warmPort = applicationDatabase?.port;
  if (warmPort !== undefined) {
    setTimeout(() => {
      if (activationLineSeen || closing) return;
      void warmProductionShapePlanner(warmPort).catch(() => undefined);
    }, HOST_WARM_QUIET_MS).unref();
  }
  // Images the host holds live (current or draining); their deploy content stays retained.
  const liveImages = new Set<string>([verifiedBoot.publication.releaseImageId]);
  started.host.operationServingAuthority().onRetire((_version, releaseImageId) => {
    liveImages.delete(releaseImageId);
    hostContent.retire(releaseImageId);
  });
  /** The database this host attached (`database-attach`), when it was launched without one. */
  let attachedDatabase:
    | Readonly<{
        hostStaticIdentity: string;
        binding: ProjectServiceHostChildDatabaseBinding;
        database: ProjectServiceHostChildAttachedDatabase;
      }>
    | undefined;
  let closing = false;
  /**
   * The port an attach opened, until the shape planner and Kit the first save's shape commit would
   * load (on SQLite 20-70 ms of this thread) start loading. The early line the service writes
   * after the attach (a preview's apply or an early preparation) replies first, so it does not
   * wait behind them; a successor line before it loads them itself if it needs them. A failed
   * load changes nothing: the commit loads them again.
   */
  let kitWarmPort: DatabasePort | undefined;
  /**
   * Shuts the host down, closes the application database, then ends the process through `end`.
   * With `boundMs`, `end` also runs once that time has passed, whatever the shutdown has reached.
   */
  const close = (end: (code: number) => void, boundMs?: number): void => {
    if (closing) return;
    closing = true;
    if (boundMs !== undefined) setTimeout(() => end(1), boundMs);
    void started
      .shutdown()
      .then(
        () => 0,
        () => 1,
      )
      .then(async (code) => {
        await applicationDatabase?.close().catch(() => {});
        await attachedDatabase?.database.close().catch(() => {});
        end(code);
      });
  };
  // A stopped serving state serves no version and admits no successor, so the host ends its
  // process: the service finds it absent and starts a fresh host for the accepted revision.
  // `process.exit` cannot end it. Node waits for the pending reads of the activation-command and
  // lifeline channels, which last until the parent closes them, and no parent knows of a disposal
  // that failed after a request drained. The host kills itself once its shutdown has settled. A
  // shutdown that hangs would leave nothing to end it, so the kill also comes after the time
  // in-flight requests get to drain plus as long again for the rest of the disposal.
  const endStoppedHost = (): void =>
    close(() => {
      process.kill(process.pid, "SIGKILL");
    }, 2 * SHUTDOWN_DRAIN_MS);
  let servingStopped = false;
  let servingStopFault: unknown;
  let activating = false;
  started.host.onServingStopped((fault) => {
    servingStopped = true;
    servingStopFault = fault;
    // A successor being activated gets its reply first.
    if (!activating) endStoppedHost();
  });
  let activeEnvelope: ProjectServiceHostBootEnvelopeV3 | ProjectServiceHostSuccessorV1 = envelope;
  // ── Early preparation ──
  // One slot holds the candidate the service sent as `prepare-candidate` before its activation was
  // proved: its decoded artifact, image id, admission and early generation. The activation of
  // exactly that image adopts it; anything else discards it. A slot never decides an outcome.
  // The content an early line names is held under its own key, whatever becomes of its slot, until
  // the next early or discard line, or until the next successor line holds its own content: that
  // successor's line may rely on it.
  interface EarlySlot {
    readonly artifact: VersionArtifact;
    readonly releaseImageId: Awaited<ReturnType<typeof releaseImageIdOfArtifact>>;
    readonly prepared: EarlyHostPreparationV1;
  }
  let earlySlot: EarlySlot | undefined;
  let earlyTail: Promise<void> = Promise.resolve();
  let earlyOrdinal = 0;
  /** The last early line's content key no successor line has claimed yet. */
  let unclaimedEarlyContent: string | undefined;
  const discardEarlySlot = async (slot: EarlySlot, reason: string): Promise<void> => {
    workCount(`server-host.early.slot.discarded.${reason}`);
    await checkpoint?.("early-discard-before", activeEnvelope);
    await slot.prepared.discard(reason);
  };
  const takeEarlySlot = (): EarlySlot | undefined => {
    const slot = earlySlot;
    earlySlot = undefined;
    return slot;
  };
  /** A candidate line's artifact, its host content retained under `contentKey`, and image id. */
  const decodeCandidate = async (message: { readonly artifact: unknown }, contentKey: string) => {
    const artifact = decodeIssuerProductionDeployArtifact(
      message.artifact,
      hostContent,
      contentKey,
    );
    // The decode and the image id each run to their end without yielding; the database frames
    // and reads this thread pumps go between them and before the candidate's admission.
    await pumpPendingFrames();
    const releaseImageId = await releaseImageIdOfArtifact(artifact);
    await pumpPendingFrames();
    return { artifact, releaseImageId };
  };
  const prepareEarlyCandidate = async (
    message: {
      readonly artifact: unknown;
      readonly serverSuccessorJson?: string;
    },
    contentKey: string,
    superseded: string | undefined,
  ): Promise<void> => {
    const previous = takeEarlySlot();
    // A failed discard neither keeps the superseded content nor stops this line's intake: the
    // successor after it relies on this line's content.
    try {
      if (previous !== undefined) await discardEarlySlot(previous, "superseded");
    } catch {
      workCount("server-host.early.slot.discard-failed");
    } finally {
      if (superseded !== undefined) hostContent.release(superseded);
    }
    if (servingStopped || closing) return;
    try {
      const { artifact, releaseImageId } = await decodeCandidate(message, contentKey);
      // The decode yielded: the host may have stopped or begun closing meanwhile.
      if (servingStopped || closing) return;
      // An image already live activates as a reuse (or a retry, which admits nothing): only its
      // admission is prepared. Otherwise an interpreted record comes from the line's server
      // successor message; the activation's own successor message still admits it. Each takes its
      // own pins, as its activation's successor carries them; adoption compares the two.
      const prepared = liveImages.has(releaseImageId)
        ? await started.host.prepareEarlyAdmission(
            Object.freeze({ artifact, releaseImageId }),
            operationPinsOf(artifact),
          )
        : await started.host.prepareEarly(
            Object.freeze({ artifact, releaseImageId }),
            operationPinsOf(artifact),
            artifact.serverRecordId === undefined
              ? undefined
              : candidateServerRecord(artifact.serverRecordId, message.serverSuccessorJson),
          );
      earlySlot = Object.freeze({
        artifact,
        releaseImageId,
        prepared,
      });
      workCount("server-host.early.slot.prepared");
    } catch (error) {
      const code = (error as { readonly code?: unknown } | null)?.code;
      workCount(
        `server-host.early.slot.discarded.failed.${
          typeof code === "string" && code !== ""
            ? code
            : error instanceof Error
              ? error.name
              : "unknown"
        }`,
      );
    }
  };
  // ── Previews ──
  // The service applies one unsaved candidate as a provisional update (`ServerHost.applyPreview`)
  // and aborts it. Preview lines run on `earlyTail` in their order, so a successor received after
  // one decides against its outcome. The applied preview's deploy content stays retained until it
  // ends: an abort's answer, an end the host reports, or an activation that committed it (the host
  // no longer names its epoch).
  const successorLines = activationLineQueue();
  // ── Durable gates ──
  // A successor sent with `awaitDurable` waits for the service's `durable` or `abandon` line of its
  // generation (`{"revision":1,"kind":"durable","generation":N}`), which may arrive before or
  // after this loop reaches the successor. A gate settles once; the end of the command channel
  // abandons every open one, since no service is left to make the revision durable.
  type DurableGate = {
    readonly settled: Promise<void>;
    readonly settle: (durable: boolean) => void;
  };
  const durableGates = new Map<number, DurableGate>();
  let commandsEnded = false;
  const durableGate = (generation: number): DurableGate => {
    const existing = durableGates.get(generation);
    if (existing !== undefined) return existing;
    let settle!: (durable: boolean) => void;
    const settled = new Promise<void>((resolve, reject) => {
      settle = (durable) =>
        durable
          ? resolve()
          : reject(new Error("the service abandoned this successor before its history commit"));
    });
    // A gate may be rejected before any step awaits it.
    settled.catch(() => undefined);
    const gate = Object.freeze({ settled, settle });
    durableGates.set(generation, gate);
    if (commandsEnded) settle(false);
    return gate;
  };
  let appliedPreview: { readonly epoch: string; readonly contentKey: string } | undefined;
  /** The last epoch applied, aborted again when the command channel ends (an idempotent abort). */
  let lastAppliedEpoch: string | undefined;
  let previewOrdinal = 0;
  const endAppliedPreview = (epoch?: string): void => {
    const applied = appliedPreview;
    if (applied === undefined || (epoch !== undefined && applied.epoch !== epoch)) return;
    appliedPreview = undefined;
    hostContent.release(applied.contentKey);
  };
  started.host.onPreviewEnded((epoch, reason) => {
    endAppliedPreview(epoch);
    writeProjectServiceHostChildPreviewEnded(composition.channels, epoch, reason);
  });
  /**
   * After an activation: a preview the host no longer names, whose end it did not report, was
   * committed by that activation. It ended there, and the service learns it as `activation`.
   */
  const reportPreviewEndedByActivation = (): void => {
    const applied = appliedPreview;
    if (applied === undefined || started.host.appliedPreviewEpoch() === applied.epoch) return;
    endAppliedPreview(applied.epoch);
    writeProjectServiceHostChildPreviewEnded(composition.channels, applied.epoch, "activation");
  };
  /**
   * `pushedBefore`: successor lines received before this one. One that has not settled is a
   * release activation pending, which a preview must not race (its decision reads the saved state).
   */
  const applyPreview = async (
    command: Extract<NonNullable<ReturnType<typeof previewCommandOf>>, { kind: "preview-apply" }>,
    pushedBefore: number,
  ): Promise<void> => {
    const contentKey = `preview:${++previewOrdinal}`;
    try {
      if (successorLines.settled() < pushedBefore)
        throw previewHeldBeforeHost("activation-pending", "a release activation is pending");
      const { artifact, releaseImageId } = await decodeCandidate(command, contentKey);
      if (artifact.serverRecordId === undefined)
        throw previewHeldBeforeHost(
          "executor",
          "the candidate has no interpreted server record",
          "no-interpreted-record",
        );
      const applied = await started.host.applyPreview(
        command.binding,
        Object.freeze({ artifact, releaseImageId }),
        candidateServerRecord(artifact.serverRecordId, command.serverSuccessorJson),
        // The candidate's pins, as its activation would supply them.
        command.artifactPins,
        command.shape,
      );
      if (applied === undefined || "reverted" in applied) {
        // The server already ran the candidate: nothing changed, nothing is retained. Or a
        // replace ended its epoch's preview and applied nothing.
        hostContent.release(contentKey);
        if (applied !== undefined) endAppliedPreview(command.binding.epoch);
        writeProjectServiceHostChildPreviewResult(
          composition.channels,
          command.binding.epoch,
          "apply",
          applied === undefined ? { unchanged: true } : { reverted: true },
        );
        return;
      }
      // A replace ended the epoch's previous preview.
      endAppliedPreview();
      appliedPreview = Object.freeze({ epoch: command.binding.epoch, contentKey });
      lastAppliedEpoch = command.binding.epoch;
      writeProjectServiceHostChildPreviewResult(
        composition.channels,
        command.binding.epoch,
        "apply",
      );
    } catch (error) {
      hostContent.release(contentKey);
      writeProjectServiceHostChildPreviewResult(
        composition.channels,
        command.binding.epoch,
        "apply",
        error instanceof ServerPreviewHeld
          ? { held: error.reason }
          : // The stopped host's own fault is a refusal; anything else failed.
            { error, refused: servingStopped && error === servingStopFault },
      );
    }
  };
  /** `activationsBefore`: settles once the successors received before this line have settled. */
  const abortPreview = async (epoch: string, activationsBefore: Promise<void>): Promise<void> => {
    // An activation that commits or aborts the preview decides before this abort runs.
    await activationsBefore;
    try {
      // Unknown, ended or committed epochs answer `aborted` and change nothing.
      await started.host.abortPreview(epoch);
      writeProjectServiceHostChildPreviewResult(composition.channels, epoch, "abort");
    } catch (error) {
      writeProjectServiceHostChildPreviewResult(composition.channels, epoch, "abort", {
        error,
        refused: false,
      });
    } finally {
      // The host ends the key whatever its abort answered.
      endAppliedPreview(epoch);
    }
  };
  // ── Database attach ──
  // A host launched without a database attaches one the first time the service needs it
  // (`database-attach`), once: the open and the storage configuration may fail and change nothing;
  // the swap itself is one synchronous step. Successors received before the line run first, on
  // the wiring they were sent for.
  const attachDatabase = async (
    message: Readonly<Record<string, unknown>>,
    activationsBefore: Promise<void>,
  ): Promise<void> => {
    await activationsBefore;
    let opened: ProjectServiceHostChildAttachedDatabase | undefined;
    try {
      const command = databaseAttachOf(message);
      if (attachedDatabase !== undefined) {
        // An attach of the attached database answers attached; there is no second database.
        if (
          attachedDatabase.hostStaticIdentity !== command.hostStaticIdentity ||
          JSON.stringify(attachedDatabase.binding) !== JSON.stringify(command.binding)
        )
          throw new TypeError("this host has attached another database");
        writeProjectServiceHostChildDatabaseAttached(composition.channels);
        return;
      }
      if (applicationDatabase !== undefined || envelope.database !== undefined)
        throw new TypeError("this host was launched with its database");
      if (composition.attachApplicationDatabase === undefined)
        throw new TypeError("this host attaches no database");
      if (servingStopped) throw servingStopFault;
      opened = await composition.attachApplicationDatabase(
        command.binding,
        envelope,
        projectShapeActivationInput.tenantId,
      );
      const storage = await localStorageConfiguration(process.cwd());
      started.attachDatabase({
        applicationDatabasePort: opened.port,
        operationJournalDatabase: opened.operationJournalDatabase,
        storageDatabase: opened.storageDatabase,
        storageReadClient: opened.storageReadClient,
        anonymousPerimeter: opened.anonymousPerimeter,
        storage,
        ...(opened.databaseEngine === undefined ? {} : { databaseEngine: opened.databaseEngine }),
      });
      attachedDatabase = Object.freeze({
        hostStaticIdentity: command.hostStaticIdentity,
        binding: command.binding,
        database: opened,
      });
      workCount("server-host.database-attached");
      writeProjectServiceHostChildDatabaseAttached(composition.channels);
      kitWarmPort = opened.port;
    } catch (error) {
      if (opened !== undefined && attachedDatabase?.database !== opened)
        await opened.close().catch(() => undefined);
      writeProjectServiceHostChildDatabaseAttached(composition.channels, error);
    }
  };
  // ── Environment apply ──
  // The service applies a saved project environment change to this live host
  // (`environment-apply`, `ServerHost.applyEnvironment`). Successors received before the line run
  // first; the host orders the apply with every later activation itself, and ends an applied
  // preview through `onPreviewEnded` above. The answer carries a code and a reason token, never a
  // message: a value of the environment crosses only in the command line, and nothing here logs it.
  const applyEnvironment = async (
    message: Readonly<Record<string, unknown>>,
    activationsBefore: Promise<void>,
  ): Promise<void> => {
    await activationsBefore;
    let command: ProjectServiceHostChildEnvironmentApply;
    try {
      command = ownProjectServiceHostChildEnvironmentApply(message);
    } catch {
      // Nothing changed. The line's own error could name its content, so it is not passed on.
      writeProjectServiceHostChildEnvironmentApplied(composition.channels, {
        outcome: "failed",
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        reason: "environment-apply-malformed",
      });
      return;
    }
    let applied: Awaited<ReturnType<typeof started.host.applyEnvironment>>;
    try {
      applied = await started.host.applyEnvironment(command);
    } catch {
      // The host answers its own failures; a throw here names nothing it is safe to pass on.
      applied = {
        outcome: "failed",
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        reason: "environment-apply-failed",
      };
    }
    workCount(`server-host.environment-apply.${applied.outcome}`);
    writeProjectServiceHostChildEnvironmentApplied(composition.channels, applied);
  };
  // The activation channel carries successors and, between them, early `prepare-candidate` and
  // `discard-candidate` lines and preview lines (`{"revision":1,"kind":...}`), handled beside the
  // activation loop.
  void (async () => {
    for await (const line of projectServiceHostChildActivationCommands(composition.channels)) {
      activationLineSeen = true;
      if (!line.startsWith('{"revision":1,"kind":')) {
        successorLines.push({ line, earlyBefore: earlyTail, earlyContent: unclaimedEarlyContent });
        unclaimedEarlyContent = undefined;
        kitWarmPort = undefined;
        continue;
      }
      const tailBefore = earlyTail;
      let message: {
        readonly kind?: unknown;
        readonly artifact?: unknown;
        readonly serverSuccessorJson?: unknown;
      };
      try {
        message = JSON.parse(line) as typeof message;
      } catch {
        // Not a line this service writes (`jsonLine`): dropped, with nothing of it answered or
        // logged. Its kind is unknown, so no answer can name the command it was.
        workCount("server-host.command-line.unparseable");
        continue;
      }
      const preview = previewCommandOf(message as Readonly<Record<string, unknown>>);
      if (preview?.kind === "preview-apply") {
        const pushedBefore = successorLines.pushed();
        earlyTail = earlyTail
          .then(() => applyPreview(preview, pushedBefore))
          .catch(() => undefined);
      } else if (preview?.kind === "preview-abort") {
        const activationsBefore = successorLines.drained();
        earlyTail = earlyTail
          .then(() => abortPreview(preview.epoch, activationsBefore))
          .catch(() => undefined);
      } else if (preview?.kind === "malformed") {
        const { epoch } = preview;
        const op = message.kind === "preview-apply" ? "apply" : "abort";
        earlyTail = earlyTail
          .then(() =>
            writeProjectServiceHostChildPreviewResult(composition.channels, epoch, op, {
              error: new TypeError(`the ${String(message.kind)} line is malformed`),
              refused: false,
            }),
          )
          .catch(() => undefined);
      } else if (
        message.kind === "prepare-candidate" &&
        typeof message.artifact === "object" &&
        message.artifact !== null &&
        (message.serverSuccessorJson === undefined ||
          typeof message.serverSuccessorJson === "string")
      ) {
        const prepare = {
          artifact: message.artifact,
          ...(message.serverSuccessorJson === undefined
            ? {}
            : { serverSuccessorJson: message.serverSuccessorJson as string }),
        };
        const superseded = unclaimedEarlyContent;
        const contentKey = `early:${++earlyOrdinal}`;
        unclaimedEarlyContent = contentKey;
        earlyTail = earlyTail
          .then(() => prepareEarlyCandidate(prepare, contentKey, superseded))
          .catch(() => undefined);
      } else if (message.kind === "database-attach") {
        const activationsBefore = successorLines.drained();
        earlyTail = earlyTail
          .then(() =>
            attachDatabase(message as Readonly<Record<string, unknown>>, activationsBefore),
          )
          .catch(() => undefined);
      } else if (message.kind === "environment-apply") {
        const activationsBefore = successorLines.drained();
        earlyTail = earlyTail
          .then(() =>
            applyEnvironment(message as Readonly<Record<string, unknown>>, activationsBefore),
          )
          .catch(() => undefined);
      } else if (
        message.kind === "resources" &&
        Number.isSafeInteger((message as { readonly id?: unknown }).id)
      ) {
        // Answered at once, ordered behind nothing: Helm's Resources tab reads it while it shows.
        writeProjectServiceHostChildResources(
          composition.channels,
          (message as { readonly id: number }).id,
        );
      } else if (
        (message.kind === "durable" || message.kind === "abandon") &&
        Number.isSafeInteger((message as { readonly generation?: unknown }).generation)
      ) {
        // Not ordered behind early lines: the successor it gates may be waiting on them.
        durableGate((message as { readonly generation: number }).generation).settle(
          message.kind === "durable",
        );
      } else if (message.kind === "discard-candidate") {
        const discarded = unclaimedEarlyContent;
        unclaimedEarlyContent = undefined;
        earlyTail = earlyTail
          .then(async () => {
            const slot = takeEarlySlot();
            if (slot !== undefined) await discardEarlySlot(slot, "refused");
          })
          .finally(() => {
            if (discarded !== undefined) hostContent.release(discarded);
          })
          .catch(() => undefined);
      }
      const attachedPort = kitWarmPort;
      if (attachedPort !== undefined && earlyTail !== tailBefore) {
        kitWarmPort = undefined;
        void earlyTail.then(() =>
          setImmediate(() => {
            if (!closing)
              void warmProductionShapePlanner(attachedPort, { kit: true }).catch(() => undefined);
          }),
        );
      }
    }
    successorLines.end();
    commandsEnded = true;
    for (const gate of durableGates.values()) gate.settle(false);
    // No service is left to own an applied preview: it ends with its command channel, after any
    // activation received before the end settles. No one is left to tell.
    const activationsBefore = successorLines.drained();
    earlyTail = earlyTail
      .then(async () => {
        await activationsBefore;
        const epoch = lastAppliedEpoch;
        if (epoch === undefined) return;
        try {
          await started.host.abortPreview(epoch);
        } finally {
          endAppliedPreview(epoch);
        }
      })
      .catch(() => undefined);
  })();
  void (async () => {
    for await (const { line, earlyBefore, earlyContent } of successorLines) {
      activating = true;
      // Released once this line's content is held, or when it is refused, after its early line ran.
      let earlyHeld = earlyContent !== undefined;
      const releaseEarlyContent = (): void => {
        if (!earlyHeld) return;
        earlyHeld = false;
        hostContent.release(earlyContent!);
      };
      const admissionStart = workStart();
      let admissionFields: WorkMarkFieldsV1 = {};
      let admitted = false;
      let command: RuntimeSuccessorCommandV2 | undefined;
      let committedReply: Readonly<Record<string, unknown>> | undefined;
      let refusalAuthority:
        | Readonly<{
            token: string;
            generation: number;
            manifestDigest: string;
            activationDigest: string;
          }>
        | undefined;
      let pendingImage: string | undefined;
      let successorContext: ShapeSuccessorContextRead | undefined;
      let adoptedSlot: EarlySlot | undefined;
      try {
        let parsed: unknown;
        try {
          parsed = JSON.parse(line) as unknown;
        } catch {
          // A JSON syntax error quotes the text it could not read, and a line can carry project
          // source or an environment value: the refusal names nothing of the line.
          throw new TypeError("activation command line is not JSON");
        }
        command = ownRuntimeSuccessorCommand(parsed);
        const successor = command.successor;
        // A gate of an earlier generation is never awaited again.
        for (const generation of durableGates.keys())
          if (generation < successor.generation) durableGates.delete(generation);
        const durable =
          successor.awaitDurable === true ? durableGate(successor.generation).settled : undefined;
        admissionFields = { generation: successor.generation, versionId: successor.versionId };
        workMark("project-service.successor-admission.start", admissionFields);
        // A successor runs on the host's launch database, or on the one it attached.
        const onLaunchDatabase =
          successor.hostStaticIdentity === envelope.hostStaticIdentity &&
          JSON.stringify(successor.pglite ?? null) === JSON.stringify(envelope.pglite ?? null) &&
          JSON.stringify(successor.sqlite ?? null) === JSON.stringify(envelope.sqlite ?? null);
        const attachedPort =
          attachedDatabase !== undefined &&
          successor.hostStaticIdentity === attachedDatabase.hostStaticIdentity &&
          JSON.stringify(successor.pglite ?? null) ===
            JSON.stringify(attachedDatabase.binding.pglite ?? null) &&
          JSON.stringify(successor.sqlite ?? null) ===
            JSON.stringify(attachedDatabase.binding.sqlite ?? null)
            ? attachedDatabase.database.port
            : undefined;
        if (
          (!onLaunchDatabase && attachedPort === undefined) ||
          successor.enableUiPlanBinding !== envelope.enableUiPlanBinding ||
          successor.runtimePackageMaterialIdentity !== envelope.runtimePackageMaterialIdentity ||
          successor.token !== envelope.token ||
          successor.host !== envelope.host ||
          successor.port !== envelope.port ||
          successor.generation <= activeEnvelope.generation ||
          JSON.stringify(successor.database ?? null) !== JSON.stringify(envelope.database ?? null)
        ) {
          throw new TypeError("runtime successor crosses the host-static boundary");
        }
        const successorPort = attachedPort ?? applicationDatabase?.port;
        const proof = acceptProductionHostChannelSuccessor(successor.activation);
        const verified = productionHostBootFromProof(proof);
        if (
          verified.launch.token !== successor.token ||
          verified.launch.generation !== successor.generation ||
          verified.launch.manifestDigest !== successor.manifestDigest
        ) {
          throw new TypeError("runtime successor differs from authenticated activation");
        }
        refusalAuthority = Object.freeze({
          token: successor.token,
          generation: successor.generation,
          manifestDigest: successor.manifestDigest,
          activationDigest: verified.activationDigest,
        });
        pendingImage = verified.publication.releaseImageId;
        hostContent.admitting = pendingImage;
        // The shape lifecycle's leading reads run in the database's process while this one
        // decodes and admits the successor. They read only Karst catalog rows, through the active
        // projection's binding; the lifecycle uses them only for this tenant and accepted record.
        const startSuccessorContext = (port: DatabasePort): void => {
          const accepted = verified.activationInput.acceptedSelector as
            | ActivationInput["acceptedSelector"]
            | undefined;
          if (successorContext !== undefined || typeof accepted?.acceptedRecordId !== "string")
            return;
          successorContext = startShapeSuccessorContext(
            port,
            projectShapeOnce(activeArtifact.entities ?? []),
            verified.activationInput.tenantId,
            accepted.acceptedRecordId,
          );
        };
        if (successorPort !== undefined) startSuccessorContext(successorPort);
        // Adoption: the early slot serves only the image this proof names, which binds the
        // artifact, every piece and asset id and the layout; its line's bytes depend on the base it
        // was sent against. Anything else is discarded and the late path decodes and admits; the
        // host then checks pins and the executor the predecessor. Only the early and preview lines
        // received before this successor run first: a later preview abort waits for this
        // activation to settle.
        await earlyBefore;
        const slot = takeEarlySlot();
        const successorWire = successor.artifact;
        if (slot !== undefined && slot.releaseImageId === pendingImage) {
          adoptedSlot = slot;
          // The image holds the content its own line names; the early line's key held it until now.
          retainProductionDeployArtifactContent(successorWire, hostContent, pendingImage);
          workCount("server-host.early.slot.adopted");
        } else if (slot !== undefined) {
          await discardEarlySlot(slot, "image");
        }
        const successorArtifact =
          adoptedSlot?.artifact ??
          decodeIssuerProductionDeployArtifact(successorWire, hostContent, pendingImage);
        releaseEarlyContent();
        if (
          successorArtifact.v !== successor.versionId ||
          successorArtifact.tenantId !== verified.activationInput.tenantId
        ) {
          throw new TypeError("project-service deploy artifact identity mismatch");
        }
        const serverSuccessor =
          successor.serverSuccessorJson === undefined
            ? undefined
            : Buffer.from(successor.serverSuccessorJson, "utf8");
        const activationInput = requireProductionActivationInputForArtifact(
          "project-session",
          successor.versionId,
          verified.activationInput,
          successorArtifact.entities ?? [],
        );
        // The issuer channel supplies the exact artifact and image identity.
        // Accepted publication is durable and rebuilds the host image at boot;
        // a live successor can serve its prepared image without a second write.
        // This is the receiving process's one image computation: admission reuses its layout,
        // manifest and id for the same artifact object.
        const releaseImageId =
          adoptedSlot?.releaseImageId ?? (await releaseImageIdOfArtifact(successorArtifact));
        admissionFields = { ...admissionFields, imageId: releaseImageId };
        // The issuer publication names the image, not the version slot. A local host's image
        // carries no client files, so a version recurring across client-only changes (A, B, A)
        // keeps its image id; a standalone image's id changes with the browser bytes it carries.
        if (releaseImageId !== verified.publication.releaseImageId) {
          throw productionHostBootFault(
            "release-image-mismatch",
            "runtime successor ReleaseImage differs from authenticated activation",
          );
        }
        // Keep a managed connection alive until the deferred row has finished.
        const activateAndReply = async (port?: DatabasePort): Promise<void> => {
          // A managed connection opens here: its leading reads run while the host admits.
          if (port !== undefined) startSuccessorContext(port);
          try {
            await activateAndReplyOn(port);
          } finally {
            // An unused read settles before its connection closes.
            await successorContext?.context.catch(() => undefined);
          }
        };
        const activateAndReplyOn = async (port?: DatabasePort): Promise<void> => {
          let writeActivationRow: (() => Promise<unknown>) | undefined;
          const prepared =
            adoptedSlot?.prepared.preparedImage ??
            Object.freeze({ artifact: successorArtifact, releaseImageId });
          const priorActivation =
            activeEnvelope.revision === 3
              ? verifiedBoot.activationInput
              : activeEnvelope.activation.activationInput;
          const priorSelector = priorActivation.acceptedSelector;
          const nextSelector = activationInput.acceptedSelector;
          const activeReceipt = started.host.currentActivationReceipt();
          // A failed deferred row leaves the exact image running. Retrying that row must not
          // admit another execution successor, drain requests, or reset application state.
          const exactRetry =
            activeReceipt?.releaseImageId === releaseImageId &&
            priorSelector.acceptedRevisionId === nextSelector.acceptedRevisionId &&
            priorSelector.acceptedRecordId === nextSelector.acceptedRecordId &&
            priorSelector.head.projectId === nextSelector.head.projectId &&
            priorSelector.head.sessionId === nextSelector.head.sessionId &&
            priorSelector.head.walEpoch === nextSelector.head.walEpoch &&
            priorSelector.head.seq === nextSelector.head.seq;
          // Admission reads no database state: a refused successor leaves the shape uncommitted.
          let admittedImage: ServerHostAdmittedImageV1 | undefined;
          if (!exactRetry) {
            admittedImage = await workTimedAsync("project-service.successor-host-admit", () =>
              started.host.admitVerifiedRuntimeSuccessor(
                Object.freeze({
                  proof,
                  preparedImage: prepared,
                  ...(serverSuccessor === undefined ? {} : { serverSuccessor }),
                }),
                adoptedSlot?.prepared,
              ),
            );
          }
          // The shape commit (DDL on an assembly) and the server execution's preparation (a new
          // Worker on an assembly) run side by side. The prepared Worker reaches the database
          // only through requests, which it gets once published, and publication waits for the
          // commit. A failed commit discards the preparation and refuses with its own error, as
          // when it ran first; a failed preparation refuses once the commit has settled.
          const shapeCommitted =
            port === undefined
              ? undefined
              : runProductionProjectShapeLifecycle({
                  port,
                  projection: projectShapeOnce(successorArtifact.entities ?? []),
                  tenantId: activationInput.tenantId,
                  activeVersion: successor.versionId,
                  readVersionEntities: async (version) => {
                    const retained = entitiesByVersion.get(version);
                    if (retained !== undefined) return retained;
                    try {
                      return (
                        (await store.getImage(activationInput.tenantId, version)).artifact
                          .entities ?? []
                      );
                    } catch {
                      return undefined;
                    }
                  },
                  // A version slot cannot distinguish two accepted occurrences of
                  // the same server module. The live child can: its active artifact
                  // is the exact predecessor selected by the prior activation.
                  priorEntities: activeArtifact.entities ?? [],
                  activationInput,
                  activationWriteCheckpoint:
                    checkpoint === undefined
                      ? undefined
                      : (stage) => checkpoint(`shape-activation-${stage}`, successor),
                  deferUnchangedActivation: (write) => {
                    writeActivationRow = write;
                  },
                  ...(successorContext === undefined ? {} : { successorContext }),
                  // The shape COMMIT waits for the revision's history COMMIT.
                  ...(durable === undefined ? {} : { commitAfter: durable }),
                });
          let activation: Promise<ServerHostActivationReceiptV1> | undefined;
          if (admittedImage !== undefined) {
            workMark("project-service.successor-host-activate.start", admissionFields);
            // Publication waits for the shape commit and for the history COMMIT.
            const publishAfter =
              durable === undefined ? shapeCommitted : Promise.all([shapeCommitted, durable]);
            activation = workTimedAsync("project-service.successor-host-activate", () =>
              started.host.activateAdmitted(admittedImage, publishAfter),
            );
            // Its refusal is read below, after the commit's.
            void activation.catch(() => undefined);
          }
          try {
            await shapeCommitted;
            // No reply and no activation row before the history COMMIT; an `abandon` refuses.
            if (durable !== undefined) {
              const waited = workStart();
              await durable;
              workEnd("project-service.successor-durable-wait", waited);
            }
          } catch (error) {
            // The preparation is discarded before the refusal leaves.
            await activation?.catch(() => undefined);
            throw error;
          }
          let receipt: ServerHostActivationReceiptV1;
          if (activation === undefined) {
            // The exact image again: its server-side value is renewed if an environment or a
            // server preview applied since its activation.
            const reused = started.host.reusedActivationReceipt()!;
            const execution = reused.execution;
            receipt = Object.freeze({
              ...reused,
              execution:
                execution.kind === "none"
                  ? execution
                  : Object.freeze({
                      kind: "reused",
                      serverExecutionImageId: execution.serverExecutionImageId,
                      instanceId: execution.instanceId,
                      ...(execution.interpreterInstanceId === undefined
                        ? {}
                        : { interpreterInstanceId: execution.interpreterInstanceId }),
                    }),
            });
          } else {
            receipt = await activation;
            workMark("project-service.successor-host-activate.finish", admissionFields);
            reportPreviewEndedByActivation();
          }
          // A stop that lands once the host has returned still refuses this successor.
          if (servingStopped) throw servingStopFault;
          // The live channel reply proves activation. Launch ownership stays unchanged;
          // accepted history rebuilds the selected image after a process restart.
          liveImages.add(releaseImageId);
          pendingImage = undefined;
          activeEnvelope = successor;
          activeArtifact = successorArtifact;
          entitiesByVersion.set(successor.versionId, successorArtifact.entities ?? []);
          committedReply = Object.freeze({
            revision: 1,
            ok: true,
            token: successor.token,
            generation: successor.generation,
            manifestDigest: successor.manifestDigest,
            activationDigest: verified.activationDigest,
            processId: launchedProcessId,
            receipt,
          });
          await checkpoint?.("successor-host-activated", successor);
          await checkpoint?.("successor-reply-before", successor);
          writeProjectServiceHostChildActivationReply(composition.channels, committedReply);
          admitted = true;
          const rowIdentity = Object.freeze({
            revision: 1,
            kind: "activation-row",
            token: successor.token,
            generation: successor.generation,
            manifestDigest: successor.manifestDigest,
            activationDigest: verified.activationDigest,
            processId: launchedProcessId,
          });
          try {
            await writeActivationRow?.();
            writeProjectServiceHostChildActivationReply(composition.channels, {
              ...rowIdentity,
              ok: true,
            });
          } catch (error) {
            writeProjectServiceHostChildActivationReply(
              composition.channels,
              projectServiceHostChildFailureRow({ ...rowIdentity, ok: false }, error),
            );
          }
          // An early generation this activation did not take (an exact retry, or an image already
          // live) ends now; a taken one is the image's and this is a no-op.
          await adoptedSlot?.prepared.discard("unused").catch(() => undefined);
        };
        if (successorPort !== undefined) {
          await activateAndReply(successorPort);
        } else if (envelope.database !== undefined) {
          await withProjectServiceManagedDatabasePort(
            {
              ...envelope.database,
              password: databasePassword!,
            },
            activateAndReply,
          );
        } else {
          await activateAndReply();
        }
      } catch (error) {
        // Once its early line has run, the content key it took is released; the reply does not wait.
        void earlyBefore.then(releaseEarlyContent);
        // A refused activation may still have ended a preview (its commit, then a later step).
        reportPreviewEndedByActivation();
        // An early generation a refusal left unadopted ends before the refusal leaves.
        await adoptedSlot?.prepared.discard("refused").catch(() => undefined);
        // A refusal before activation leaves a started read unused; it settles first.
        await successorContext?.context.catch(() => undefined);
        // A refused candidate releases its content unless the same image is live.
        if (pendingImage !== undefined && !liveImages.has(pendingImage)) {
          hostContent.release(pendingImage);
        }
        // A refusal carries the coded diagnostic, as a starting child's readiness failure does.
        // Before the successor is authenticated the host can name only the command it was given.
        if (admitted) throw error;
        const failure =
          committedReply !== undefined
            ? {
                ...committedReply,
                ok: false,
                message: error instanceof Error ? error.message : String(error),
              }
            : refusalAuthority !== undefined
              ? projectServiceHostChildActivationRefusal(
                  {
                    ...refusalAuthority,
                    processId: launchedProcessId,
                    hostStopped: servingStopped,
                  },
                  error,
                )
              : projectServiceHostChildCommandRefusal(
                  {
                    token: envelope.token,
                    command:
                      command === undefined
                        ? null
                        : {
                            generation: command.successor.generation,
                            manifestDigest: command.successor.manifestDigest,
                          },
                    processId: launchedProcessId,
                  },
                  error,
                );
        writeProjectServiceHostChildActivationReply(composition.channels, failure);
      }
      hostContent.admitting = undefined;
      workEnd("project-service.successor-admission", admissionStart);
      workMark("project-service.successor-admission.finish", { ...admissionFields, ok: admitted });
      activating = false;
      if (servingStopped) endStoppedHost();
    }
  })();
  const exit = (code: number): void => {
    process.exit(code);
  };
  process.once("SIGTERM", () => close(exit));
  process.once("SIGINT", () => close(exit));
}
