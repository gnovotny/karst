/**
 * One project-service → server-host process-boot handoff.
 *
 * Accepted head, revision id, and record id come only from the durable
 * activation selector retained at the publication activate/check boundary.
 * CandidateManifest may be compared, never used as authority. The result is
 * `ProductionHostConfig.projectShapeActivationInput`. Other activation paths
 * reuse this function; they do not add another selector source.
 */
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { nodeOwnedDirectory } from "@karst/os/node";
import {
  base64Of,
  ed25519Generate,
  ed25519PublicKey,
  ed25519Sign,
  formatEd25519Key,
  hashCanonicalId,
  isCanonicalId,
  parseEd25519Key,
} from "@karst/crypto";
import { workCount, workTimedAsync } from "@karst/crypto/work";
import type { EntityStatement } from "@karst/nf-core";
import { clientDataUrl } from "@karst/atlas";
import { scanAnonymousSurface } from "@karst/app-host/local-anonymous-perimeter";
import { canonicalPublicationJson } from "./publication-receipt.js";
import type {
  ProjectPublicationActivationBinding,
  ProjectPublicationActivationSelector,
  BoundProjectPublication,
  ProjectPublishedFile,
} from "./publication-store.js";
import {
  acceptedServerArtifactOfPublishedFile,
  projectPublishedFileServedAsAsset,
  projectPublishedFileBytes,
  projectServerDataBytes,
  projectServerPieceBytes,
} from "./publication-reader.js";
import {
  ACCEPTED_SERVER_ARTIFACT_INTERNAL_PATH,
  MODULE_EXECUTOR_ENVIRONMENT_ABI,
  encodeServerSuccessorOf,
  issuedServerRecordOf,
  retainIssuedServerRecord,
  storedServerRecordOf,
  type IssuedServerRecord,
  entityContentIdsFromArtifact,
  releaseImageIdOfArtifact,
  type ArtifactPins,
  type AssetEntry,
  type VersionArtifact,
} from "@karst/app-host/publication";
import {
  encodeProductionDeployArtifact,
  encodeProductionDeployArtifactReferences,
  productionDeployArtifactDigest,
  productionDeployReleaseImageId,
  retainIssuedServingAssetBytes,
  servingArtifactWithAssets,
  type ProductionDeployArtifactWireV4,
} from "@karst/app-host/production-deploy-artifact";
import {
  productionHostActivationDigest,
  ownShapeRenames,
  ownShapeRowRules,
  productionHostBootPayloadBytes,
  type ShapeRename,
  type ShapeRowRule,
  type ProductionHostBootIdentityV1,
  type ProductionHostChannelSuccessorV1,
  type SignedProductionHostBootEnvelopeV4,
} from "@karst/app-host/production-host-boot";
import { assetMimeFromBytes } from "@karst/style-engine/asset-mime";
import {
  isProjectAssetMimeV2,
  projectAssetContentTypeV2,
  projectAssetMimeOfV2,
} from "@karst/nf-transform/project-asset-roster";

/** Must equal the project-session process tenant used to build serving artifacts. */
export const PRODUCTION_HOST_PROCESS_TENANT_ID = "project-session";

const PRODUCTION_HOST_ACTIVATION_FAULT_REASONS = Object.freeze([
  "missing-successor-activation-input",
  "missing-durable-publication",
  "candidate-manifest-mismatch",
  "durable-identity-mismatch",
  "record-revision-head-mismatch",
  "activation-tenant-mismatch",
  "activation-module-mismatch",
  "canonical-shape-mismatch",
  "schema-bearing-shape",
  "malformed-activation-shape",
  "release-image-mismatch",
  "publication-identity-mismatch",
  "artifact-path-refused",
  "publication-lock-refused",
] as const);

export type ProductionHostActivationFaultReason =
  (typeof PRODUCTION_HOST_ACTIVATION_FAULT_REASONS)[number];

interface ProductionHostPublicationBinding {
  readonly publicationRef: string;
  readonly acceptedVersionId: string;
  readonly acceptedHead: ProjectPublicationActivationSelector["head"];
  readonly acceptedRevisionId: ProjectPublicationActivationSelector["acceptedRevisionId"];
  readonly acceptedRecordId: ProjectPublicationActivationSelector["acceptedRecordId"];
}

export interface ProductionHostShapeRef {
  readonly entity: string;
  readonly ordinal: number;
  readonly contentId: string;
}

interface ProductionHostAcceptedSelector {
  readonly head: ProjectPublicationActivationSelector["head"];
  readonly acceptedRevisionId: ProjectPublicationActivationSelector["acceptedRevisionId"];
  readonly acceptedRecordId: ProjectPublicationActivationSelector["acceptedRecordId"];
}

/** Structural `ActivationInput` for `ProductionHostConfig.projectShapeActivationInput`. */
export interface ProductionHostActivationInput {
  readonly tenantId: string;
  readonly moduleId: string;
  readonly shapes: readonly ProductionHostShapeRef[];
  readonly acceptedSelector: ProductionHostAcceptedSelector;
  readonly viewMode?: "historical";
  readonly expectedPriorActivation?: Readonly<{
    readonly moduleId: string;
    readonly acceptedSelector: ProductionHostAcceptedSelector;
    readonly shapes?: readonly ProductionHostShapeRef[];
  }>;
  /** Person-confirmed rules over misfit rows from the accepted record. */
  readonly rowRules?: readonly ShapeRowRule[];
  /** Declared renames of the transition from the accepted record. */
  readonly renames?: readonly ShapeRename[];
}

export interface ProductionHostActivationHandoff {
  /** The publication this activation serves, under its exact accepted selector. */
  readonly activation: ProjectPublicationActivationBinding;
  readonly candidateManifest: unknown;
  readonly processTenantId: string;
  readonly processModuleId: string;
  readonly canonicalShapes: unknown;
  readonly viewMode?: "historical";
  readonly previousPublication?: ProductionHostPublicationBinding;
  /** Resolved shape identities from the exact previous durable publication. */
  readonly previousShapes?: unknown;
  /** Resolves durable ordinals for the already-proven entity/content roster before signing. */
  readonly resolveShapeActivationRefs?: (
    entities: readonly EntityStatement[],
    refs: readonly Readonly<{ readonly entity: string; readonly contentId: string }>[],
    /** The activation's renames: a renamed entity continues its source's ordinals. */
    renames?: readonly ShapeRename[],
  ) => Promise<readonly ProductionHostShapeRef[]>;
  readonly launch: ProductionHostBootIdentityV1;
  readonly targetModuleExecutorAbi?: string;
  readonly publisher: unknown;
  /**
   * The ids a fresh host retains (deploy wire revision 4, so empty): the line carries the bytes of
   * every other piece and asset inline, and the bound image names the line's ids (`hostIds`).
   * Absent: the self-contained wire of offline deployments. A channel successor ignores it: its
   * line is encoded against the live host's base when written (`hostLine`).
   */
  readonly hostBase?: ReadonlySet<string>;
  /** Whether this is a local host's image, without client files ({@link publicationServingAssets}). */
  readonly omitClientFiles: boolean;
  /**
   * The server NF record the receiving host runs: null for a fresh host, the predecessor
   * image's record (or null) for a running one. The server successor message is computed against
   * it and carries only the units it lacks. Defaults to null.
   */
  readonly serverSuccessorBasis?: string | null;
  /**
   * Activation candidate that holds its serving assets until {@link releaseServingAssets}; the
   * lifecycle releases it when the candidate is refused or superseded.
   */
  readonly servingAssetRevision?: string;
  /** The accepted record's confirmed row rules; absent when it has none. */
  readonly rowRules?: unknown;
  /** The accepted record's declared renames; absent when it has none. */
  readonly renames?: unknown;
}

/** Opaque publication-owner signing authority. It has no structural signing method. */
export interface ProductionHostActivationPublisher {
  readonly kind: "production-host-activation-publisher";
}

interface PublisherKeys {
  /** The raw 32-byte ed25519 seed. */
  readonly secretKey: Uint8Array;
  /** The raw public key, `ed25519:<base64url>`. */
  readonly verificationKey: `ed25519:${string}`;
}

const publisherKeys = new WeakMap<ProductionHostActivationPublisher, PublisherKeys>();

/**
 * Create one publisher-owned credential. The private key never leaves this
 * module; callers can only ask the exact durable-activation binder to use it.
 */
export function createProductionHostActivationPublisher(): ProductionHostActivationPublisher {
  const { secretKey, publicKey } = ed25519Generate();
  return publisherFor(secretKey, publicKey);
}

function publisherFor(
  secretKey: Uint8Array,
  publicKey: Uint8Array,
): ProductionHostActivationPublisher {
  const publisher = Object.freeze({ kind: "production-host-activation-publisher" as const });
  publisherKeys.set(
    publisher,
    Object.freeze({
      secretKey,
      verificationKey: formatEd25519Key(publicKey) as `ed25519:${string}`,
    }),
  );
  return publisher;
}

/**
 * Open the publisher side of a tenant-pinned activation credential. The file
 * contains only the raw Ed25519 seed, `ed25519:<base64url>` with at most one
 * trailing newline, is never mounted into server-host, and grants no selector
 * construction surface: signing remains inside the exact durable-publication
 * binder below.
 */
export function openProductionHostActivationPublisher(
  credentialPath: string,
): ProductionHostActivationPublisher {
  let descriptor: number;
  try {
    let directory = openSync(
      "/",
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      for (const name of dirname(resolve(credentialPath)).split("/").filter(Boolean)) {
        const child = openSync(
          nodeOwnedDirectory.pathWithin({ fd: directory }, name),
          constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
        );
        closeSync(directory);
        directory = child;
      }
      descriptor = openSync(
        nodeOwnedDirectory.pathWithin({ fd: directory }, basename(credentialPath)),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
    } finally {
      closeSync(directory);
    }
  } catch {
    throw productionHostActivationFault(
      "missing-durable-publication",
      "activation publisher credential is not an exact mode-0600 regular file",
    );
  }
  const stats = fstatSync(descriptor);
  if (!stats.isFile() || stats.nlink !== 1 || (stats.mode & 0o777) !== 0o600) {
    closeSync(descriptor);
    throw productionHostActivationFault(
      "missing-durable-publication",
      "activation publisher credential is not an exact mode-0600 regular file",
    );
  }
  let encoded: string;
  try {
    encoded = readFileSync(descriptor, "utf8");
  } finally {
    closeSync(descriptor);
  }
  let secretKey: Uint8Array;
  try {
    secretKey = parseEd25519Key(encoded.endsWith("\n") ? encoded.slice(0, -1) : encoded);
  } catch {
    throw productionHostActivationFault(
      "missing-durable-publication",
      "activation publisher credential is malformed",
    );
  }
  return publisherFor(secretKey, ed25519PublicKey(secretKey));
}

function signedEnvelope(
  publisher: unknown,
  activationInput: ProductionHostActivationInput,
  artifactPins: ArtifactPins | undefined,
  launch: ProductionHostBootIdentityV1,
  publication: Readonly<{
    publicationRef: string;
    publicationDigest: string;
    artifactDigest: `b3:${string}`;
    releaseImageId: string;
    serverSuccessorDigest?: `b3:${string}`;
  }>,
): Readonly<{
  bootEnvelope: SignedProductionHostBootEnvelopeV4;
  verificationKey: `ed25519:${string}`;
}> {
  if (publisher === null || typeof publisher !== "object") {
    throw productionHostActivationFault(
      "missing-durable-publication",
      "activation publisher is not publication-owner-issued",
    );
  }
  const keys = publisherKeys.get(publisher as ProductionHostActivationPublisher);
  if (keys === undefined) {
    throw productionHostActivationFault(
      "missing-durable-publication",
      "activation publisher is not publication-owner-issued",
    );
  }
  if (
    typeof launch.token !== "string" ||
    !/^[0-9a-f]{32}$/u.test(launch.token) ||
    !Number.isSafeInteger(launch.generation) ||
    launch.generation < 1 ||
    typeof launch.manifestDigest !== "string" ||
    !/^b3:[0-9a-f]{32}$/u.test(launch.manifestDigest)
  ) {
    throw productionHostActivationFault(
      "malformed-activation-shape",
      "activation launch identity is invalid",
    );
  }
  const payload = Object.freeze({
    projectShapeActivationInput: activationInput,
    artifactPins: artifactPins ?? null,
    launch: Object.freeze({ ...launch }),
    publication,
  });
  const seal =
    `ed25519:${base64Of(ed25519Sign(keys.secretKey, productionHostBootPayloadBytes(payload)), true)}` as const;
  return Object.freeze({
    bootEnvelope: Object.freeze({ revision: 4 as const, payload, seal }),
    verificationKey: keys.verificationKey,
  });
}

export function productionHostActivationFault(
  reason: ProductionHostActivationFaultReason,
  message: string,
): Error {
  return Object.assign(new Error(`KST_SERVER_ACTIVATION_HANDOFF_REFUSED: ${message}`), {
    name: "ShapePlanError",
    code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED" as const,
    candidateDisposition: "transient" as const,
    fault: "system" as const,
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({
        component: "project-host-activation-handoff" as const,
        reason,
      }),
    }),
  });
}

function exactKeys(
  value: unknown,
  keys: readonly string[],
  reason: ProductionHostActivationFaultReason,
  message: string,
): Record<string, unknown> {
  if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) {
    throw productionHostActivationFault(reason, message);
  }
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw productionHostActivationFault(reason, message);
  }
  return record;
}

function ownHead(value: unknown, at: string): ProjectPublicationActivationSelector["head"] {
  const row = exactKeys(
    value,
    ["sessionId", "walEpoch", "seq", "projectId"],
    "malformed-activation-shape",
    `${at} is invalid`,
  );
  if (
    typeof row.sessionId !== "string" ||
    row.sessionId.length === 0 ||
    typeof row.walEpoch !== "string" ||
    row.walEpoch.length === 0 ||
    !isCanonicalId("npr2_b3:", row.projectId) ||
    !Number.isSafeInteger(row.seq) ||
    (row.seq as number) < 0 ||
    Object.is(row.seq, -0)
  ) {
    throw productionHostActivationFault("malformed-activation-shape", `${at} is invalid`);
  }
  return Object.freeze({
    sessionId: row.sessionId,
    walEpoch: row.walEpoch,
    seq: row.seq as number,
    projectId: row.projectId,
  });
}

function ownBinding(value: unknown, at: string): ProductionHostPublicationBinding {
  const row = exactKeys(
    value,
    [
      "publicationRef",
      "acceptedVersionId",
      "acceptedHead",
      "acceptedRevisionId",
      "acceptedRecordId",
    ],
    "missing-successor-activation-input",
    `${at} is missing the accepted selector`,
  );
  const acceptedHead = ownHead(row.acceptedHead, `${at}.acceptedHead`);
  if (
    typeof row.publicationRef !== "string" ||
    row.publicationRef.length === 0 ||
    typeof row.acceptedVersionId !== "string" ||
    row.acceptedVersionId.length === 0 ||
    !isCanonicalId("apr2_b3:", row.acceptedRevisionId) ||
    !isCanonicalId("aprr3_b3:", row.acceptedRecordId)
  ) {
    throw productionHostActivationFault(
      "missing-successor-activation-input",
      `${at} is missing the accepted selector`,
    );
  }
  return Object.freeze({
    publicationRef: row.publicationRef,
    acceptedVersionId: row.acceptedVersionId,
    acceptedHead,
    acceptedRevisionId: row.acceptedRevisionId,
    acceptedRecordId: row.acceptedRecordId,
  });
}

function sameBinding(
  left: ProductionHostPublicationBinding,
  right: ProductionHostPublicationBinding,
): boolean {
  return (
    left.publicationRef === right.publicationRef &&
    left.acceptedVersionId === right.acceptedVersionId &&
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId &&
    left.acceptedHead.sessionId === right.acceptedHead.sessionId &&
    left.acceptedHead.walEpoch === right.acceptedHead.walEpoch &&
    left.acceptedHead.seq === right.acceptedHead.seq &&
    left.acceptedHead.projectId === right.acceptedHead.projectId
  );
}

function ownShape(value: unknown, at: string): ProductionHostShapeRef {
  const row = exactKeys(
    value,
    ["entity", "ordinal", "contentId"],
    "malformed-activation-shape",
    `${at} is invalid`,
  );
  if (
    typeof row.entity !== "string" ||
    row.entity.length === 0 ||
    !Number.isSafeInteger(row.ordinal) ||
    (row.ordinal as number) < 0 ||
    Object.is(row.ordinal, -0) ||
    typeof row.contentId !== "string" ||
    row.contentId.length === 0
  ) {
    throw productionHostActivationFault("malformed-activation-shape", `${at} is invalid`);
  }
  return Object.freeze({
    entity: row.entity,
    ordinal: row.ordinal as number,
    contentId: row.contentId,
  });
}

function ownActivationRenames(value: unknown, at: string): readonly ShapeRename[] {
  try {
    return ownShapeRenames(value);
  } catch {
    throw productionHostActivationFault("malformed-activation-shape", `${at} is invalid`);
  }
}

function ownActivationRowRules(value: unknown, at: string): readonly ShapeRowRule[] {
  try {
    return ownShapeRowRules(value);
  } catch {
    throw productionHostActivationFault("malformed-activation-shape", `${at} is invalid`);
  }
}

/** The publication's one accepted server artifact carrier file. */
function acceptedServerArtifactFileOf(publication: BoundProjectPublication): PublishedFile {
  const files = publication.material.files.filter((entry) => entry.role === "server-artifact");
  const file = files[0];
  if (
    files.length !== 1 ||
    file === undefined ||
    file.storageKey !== "server/accepted-artifact.json" ||
    file.servedPath !== ACCEPTED_SERVER_ARTIFACT_INTERNAL_PATH ||
    file.encoding !== "base64"
  ) {
    throw productionHostActivationFault(
      "malformed-activation-shape",
      "accepted server artifact carrier is malformed",
    );
  }
  return file;
}

/** The one admitted server artifact a publication carries, checked against its receipt's version. */
export function acceptedServerArtifactFromPublication(
  publication: BoundProjectPublication,
): VersionArtifact {
  const file = acceptedServerArtifactFileOf(publication);
  let artifact: VersionArtifact;
  try {
    artifact = acceptedServerArtifactOfPublishedFile(file, publication.material.files);
  } catch {
    throw productionHostActivationFault(
      "malformed-activation-shape",
      "accepted server artifact is malformed",
    );
  }
  if (artifact.v !== publication.receipt.versionId) {
    throw productionHostActivationFault(
      "publication-identity-mismatch",
      "accepted server artifact version differs from publication",
    );
  }
  return artifact;
}

function artifactPinsFromArtifact(artifact: VersionArtifact): ArtifactPins | undefined {
  if ((artifact.serverOperations ?? []).length === 0) return undefined;
  // Admission requires the one artifact-level pin pair whenever operation rows are present.
  const pins = artifact.operationPins;
  if (pins === undefined) {
    throw productionHostActivationFault(
      "malformed-activation-shape",
      "accepted server operations have no artifact pins",
    );
  }
  return Object.freeze({ programId: pins.programId, activationId: pins.activationId });
}

/**
 * The operation pins `publication`'s server artifact carries, which an activation of it supplies
 * the host (null when it has no operation rows): a preview candidate's, sent with its material.
 */
export function publicationArtifactPins(publication: BoundProjectPublication): ArtifactPins | null {
  return artifactPinsFromArtifact(acceptedServerArtifactFromPublication(publication)) ?? null;
}

/** Complete entity roster from the one admitted server artifact. */
export function publishedEntitiesFromPublication(
  publication: BoundProjectPublication,
): readonly EntityStatement[] {
  return acceptedServerArtifactFromPublication(publication).entities ?? Object.freeze([]);
}

/** One entity declaration's canonical JSON, as {@link shapeEntitiesDigest} encodes each one. */
export function shapeEntityCanonicalJson(entity: EntityStatement): string {
  return canonicalPublicationJson(JSON.parse(JSON.stringify(entity)));
}

/**
 * A digest of entity declarations as a published artifact carries them (JSON, in name order):
 * equal digests are equal declarations, whatever their order.
 */
export function shapeEntitiesDigest(entities: readonly EntityStatement[]): string {
  const named = [...entities].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  return hashCanonicalId(
    "b3:",
    new TextEncoder().encode(canonicalPublicationJson(JSON.parse(JSON.stringify(named)))),
  );
}

/**
 * Canonical shapes bound into the production host activation input.
 * Source-only publications prove schema absence, so the bound roster is empty.
 * Schema-bearing publications extend this from published artifact entities; they
 * do not mint accepted-history selectors. contentId is the serving NF VarDecl id.
 */
export function canonicalShapesForPublishedProject(
  publication: BoundProjectPublication,
): readonly ProductionHostShapeRef[] {
  const artifact = acceptedServerArtifactFromPublication(publication);
  return canonicalShapesForAcceptedArtifact(publication, artifact);
}

function canonicalShapesForAcceptedArtifact(
  publication: BoundProjectPublication,
  artifact: VersionArtifact,
): readonly ProductionHostShapeRef[] {
  const entities = artifact.entities ?? Object.freeze([]);
  if (publication.receipt.sourceOnly.schema !== true) {
    if (entities.length !== 0) {
      throw productionHostActivationFault(
        "malformed-activation-shape",
        "source-only publication carries schema entities",
      );
    }
    return Object.freeze([]);
  }
  if (entities.length === 0) {
    throw productionHostActivationFault(
      "schema-bearing-shape",
      "schema-bearing publication is missing isolated schema entities",
    );
  }
  const contentIds = entityContentIdsFromArtifact(artifact);
  // Code-unit order, as the database's ref resolver (`compareShapeEntities`) returns them: the
  // handoff compares the two lists by position.
  return Object.freeze(
    [...entities]
      .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
      .map((entity) => {
        const contentId = contentIds.get(entity.name);
        if (contentId === undefined) {
          throw productionHostActivationFault(
            "canonical-shape-mismatch",
            "admitted entity is absent from the canonical NF artifact",
          );
        }
        return Object.freeze({ entity: entity.name, ordinal: 0, contentId });
      }),
  );
}

function publishedContentType(
  file: ProjectPublishedFile,
  bytes: Uint8Array,
): AssetEntry["contentType"] {
  if (file.role === "browser-asset" && file.encoding === "base64") {
    // A `public/` file is served under its admitted project asset type; a compiled style asset
    // under the type its bytes name.
    const mime = file.storageKey.startsWith("project-assets/")
      ? projectAssetMimeOfV2(`public/${file.storageKey.slice("project-assets/".length)}`, bytes)
      : assetMimeFromBytes(bytes);
    if (isProjectAssetMimeV2(mime)) return projectAssetContentTypeV2(mime);
    throw productionHostActivationFault(
      "malformed-activation-shape",
      `published browser asset ${JSON.stringify(file.servedPath)} has no admitted MIME`,
    );
  }
  if (file.role === "initial-html" || file.storageKey.endsWith(".html")) return "text/html";
  if (file.storageKey.endsWith(".css")) return "text/css";
  if (file.storageKey.endsWith(".js") || file.storageKey.endsWith(".mjs")) return "text/javascript";
  if (file.storageKey.endsWith(".json")) return "application/json";
  if (file.storageKey.endsWith(".svg")) return "image/svg+xml";
  throw productionHostActivationFault(
    "malformed-activation-shape",
    `published browser asset ${JSON.stringify(file.servedPath)} has no admitted MIME`,
  );
}

/**
 * Exact serving image derived from the durable publication proof. `omitClientFiles` derives the
 * local host's image, as `bindProductionHostActivationInput` does with that option.
 */
export function productionHostServingArtifact(
  publication: BoundProjectPublication,
  tenantId: string,
  servingAssetRevision?: string,
  omitClientFiles = false,
): VersionArtifact {
  const accepted = acceptedServerArtifactFromPublication(publication);
  return servingArtifactFromAccepted(
    publication,
    tenantId,
    accepted,
    publicationServingAssets(publication, servingAssetRevision, omitClientFiles),
  );
}

type ServingAsset = NonNullable<VersionArtifact["assets"]>[number];
type PublishedFile = BoundProjectPublication["material"]["files"][number];

/** One published content's serving encoding, shared by every asset built from it. */
interface RetainedServingContent {
  /** The published bytes; every asset built from them reuses them for its layout entry. */
  readonly bytes: Uint8Array;
  readonly bytesBase64: string;
  /** Frozen assets by role, path, storage key and encoding. */
  readonly assets: Map<string, ServingAsset>;
  /** Live or pending activation candidates that reference this content. */
  readonly revisions: Set<string>;
}

/**
 * Serving assets of published files by content id, retained while a live or pending activation
 * candidate references them. Unchanged content then skips its per-edit decode, base64, layout decode
 * and image-entry hash; content whose last candidate was released is encoded again. Each asset's
 * `contentId` is the published file's digest, never computed here.
 */
const SERVING_CONTENT = new Map<string, RetainedServingContent>();
const SERVING_REVISIONS = new Map<string, Set<string>>();

/** Release `revision`'s serving assets; content no candidate references is dropped. */
export function releaseServingAssets(revision: string): void {
  const members = SERVING_REVISIONS.get(revision);
  if (members === undefined) return;
  SERVING_REVISIONS.delete(revision);
  for (const contentId of members) {
    const content = SERVING_CONTENT.get(contentId);
    if (content === undefined) continue;
    content.revisions.delete(revision);
    if (content.revisions.size === 0) SERVING_CONTENT.delete(contentId);
  }
}

/** Number of published contents whose serving encoding is retained. */
export function retainedServingContentCount(): number {
  return SERVING_CONTENT.size;
}

function servingAsset(file: PublishedFile, revision: string | undefined): ServingAsset {
  const key = `${file.role}\0${file.servedPath}\0${file.storageKey}\0${file.encoding}`;
  let content = SERVING_CONTENT.get(file.digest);
  if (content === undefined) {
    workCount("project-service.serving-assets-cache.miss");
    const bytes = projectPublishedFileBytes(file);
    content = {
      bytes,
      bytesBase64: Buffer.from(bytes).toString("base64"),
      assets: new Map(),
      revisions: new Set(),
    };
    // Without a candidate to hold it, the encoding is used once and not retained.
    if (revision !== undefined) SERVING_CONTENT.set(file.digest, content);
  } else {
    workCount("project-service.serving-assets-cache.hit");
  }
  if (revision !== undefined) {
    content.revisions.add(revision);
    let members = SERVING_REVISIONS.get(revision);
    if (members === undefined) {
      members = new Set();
      SERVING_REVISIONS.set(revision, members);
    }
    members.add(file.digest);
  }
  const retained = content.assets.get(key);
  if (retained !== undefined) return retained;
  const asset = Object.freeze({
    path: file.servedPath === "/" ? "index.html" : file.servedPath.slice(1),
    contentType: publishedContentType(file, content.bytes),
    bytesBase64: content.bytesBase64,
    contentId: file.digest,
  });
  retainIssuedServingAssetBytes(asset, content.bytes, file.digest);
  content.assets.set(key, asset);
  return asset;
}

/**
 * The revision-4 deploy wire a live host's activation of `publication` carries (a channel
 * successor's `hostLine`), for an early or preview candidate: every id outside `hostBase` inline,
 * with the ids it references. Its serving assets are retained under `servingAssetRevision` until
 * {@link releaseServingAssets}.
 */
export function earlyProductionDeployArtifactWire(
  publication: BoundProjectPublication,
  servingAssetRevision: string,
  hostBase: ReadonlySet<string>,
): { readonly wire: ProductionDeployArtifactWireV4; readonly ids: ReadonlySet<string> } {
  return encodeProductionDeployArtifactReferences(
    acceptedServerArtifactFileOf(publication).content,
    hostPiecesOf(publication),
    publicationServingAssets(publication, servingAssetRevision, true),
    hostBase,
  );
}

/**
 * The server successor message of an early or preview candidate's interpreted record against
 * `basis` (the live host's record, or null: every unit), with a `release` binding naming the
 * candidate publication; undefined when its artifact names no record.
 */
export function candidateServerSuccessorBytes(
  publication: BoundProjectPublication,
  basis: string | null,
): Uint8Array | undefined {
  const recordId = acceptedServerArtifactFromPublication(publication).serverRecordId;
  return recordId === undefined
    ? undefined
    : encodeServerSuccessorOf({
        issued: serverRecordOfPublication(publication, recordId),
        basis,
        binding: Object.freeze({
          kind: "release" as const,
          revision: Object.freeze({ publicationRef: publication.receipt.publicationRef }),
        }),
      });
}

/** The accepted server artifact's pieces as a revision-4 line carries them (server-piece files). */
function hostPiecesOf(
  publication: BoundProjectPublication,
): readonly { readonly id: `b3:${string}`; readonly bytesBase64: () => string }[] {
  return publication.material.files
    .filter((file) => file.role === "server-piece")
    .map((file) => ({
      id: file.digest as `b3:${string}`,
      bytesBase64: () =>
        file.encoding === "base64"
          ? file.content
          : Buffer.from(projectServerPieceBytes(file)).toString("base64"),
    }));
}

/**
 * The serving assets a publication adds to its accepted artifact. The standalone host serves
 * browsers itself and gets every servable file. The local gateway serves browsers from the
 * publication, so the local host's image (`omitClientFiles`) leaves out client modules, client
 * data, the client manifest and the data JSON its revision names; UI frame delivery reads the
 * stylesheet from the image, and an SSR publication's accepted artifact keeps its own client modules.
 */
function publicationServingAssets(
  publication: BoundProjectPublication,
  servingAssetRevision?: string,
  omitClientFiles = false,
): readonly ServingAsset[] {
  return (
    publication.material.files
      // The local browser gateway owns immutable debug routes; debug bytes are not host execution inputs.
      // Interpreted server data travels in the server successor message and accepted artifact pieces
      // in the deploy line by id, never as served assets.
      .filter(projectPublishedFileServedAsAsset)
      .filter((file) => !omitClientFiles || !gatewayOnlyClientFile(file))
      .map((file) => servingAsset(file, servingAssetRevision))
  );
}

/** A file the local host's image leaves out: the gateway alone serves it. */
function gatewayOnlyClientFile(file: PublishedFile): boolean {
  return (
    file.role === "client-module" ||
    file.role === "client-data" ||
    file.role === "client-manifest" ||
    (file.role === "browser-asset" &&
      file.servedPath === clientDataUrl(file.digest) &&
      file.storageKey === file.servedPath.slice(1))
  );
}

/**
 * The anonymous perimeter's scan of the client files a local host's image leaves out, which the
 * gateway serves to anonymous browsers. A content in `scanned` (the last scanned publication's) is
 * not scanned again. Throws the first KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN `secret-exclusion` refusal the host's scan of its
 * own assets throws; otherwise returns the contents now scanned, this publication's.
 */
export function scanGatewayClientFiles(
  publication: BoundProjectPublication,
  scanned: ReadonlySet<string>,
): ReadonlySet<string> {
  const clean = new Set<string>();
  for (const file of publication.material.files) {
    if (!gatewayOnlyClientFile(file)) continue;
    if (!scanned.has(file.digest) && !clean.has(file.digest)) {
      const bytes = file.encoding === "utf8" ? undefined : projectPublishedFileBytes(file);
      workCount("project-service.perimeter-client-scan");
      workCount(
        "project-service.perimeter-client-scan.bytes",
        bytes?.length ?? Buffer.byteLength(file.content),
      );
      const rejection = scanAnonymousSurface(
        bytes === undefined
          ? { text: file.content, field: "asset-body" }
          : { bytes, field: "asset-body" },
      );
      if (rejection !== undefined) {
        throw Object.assign(new Error(rejection.refusal.message), rejection.refusal);
      }
    }
    clean.add(file.digest);
  }
  return clean;
}

/**
 * The serving artifact a bind built from each accepted artifact (held by the publication reader
 * while a publication names it), with the asset entries it was built from. A bind of the same
 * accepted artifact with the identical retained entries (a successor whose server image did not
 * change, as on a text edit) takes that serving artifact again, so its image id is the one this
 * process computed for that object (`computeReleaseImage`, reused while its bytes are unchanged).
 */
const SERVING_OF_ACCEPTED = new WeakMap<
  VersionArtifact,
  { readonly assets: readonly ServingAsset[]; readonly serving: VersionArtifact }
>();

function servingArtifactFromAccepted(
  publication: BoundProjectPublication,
  tenantId: string,
  accepted: VersionArtifact,
  assets: readonly ServingAsset[],
): VersionArtifact {
  canonicalShapesForAcceptedArtifact(publication, accepted);
  if (accepted.tenantId !== tenantId) {
    throw productionHostActivationFault(
      "activation-tenant-mismatch",
      "accepted server artifact tenant differs from process tenant",
    );
  }
  const built = SERVING_OF_ACCEPTED.get(accepted);
  if (
    built !== undefined &&
    built.assets.length === assets.length &&
    built.assets.every((entry, index) => entry === assets[index])
  ) {
    workCount("project-service.serving-artifact.reused");
    return built.serving;
  }
  const serving = servingArtifactWithAssets(accepted, assets);
  SERVING_OF_ACCEPTED.set(accepted, Object.freeze({ assets, serving }));
  return serving;
}

/** Exact source-only image derived from the durable publication proof. */
export function productionHostSourceOnlyArtifact(
  publication: BoundProjectPublication,
  tenantId: string,
): VersionArtifact {
  if (publication.receipt.sourceOnly.schema === true) {
    throw productionHostActivationFault(
      "schema-bearing-shape",
      "source-only artifact construction refuses schema-bearing publications",
    );
  }
  return productionHostServingArtifact(publication, tenantId);
}

/**
 * The server NF record `recordId` names: the in-process issuer's, else the durable
 * publication's `server-data` files (after a restart, or in a process that did not prepare it),
 * which are then retained for this process's later successors.
 */
function serverRecordOfPublication(
  publication: BoundProjectPublication,
  recordId: string,
): IssuedServerRecord {
  const issued = issuedServerRecordOf(recordId);
  if (issued !== undefined) return issued;
  const stored = storedServerRecordOf(recordId, (id) => projectServerDataBytes(publication, id));
  retainIssuedServerRecord(stored);
  return stored;
}

type BoundProductionHostImage = Readonly<{
  readonly activationInput: ProductionHostActivationInput;
  readonly activationDigest: `b3:${string}`;
  readonly publication: BoundProjectPublication;
  readonly artifact: VersionArtifact;
  readonly releaseImageId: string;
  /** The server successor message for an artifact that names a server NF record. */
  readonly serverSuccessorBytes?: Uint8Array;
}>;

type BoundProductionHostActivation = BoundProductionHostImage &
  Readonly<{
    artifactBytes: Uint8Array;
    /** With `hostBase`: the ids the line references, which the host retains once it activates. */
    hostIds?: ReadonlySet<string>;
    bootEnvelope: SignedProductionHostBootEnvelopeV4;
    verificationKey: `ed25519:${string}`;
  }>;
type BoundProductionHostSuccessor = BoundProductionHostImage &
  Readonly<{
    channelActivation: ProductionHostChannelSuccessorV1;
    /**
     * The revision-4 wire against `base`, the ids the live host retains when the line is written,
     * and the ids it references, which the host retains once it activates.
     */
    hostLine: (base: ReadonlySet<string>) => {
      readonly wire: ProductionDeployArtifactWireV4;
      readonly ids: ReadonlySet<string>;
    };
  }>;

export function bindProductionHostActivationInput(
  input: ProductionHostActivationHandoff,
  transport: "channel",
): Promise<BoundProductionHostSuccessor>;
export function bindProductionHostActivationInput(
  input: ProductionHostActivationHandoff,
  transport?: "file",
): Promise<BoundProductionHostActivation>;
export function bindProductionHostActivationInput(
  input: ProductionHostActivationHandoff,
  transport: "file" | "channel" = "file",
): Promise<BoundProductionHostActivation | BoundProductionHostSuccessor> {
  return workTimedAsync("project-service.bind-production-host-activation", () =>
    bindProductionHostActivationInputUntimed(input, transport),
  );
}

async function bindProductionHostActivationInputUntimed(
  input: ProductionHostActivationHandoff,
  transport: "file" | "channel",
): Promise<BoundProductionHostActivation | BoundProductionHostSuccessor> {
  const activated = input.activation;
  const durable = activated.publication;
  const binding = ownBinding(
    {
      publicationRef: durable.receipt.publicationRef,
      acceptedVersionId: durable.receipt.versionId,
      acceptedHead: activated.selector.head,
      acceptedRevisionId: activated.selector.acceptedRevisionId,
      acceptedRecordId: activated.selector.acceptedRecordId,
    },
    "durable activation binding",
  );
  const manifest = ownBinding(input.candidateManifest, "candidate manifest");
  if (!sameBinding(binding, manifest)) {
    throw productionHostActivationFault(
      "candidate-manifest-mismatch",
      "publication binding differs from the exact candidate manifest",
    );
  }
  if (
    durable.receipt.publicationRef !== binding.publicationRef ||
    durable.receipt.versionId !== binding.acceptedVersionId
  ) {
    throw productionHostActivationFault(
      "durable-identity-mismatch",
      "publication binding differs from durable material",
    );
  }
  if (
    binding.acceptedRevisionId !== durable.receipt.acceptedRevisionId ||
    binding.acceptedHead.sessionId !== durable.receipt.acceptedHead.sessionId ||
    binding.acceptedHead.walEpoch !== durable.receipt.acceptedHead.walEpoch ||
    binding.acceptedHead.seq !== durable.receipt.acceptedHead.seq ||
    binding.acceptedHead.projectId !== durable.receipt.acceptedHead.projectId
  ) {
    throw productionHostActivationFault(
      "record-revision-head-mismatch",
      "publication binding differs from the durable activation selector",
    );
  }
  if (typeof input.processTenantId !== "string" || input.processTenantId.length === 0) {
    throw productionHostActivationFault(
      "activation-tenant-mismatch",
      "activation input tenant does not match the process tenant",
    );
  }
  if (input.processModuleId !== binding.acceptedVersionId) {
    throw productionHostActivationFault(
      "activation-module-mismatch",
      "activation input module does not match the active version",
    );
  }
  const accepted = acceptedServerArtifactFromPublication(durable);
  const expectedShapes = canonicalShapesForAcceptedArtifact(durable, accepted);
  if (
    !Array.isArray(input.canonicalShapes) ||
    canonicalPublicationJson(input.canonicalShapes) !== canonicalPublicationJson(expectedShapes)
  ) {
    throw productionHostActivationFault(
      "canonical-shape-mismatch",
      "canonical shapes differ from the durable publication",
    );
  }
  const canonicalShapes = Object.freeze(
    (input.canonicalShapes as readonly unknown[]).map((shape, index) =>
      ownShape(shape, `shapes[${index}]`),
    ),
  );
  const renames =
    input.renames === undefined ? undefined : ownActivationRenames(input.renames, "renames");
  // Renames name a transition from a predecessor; a first activation has none.
  if (renames !== undefined && input.previousPublication === undefined) {
    throw productionHostActivationFault(
      "malformed-activation-shape",
      "renames is invalid without a previous publication",
    );
  }
  const resolvedShapes =
    input.resolveShapeActivationRefs === undefined || canonicalShapes.length === 0
      ? canonicalShapes
      : await input.resolveShapeActivationRefs(
          accepted.entities ?? Object.freeze([]),
          canonicalShapes.map(({ entity, contentId }) => Object.freeze({ entity, contentId })),
          ...(renames === undefined ? [] : ([renames] as const)),
        );
  if (!Array.isArray(resolvedShapes) || resolvedShapes.length !== canonicalShapes.length) {
    throw productionHostActivationFault(
      "canonical-shape-mismatch",
      "resolved shape refs differ from the exact accepted entity roster",
    );
  }
  const shapes = Object.freeze(
    resolvedShapes.map((shape, index) => {
      const owned = ownShape(shape, `resolvedShapes[${index}]`);
      const expected = canonicalShapes[index];
      if (
        expected === undefined ||
        owned.entity !== expected.entity ||
        owned.contentId !== expected.contentId
      ) {
        throw productionHostActivationFault(
          "canonical-shape-mismatch",
          "resolved shape refs differ from the exact accepted entity/content identities",
        );
      }
      return owned;
    }),
  );
  const previous =
    input.previousPublication === undefined
      ? undefined
      : ownBinding(input.previousPublication, "previous publication binding");
  if ((previous === undefined) !== (input.previousShapes === undefined)) {
    throw productionHostActivationFault(
      "canonical-shape-mismatch",
      "previous publication and its exact shape identities must be supplied together",
    );
  }
  const previousShapes =
    input.previousShapes === undefined
      ? undefined
      : (() => {
          if (!Array.isArray(input.previousShapes)) {
            throw productionHostActivationFault(
              "canonical-shape-mismatch",
              "previous shapes are invalid",
            );
          }
          return Object.freeze(
            input.previousShapes.map((shape, index) => ownShape(shape, `previousShapes[${index}]`)),
          );
        })();
  const activationInput = Object.freeze({
    tenantId: input.processTenantId,
    moduleId: durable.receipt.versionId,
    shapes,
    ...(input.viewMode === undefined ? {} : { viewMode: input.viewMode }),
    acceptedSelector: Object.freeze({
      head: Object.freeze({
        sessionId: activated.selector.head.sessionId,
        walEpoch: activated.selector.head.walEpoch,
        seq: activated.selector.head.seq,
        projectId: activated.selector.head.projectId,
      }),
      acceptedRevisionId: activated.selector.acceptedRevisionId,
      acceptedRecordId: activated.selector.acceptedRecordId,
    }),
    ...(previous === undefined
      ? {}
      : {
          expectedPriorActivation: Object.freeze({
            moduleId: previous.acceptedVersionId,
            shapes: previousShapes!,
            acceptedSelector: Object.freeze({
              head: Object.freeze({ ...previous.acceptedHead }),
              acceptedRevisionId: previous.acceptedRevisionId,
              acceptedRecordId: previous.acceptedRecordId,
            }),
          }),
        }),
    ...(input.rowRules === undefined
      ? {}
      : { rowRules: ownActivationRowRules(input.rowRules, "rowRules") }),
    ...(renames === undefined ? {} : { renames }),
  });
  const targetModuleExecutorAbi = input.targetModuleExecutorAbi ?? MODULE_EXECUTOR_ENVIRONMENT_ABI;
  if (typeof targetModuleExecutorAbi !== "string" || targetModuleExecutorAbi.length === 0) {
    throw productionHostActivationFault(
      "malformed-activation-shape",
      "target module executor ABI is invalid",
    );
  }
  const servingAssets = publicationServingAssets(
    durable,
    input.servingAssetRevision,
    input.omitClientFiles,
  );
  const artifact = servingArtifactFromAccepted(
    durable,
    input.processTenantId,
    accepted,
    servingAssets,
  );
  const artifactPins = artifactPinsFromArtifact(artifact);
  // The accepted artifact travels as the publication's exact carrier bytes (already base64).
  const hostLine = (base: ReadonlySet<string>) =>
    encodeProductionDeployArtifactReferences(
      acceptedServerArtifactFileOf(durable).content,
      hostPiecesOf(durable),
      servingAssets,
      base,
    );
  // Under the loader's own ABI, the image computation is the one this process holds for the
  // serving artifact object; another ABI computes its own.
  const releaseImageId =
    targetModuleExecutorAbi === MODULE_EXECUTOR_ENVIRONMENT_ABI
      ? await releaseImageIdOfArtifact(artifact)
      : await productionDeployReleaseImageId(artifact, targetModuleExecutorAbi);
  // The image names its interpreted server code by record id; the record and units travel beside
  // it, directly on the live channel or signed by digest for a file launch. It comes from the
  // durable publication's server data; a missing one refuses KST_HISTORY_INTEGRITY_FAILED.
  const serverSuccessorBytes =
    artifact.serverRecordId === undefined
      ? undefined
      : encodeServerSuccessorOf({
          issued: serverRecordOfPublication(durable, artifact.serverRecordId),
          basis: input.serverSuccessorBasis ?? null,
          binding: Object.freeze({
            kind: "server" as const,
            sourceReleaseImageId: releaseImageId as Extract<
              Parameters<typeof encodeServerSuccessorOf>[0]["binding"],
              { readonly kind: "server" }
            >["sourceReleaseImageId"],
            acceptedSelector: Object.freeze({
              acceptedRevisionId: activated.selector.acceptedRevisionId,
              acceptedRecordId: activated.selector.acceptedRecordId,
            }),
          }),
        });
  const activationDigest = productionHostActivationDigest(activationInput);
  const image = Object.freeze({
    publication: durable,
    artifact,
    releaseImageId,
    ...(serverSuccessorBytes === undefined ? {} : { serverSuccessorBytes }),
    activationInput,
    activationDigest,
  });
  const publicationIdentity = Object.freeze({
    publicationRef: durable.receipt.publicationRef,
    publicationDigest: durable.material.publicationDigest,
    releaseImageId,
  });
  if (transport === "channel") {
    return Object.freeze({
      ...image,
      hostLine,
      channelActivation: Object.freeze({
        activationInput,
        activationDigest,
        artifactPins: artifactPins ?? null,
        launch: Object.freeze({ ...input.launch }),
        publication: publicationIdentity,
      }),
    });
  }
  const hostWire = input.hostBase === undefined ? undefined : hostLine(input.hostBase);
  const deployArtifactBytes =
    hostWire === undefined
      ? encodeProductionDeployArtifact(artifact)
      : Buffer.from(`${JSON.stringify(hostWire.wire)}\n`, "utf8");
  workCount("project-service.deploy-envelope-hash.bytes", deployArtifactBytes.length);
  const signed = signedEnvelope(
    input.publisher,
    activationInput,
    artifactPins,
    input.launch,
    Object.freeze({
      ...publicationIdentity,
      artifactDigest: productionDeployArtifactDigest(deployArtifactBytes),
      ...(serverSuccessorBytes === undefined
        ? {}
        : { serverSuccessorDigest: hashCanonicalId("b3:", serverSuccessorBytes) }),
    }),
  );
  return Object.freeze({
    ...image,
    artifactBytes: deployArtifactBytes,
    ...(hostWire === undefined ? {} : { hostIds: hostWire.ids }),
    ...signed,
  });
}
