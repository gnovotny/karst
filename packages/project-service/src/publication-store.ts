import {
  splitPublicationCheckpoint,
  expandPublicationCheckpoint,
} from "./publication-checkpoint-parts.js";
import {
  PROGRAM_STYLE_CORPUS_STORAGE_KEY,
  PROGRAM_STYLE_CORPUS_PATH,
  programStyleIndexPath,
  type ProgramStylePublicationV1,
} from "./program-styles.js";
import { isProjectEnvName } from "./project-env.js";
import { publicFileReservedHostPathV1 } from "@karst/app-host/reserved-host-paths";
import { hashCanonicalId } from "@karst/crypto";
import { reuseAssertEnabled, workCount } from "@karst/crypto/work";
import { BROWSER_SHELL_PUBLICATION_FILE_V4 } from "@karst/nf-core/browser-publication-v4";
import { libraryLinkClosureUrls, type EmittedModule } from "@karst/client-compiler/source-only";
import { emittedModuleMatchesHashV1 } from "@karst/client-compiler/session-compile";
import {
  clientDataUrl,
  clientModuleUrl,
  isClientModuleUrlOf,
  currentClientApplicationPlanV1,
  certifiedSourceTargetV1,
  decodeNativeSolidDataOperations,
  nativeSolidDataOperationsEntryDigestV1,
  nativeSolidDataOperationsPiecesV1,
  type NativeSolidDataOperationsPieceV1,
  decodeUiArtifactV1,
  uiPlanPartsV1,
  nfRecordIdBoundTo,
  nfUnitIdBoundTo,
  libraryBindingFromBytes,
  ecosystemLibraryIdsFromBytes,
  nativeListRoutesV1,
  nativeRecordRoutesV1,
  nativeServerIdentitiesV1,
  encodeCurrentClientApplicationPlanV1,
  encodeCertifiedSourceTargetV1,
  uiPlanImageDigestV1,
  runtimeSignalPlanV1,
  validateAcceptedProjectCorrespondence,
  encodeAuthoredSiteRef,
  type AuthoredSiteRef,
  type DirectProjectCorrespondenceV3,
  type CertifiedSourceTargetV1,
  type CurrentClientApplicationPlanV1,
  type ListRouteV1,
  type NativeRouterOutput,
  type RecordRouteV1,
  type NativeServerIdentitiesV1,
  type RuntimeSignalPlanV1,
  type UiPlanV1,
  type UiArtifactPieceV1,
  type ProjectCorrespondenceIndexV1,
  bindContentIdToBytes,
  contentIdBoundTo,
} from "@karst/atlas";
import {
  ACCEPTED_SERVER_ARTIFACT_INTERNAL_PATH,
  acceptedServerArtifactPieceSource,
  acceptedServerArtifactPiecesOf,
  decodeAcceptedServerArtifact,
  type AcceptedServerArtifactPiece,
  type AssetEntry,
  type VersionArtifact,
} from "@karst/app-host/publication";
import {
  deliveryInterpretedArtifactKindsV1,
  type AcceptedProjectHistoryReadOnly,
  type AcceptedProjectHistoryReadOnlyLoadedRevision,
} from "@karst/authoring/accepted-project-history";
import type {
  CertifiedClientRevisionPublicationOwnerV2,
  CompleteColdFactsV1,
  NativeAcceptedProjectHistory,
  PreparedRevisionHandoffV1,
  ProjectDeliveryIntentV4,
} from "@karst/authoring/project-session";
import {
  decodeClientRevisionClaimManifestV2,
  isAuthenticClientEmittedModuleV1,
  projectAssetContentIdV1,
} from "@karst/authoring/project-session";
import {
  decodeFinalStyleArtifactV1,
  encodeFinalStyleArtifactV1,
  finalStyleArtifactV1,
  finalStyleCssV1,
  finalStyleEmittedAssetManifestV1,
  isRetainedFinalStyleCanonicalValueV1,
  type FinalStyleArtifactV1,
} from "@karst/style-engine/final-style-codecs";
import type { FrozenProjectRuntimeInputs } from "./publication-frozen.js";
import { isProducedDeliveryArtifactV2 } from "./produced-delivery-artifact.js";
import {
  canonicalPublicationJson,
  snapshotCanonicalPublicationJson,
  frozenPublicationJsonSnapshot,
  projectPublicationDigestOf,
  deriveProjectPublicationReceipt,
  ownProjectPublicationReceipt,
  sameCanonicalPublicationValue,
  PROJECT_SOURCE_ONLY_ABSENCE,
  type ProjectContentDigest,
  type ProjectPublicationReceipt,
  type ProjectVersionId,
} from "./publication-receipt.js";
import {
  B3,
  ENC,
  HTTP_ENTRIES_SERVED_PATH,
  HTTP_ENTRIES_STORAGE_KEY,
  PUBLICATION_PIECES,
  RETAINED_TEXT_FILES,
  SERVER_DATA_STORAGE_PREFIX,
  SERVER_PIECE_FILE_BYTES,
  canonicalBase64Bytes,
  carriedArtifactIdOf,
  clientDataFile,
  exactRecord,
  historyCarriedDescriptors,
  historyCarriedFileRows,
  historyCarriedNfKinds,
  isProjectDebugArtifactPath,
  nfDataFiles,
  nfDataIdOf,
  ownFile,
  ownStorageKey,
  ownedPublications,
  ownedPublishedFiles,
  ownedPublishedJson,
  projectPublishedFileBytes,
  projectPublishedFileDescriptor,
  projectPublishedFileServedAsAsset,
  publicationArtifactDigests,
  publicationUiPlan,
  retainAcceptedServerArtifact,
  retainTextFile,
  revisionUiPlans,
  serverDataStorageKey,
  startPublicationBuild,
  byStorageKey,
  deliveryArtifactNow,
  descriptorBlocksOf,
  DESCRIPTOR_BLOCK_KIND,
  publicationMaterialDigestOf,
  type PublicationDescriptorBlock,
} from "./publication-reader.js";

type FinalLoadedAcceptedRevisionV2 = Extract<
  Awaited<ReturnType<NativeAcceptedProjectHistory["loadAcceptedRevision"]>>,
  { readonly kind: "loaded" }
>;

type RetainedLoadedAcceptedRevisionV2 = Pick<FinalLoadedAcceptedRevisionV2, "value" | "material">;

function sameCertifiedSourceTargetV1(
  left: CertifiedSourceTargetV1,
  right: CertifiedSourceTargetV1,
): boolean {
  return Buffer.from(encodeCertifiedSourceTargetV1(left)).equals(
    Buffer.from(encodeCertifiedSourceTargetV1(right)),
  );
}

function correspondenceForSourceTarget(
  value: unknown,
  sourceTarget: CertifiedSourceTargetV1,
): ProjectCorrespondenceIndexV1 | undefined {
  if (value === undefined) {
    if (sourceTarget.correspondenceId !== undefined) {
      throw new TypeError("successor publication lacks accepted correspondence");
    }
    return undefined;
  }
  if (sourceTarget.correspondenceId === undefined) {
    throw new TypeError("opening publication has unexpected correspondence");
  }
  const correspondence = validateAcceptedProjectCorrespondence(
    value as ProjectCorrespondenceIndexV1,
  );
  if (
    correspondence.correspondenceId !== sourceTarget.correspondenceId ||
    correspondence.nextRosterId !== sourceTarget.rosterId ||
    !sameFinalHead(correspondence.toHead, sourceTarget.head) ||
    correspondence.fromHead.sessionId !== sourceTarget.head.sessionId ||
    correspondence.fromHead.walEpoch !== sourceTarget.head.walEpoch ||
    correspondence.fromHead.seq + 1 !== sourceTarget.head.seq
  ) {
    throw new TypeError("accepted correspondence differs from publication successor identity");
  }
  return correspondence;
}

function sameCurrentClientApplicationPlanV1(
  left: CurrentClientApplicationPlanV1,
  right: CurrentClientApplicationPlanV1,
): boolean {
  return Buffer.from(encodeCurrentClientApplicationPlanV1(left)).equals(
    Buffer.from(encodeCurrentClientApplicationPlanV1(right)),
  );
}

export type ProjectPublishedFileRole =
  | "initial-html"
  | "browser-asset"
  | "client-module"
  | "client-data"
  | "client-debug"
  | "client-manifest"
  | "server-artifact"
  | "server-data"
  | "server-piece"
  | "style-corpus"
  | "http-entries"
  | "checkpoint-part";
export type ProjectPublishedFileEncoding = "utf8" | "base64";

export interface ProjectPublishedFile {
  readonly storageKey: string;
  readonly servedPath: string;
  readonly role: ProjectPublishedFileRole;
  readonly encoding: ProjectPublishedFileEncoding;
  readonly content: string;
  readonly digest: ProjectContentDigest;
}

/** Persisted form of one published file. Its bytes live in the content store under `digest`. */
export interface ProjectPublishedFileDescriptor {
  readonly storageKey: string;
  readonly servedPath: string;
  readonly role: ProjectPublishedFileRole;
  readonly encoding: ProjectPublishedFileEncoding;
  readonly digest: ProjectContentDigest;
  readonly byteLength: number;
}

export interface ProjectPublicationMaterial {
  readonly versionId: ProjectVersionId;
  readonly checkpointId: string;
  readonly files: readonly ProjectPublishedFile[];
  readonly publicationDigest: ProjectContentDigest;
}

/** The canonical checkpoint is retained as the publication's immutable archive. */
export interface BoundProjectPublication {
  readonly receipt: ProjectPublicationReceipt;
  readonly checkpoint: Readonly<Record<string, unknown>>;
  readonly material: ProjectPublicationMaterial;
}

/**
 * A server-owned UI publication's handoff from the previous release, computed when it is built:
 * each server site of the previous release's UI plan paired with its successor, by the accepted
 * correspondence's authored-site rows. Serving reads these pairs, not the correspondence; it is
 * never part of the checkpoint.
 */
export interface PublicationUiHandoffV1 {
  /** The previous release's `material.publicationDigest`; any other predecessor has no handoff. */
  readonly previous: ProjectContentDigest;
  readonly previousRosterId: `b3:${string}`;
  readonly nextRosterId: `b3:${string}`;
  readonly correspondingServerSites: readonly Readonly<{
    previous: AuthoredSiteRef;
    next: AuthoredSiteRef;
  }>[];
}

/** A Frame repaints server sites, so a certified break is a valid site address pair. */
export function correspondingServerSitePairs(
  previous: Readonly<{ sites: readonly Readonly<{ placement: string; site: AuthoredSiteRef }>[] }>,
  next: Readonly<{ sites: readonly Readonly<{ placement: string; site: AuthoredSiteRef }>[] }>,
  rows: readonly (
    | Readonly<{ kind: "preserve" | "break"; previous: AuthoredSiteRef; next: AuthoredSiteRef }>
    | Readonly<{ kind: "remove"; previous: AuthoredSiteRef }>
    | Readonly<{ kind: "add"; next: AuthoredSiteRef }>
  )[],
): PublicationUiHandoffV1["correspondingServerSites"] | null {
  const key = (ref: AuthoredSiteRef): string =>
    Buffer.from(encodeAuthoredSiteRef(ref)).toString("base64");
  const previousSites = previous.sites.filter((site) => site.placement === "server");
  const nextSites = next.sites.filter((site) => site.placement === "server");
  const previousKeys = new Set(previousSites.map((site) => key(site.site)));
  const nextKeys = new Set(nextSites.map((site) => key(site.site)));
  if (previousKeys.size !== previousSites.length || nextKeys.size !== nextSites.length) return null;
  const successors = new Map<string, AuthoredSiteRef>();
  const usedNext = new Set<string>();
  for (const row of rows) {
    const from = "previous" in row ? key(row.previous) : null;
    const to = "next" in row ? key(row.next) : null;
    const touchesServer =
      (from !== null && previousKeys.has(from)) || (to !== null && nextKeys.has(to));
    if (!touchesServer) continue;
    if (
      (row.kind !== "preserve" && row.kind !== "break") ||
      from === null ||
      to === null ||
      !previousKeys.has(from) ||
      !nextKeys.has(to) ||
      successors.has(from) ||
      usedNext.has(to)
    )
      return null;
    successors.set(from, row.next);
    usedNext.add(to);
  }
  if (successors.size !== previousKeys.size || usedNext.size !== nextKeys.size) return null;
  return Object.freeze(
    previousSites.map((site) =>
      Object.freeze({
        previous: site.site,
        next: successors.get(key(site.site))!,
      }),
    ),
  );
}

/**
 * The handoff from the previous release to a publication with UI plan `next`, or undefined when
 * either plan is not server-owned, the correspondence does not run from exactly the previous
 * release's head and roster to `next`'s roster, or a server site lacks its pair.
 */
export function publicationUiHandoffV1(
  previous: Readonly<{
    publicationDigest: ProjectContentDigest;
    acceptedHead: unknown;
    plan: UiPlanV1 | null;
  }>,
  next: UiPlanV1 | null,
  index: ProjectCorrespondenceIndexV1,
  rows: Parameters<typeof correspondingServerSitePairs>[2],
): PublicationUiHandoffV1 | undefined {
  if (
    previous.plan === null ||
    previous.plan.entry.client !== null ||
    next === null ||
    next.entry.client !== null ||
    index.previousRosterId !== previous.plan.sourceRosterId ||
    index.nextRosterId !== next.sourceRosterId ||
    canonicalPublicationJson(index.fromHead) !== canonicalPublicationJson(previous.acceptedHead)
  )
    return undefined;
  const pairs = correspondingServerSitePairs(previous.plan, next, rows);
  return pairs === null
    ? undefined
    : Object.freeze({
        previous: previous.publicationDigest,
        previousRosterId: index.previousRosterId,
        nextRosterId: index.nextRosterId,
        correspondingServerSites: pairs,
      });
}

export interface FinalProjectPublicationCheckpointV6 {
  readonly revision: 6;
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly sourceManifestId: `sm1_b3:${string}`;
  readonly projectAssetManifestId: `pam1_b3:${string}`;
  readonly normalizedProjectRevisionId: `npr2_b3:${string}`;
  readonly sourceTarget: CertifiedSourceTargetV1;
  readonly applicationPlan: CurrentClientApplicationPlanV1;
  readonly signalPlan: RuntimeSignalPlanV1;
  readonly clientClaimManifestId: `b3:${string}`;
  readonly clientClaimManifestBytesBase64: string;
  readonly projectId: `npr2_b3:${string}`;
  readonly epoch: string;
  readonly carrier: Readonly<{ readonly path: string; readonly moduleId: string }>;
  readonly entry: string;
  readonly projectAssets: readonly Readonly<{
    readonly path: string;
    readonly contentId: string;
    readonly digest: `b3:${string}`;
    readonly byteLength: number;
    readonly mimeType: string;
  }>[];
  readonly styleAuthority: unknown;
  readonly style: Readonly<{
    readonly selectedEntries: readonly string[];
    readonly graphId: string;
    readonly compileInputId: `sci2_b3:${string}`;
    readonly artifactBytesBase64: string;
  }>;
  readonly frozenSources: readonly Readonly<{
    readonly kind: "asset";
    readonly contentId: string;
    readonly mimeType: string;
  }>[];
  /** {@link projectPublicationEnvironmentNames}. */
  readonly environmentNames: readonly string[];
}

/** One content-addressed client data artifact: `id` is the unit id or NF record id of `bytes`. */
export interface ProjectClientDataArtifact {
  readonly id: string;
  readonly bytes: Uint8Array;
}

export interface ProjectInterpretedClientPublicationV1 {
  /** The NF record the revision manifest names; it must be one of `artifacts`. */
  readonly recordId: string;
  readonly artifacts: readonly ProjectClientDataArtifact[];
}

/**
 * Interpreted server code: the NF record the server image names
 * by `serverRecordId` and every unit it names, published under the non-served role
 * `server-data` so host-side readers load them from the durable publication.
 */
export interface ProjectInterpretedServerPublicationV1 {
  readonly recordId: string;
  readonly artifacts: readonly ProjectClientDataArtifact[];
}

const SERVER_DATA_SERVED_PREFIX = "/__karst/internal/server/interpreted/";

/** Storage key prefix of the accepted server artifact's pieces; never served to a browser. */
const SERVER_PIECE_STORAGE_PREFIX = "server/pieces/";

/**
 * The gateway's routing view of an image's HTTP method table: each entry's
 * method and served pattern. It is published beside the accepted server artifact whose table it
 * projects, bound by the release's artifact digests, and never served. The host dispatches from
 * the image's own table; the gateway only decides which requests to forward.
 */
export interface ProjectPublishedHttpEntriesV1 {
  readonly revision: 1;
  readonly structureVersion: string;
  readonly entries: readonly Readonly<{ method: string; path: string }>[];
}

function publishedHttpEntriesOf(
  table: NonNullable<VersionArtifact["httpEntries"]>,
): ProjectPublishedHttpEntriesV1 {
  return Object.freeze({
    revision: 1 as const,
    structureVersion: table.structureVersion,
    entries: Object.freeze(
      table.entries.map((entry) => Object.freeze({ method: entry.method, path: entry.path })),
    ),
  });
}

const SERVER_PIECE_SERVED_PREFIX = "/__karst/internal/server/pieces/";

function serverPieceStorageKey(id: string): string {
  return `${SERVER_PIECE_STORAGE_PREFIX}${id.replace(":", "-")}.json`;
}

/**
 * The file of each immutable piece, so an unchanged piece keeps its file across publications. UI
 * pieces are retained objects whose `bytes` getter returns a fresh copy, so they are found by
 * piece; other pieces may be new carriers of a retained byte array, so they are found by bytes.
 */
const SERVER_PIECE_FILES = new WeakMap<AcceptedServerArtifactPiece, ProjectPublishedFile>();
const SERVER_PIECE_FILES_BY_BYTES = new WeakMap<Uint8Array, ProjectPublishedFile>();

/** The published file of one accepted server artifact piece; its digest is the piece id. */
function publishedServerPieceFile(piece: AcceptedServerArtifactPiece): ProjectPublishedFile {
  const retained = SERVER_PIECE_FILES.get(piece);
  if (retained !== undefined && retained.digest === piece.id) return retained;
  const bytes = piece.bytes;
  const known = SERVER_PIECE_FILES_BY_BYTES.get(bytes);
  if (known !== undefined && known.digest === piece.id) {
    SERVER_PIECE_FILES.set(piece, known);
    return known;
  }
  const key = serverPieceStorageKey(piece.id);
  // A JSON piece and the UI carrier are text; a binary byte field (the native data operations)
  // is carried as base64. Either form holds exactly the bytes its digest names.
  let text: string | undefined;
  try {
    text = DEC.decode(bytes);
  } catch {
    /* not UTF-8 */
  }
  const file: ProjectPublishedFile = Object.freeze({
    storageKey: key,
    servedPath: `${SERVER_PIECE_SERVED_PREFIX}${key.slice(SERVER_PIECE_STORAGE_PREFIX.length)}`,
    role: "server-piece" as const,
    ...(text === undefined
      ? { encoding: "base64" as const, content: Buffer.from(bytes).toString("base64") }
      : { encoding: "utf8" as const, content: text }),
    // The piece id is the plain content id of its bytes, hashed when they were encoded or verified.
    digest: piece.id as ProjectContentDigest,
  });
  ownedPublishedFiles.add(file);
  SERVER_PIECE_FILE_BYTES.set(file, bytes);
  SERVER_PIECE_FILES.set(piece, file);
  SERVER_PIECE_FILES_BY_BYTES.set(bytes, file);
  // Delivery owners take the bytes by reference.
  bindContentIdToBytes(bytes, piece.id);
  return file;
}

/**
 * The project asset a published file serves, or undefined: a `public/` file under
 * `project-assets/`, or a compiled style asset whose route ends in its project content id. Its
 * bytes are that asset's, which accepted history holds once in the asset's own object, so a
 * serving publication carries no piece for it.
 */
function servedProjectAssetOf(file: {
  readonly role?: unknown;
  readonly storageKey?: unknown;
}): { readonly path: string } | { readonly contentId: string } | undefined {
  if (file.role !== "browser-asset" || typeof file.storageKey !== "string") return undefined;
  if (file.storageKey.startsWith("project-assets/"))
    return { path: `public/${file.storageKey.slice("project-assets/".length)}` };
  if (file.storageKey.startsWith("__karst/style/"))
    return { contentId: `pa1_b3:${file.storageKey.slice(file.storageKey.lastIndexOf("/") + 1)}` };
  return undefined;
}

export interface FinalBoundProjectPublicationInputV2 {
  readonly programStyle?: ProgramStylePublicationV1;
  readonly occurrence: Readonly<{
    readonly head: ProjectDeliveryIntentV4["head"];
    readonly acceptedRevisionId: `apr2_b3:${string}`;
    readonly acceptedTransitionId: CertifiedSourceTargetV1["acceptedTransitionId"];
    readonly rosterId: CertifiedSourceTargetV1["rosterId"];
    readonly sourceManifestId: `sm1_b3:${string}`;
    readonly projectAssetManifestId: `pam1_b3:${string}`;
    readonly normalizedProjectRevisionId: `npr2_b3:${string}`;
  }>;
  readonly client: CertifiedClientRevisionPublicationOwnerV2;
  /** The installed-library modules the client's library link modules load. */
  readonly libraryModules?: readonly EmittedModule[];
  /**
   * Interpreted client code: the canonical JSON artifacts (units and the NF record) to
   * publish at their content URLs, and the id of the record the revision manifest names.
   */
  readonly interpreted?: ProjectInterpretedClientPublicationV1;
  /** Required exactly when the server artifact names a `serverRecordId`. */
  readonly serverInterpreted?: ProjectInterpretedServerPublicationV1;
  readonly sourceTarget: CertifiedSourceTargetV1;
  readonly correspondence?: DirectProjectCorrespondenceV3;
  /** The release served when this one is built: a UI handoff is computed from it. */
  readonly previous?: BoundProjectPublication;
  readonly applicationPlan: CurrentClientApplicationPlanV1;
  readonly signalPlan: RuntimeSignalPlanV1;
  readonly removedSlots: readonly string[];
  readonly serverArtifact: Readonly<{ readonly id: `b3:${string}`; readonly bytes: Uint8Array }>;
  /** The pieces of server artifact bytes this process did not encode or decode. */
  readonly serverArtifactPieces?: readonly AcceptedServerArtifactPiece[];
  readonly facts: Pick<CompleteColdFactsV1, "source" | "assets" | "normalized">;
  readonly style: PreparedRevisionHandoffV1["style"];
  readonly selectedCssEntries: readonly string[];
  readonly styleAuthority: unknown;
  readonly runtimeInputs: FrozenProjectRuntimeInputs;
  /** `execution.reactiveJournal` of the accepted admission configuration. */
  readonly reactiveJournal?: true;
}

/** Post-WAL selector for making an immutable publication serveable. */
export interface ProjectPublicationActivationSelector {
  readonly head: ProjectDeliveryIntentV4["head"];
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly acceptedRecordId: `aprr3_b3:${string}`;
}

/** A publication and the exact accepted selector it is activated under. */
export interface ProjectPublicationActivationBinding {
  readonly publication: BoundProjectPublication;
  readonly selector: ProjectPublicationActivationSelector;
}

const retainedExpandedCheckpoints = new Map<
  ProjectContentDigest,
  FinalProjectPublicationCheckpointV6
>();

/**
 * The environment names a publication's code reads with a literal key, sorted and unique, that a
 * `.env` line can set ({@link isProjectEnvName}): publication collected them from its owners'
 * compile facts ({@link publicationEnvironmentNamesV1}) and the archive stores them, so a restored
 * publication has them and reading them parses no code.
 */
export function projectPublicationEnvironmentNames(
  publication: BoundProjectPublication,
): readonly string[] {
  const owned = ownedPublications.get(publication);
  if (owned === undefined) throw new TypeError("environment names require an owned publication");
  return owned.environmentNames;
}

/**
 * The environment names a publication lists: what its server artifact's code reads (native
 * modules and interpreted server units, `VersionArtifact.environmentNames`) and what its client
 * code reads (compiled chunks and client NF units, the client owner's `environmentNames`), without
 * a name `.env` cannot set (`process.env["x-api-key"]`, an over-long or a reserved name), since no
 * Secrets save could supply it. Server code exists exactly when the artifact carries
 * `serverModules` or `serverRecordId`; such an artifact without its names refuses, so a publication
 * never lists no names for code it did not scan.
 */
export function publicationEnvironmentNamesV1(
  server: Pick<VersionArtifact, "environmentNames" | "serverModules" | "serverRecordId">,
  client: Pick<CertifiedClientRevisionPublicationOwnerV2, "environmentNames">,
): readonly string[] {
  if (
    server.environmentNames === undefined &&
    (server.serverModules !== undefined || server.serverRecordId !== undefined)
  )
    throw new TypeError("accepted server artifact lacks its environment names");
  if (!Array.isArray(client.environmentNames))
    throw new TypeError("client publication lacks its environment names");
  return Object.freeze(
    [...new Set([...(server.environmentNames ?? []), ...client.environmentNames])]
      .filter(isProjectEnvName)
      .sort(),
  );
}

export function projectPublicationApplicationPlan(
  publication: BoundProjectPublication,
): CurrentClientApplicationPlanV1 {
  const checkpoint = ownedPublications.get(publication)?.checkpoint;
  if (checkpoint === undefined)
    throw new TypeError("application plan requires an owned publication");
  return checkpoint.applicationPlan;
}

/** The descriptor-block representation a history serving contract holds. */
async function publicationByDescriptorBlocks(publication: BoundProjectPublication) {
  const blocks = await descriptorBlocks(publication);
  const { artifactDigests: _artifactDigests, ...receipt } = publication.receipt;
  return {
    receipt,
    checkpoint: publication.checkpoint,
    material: {
      versionId: publication.material.versionId,
      checkpointId: publication.material.checkpointId,
      descriptorBlockIds: blocks.map((block) => block.piece.id),
      publicationDigest: publication.material.publicationDigest,
    },
  };
}

const publicationDescriptorBlocks = new WeakMap<
  BoundProjectPublication,
  Promise<readonly PublicationDescriptorBlock[]>
>();

function descriptorBlocks(
  publication: BoundProjectPublication,
): Promise<readonly PublicationDescriptorBlock[]> {
  const known = publicationDescriptorBlocks.get(publication);
  if (known !== undefined) return known;
  const pending = Promise.resolve(descriptorBlocksOf([], publication.material.files, []));
  publicationDescriptorBlocks.set(publication, pending);
  return pending;
}

/** A publication's files sorted by storage key and owned, with the indexes a next build lists against. */
export interface ListedPublicationFiles {
  readonly files: readonly ProjectPublishedFile[];
  readonly members: ReadonlySet<ProjectPublishedFile>;
  readonly byKey: ReadonlyMap<string, ProjectPublishedFile>;
  readonly servedPaths: ReadonlySet<string>;
  readonly blocks: readonly PublicationDescriptorBlock[];
}

export type PublicationFileBasis =
  | ListedPublicationFiles
  | Readonly<{
      files: readonly ProjectPublishedFile[];
      blocks: readonly PublicationDescriptorBlock[];
    }>;

/**
 * What the next build lists its files against: for final publications the last one this process
 * built or read from accepted history (indexed when a build first uses it), for provisional ones
 * the last provisional one. It only saves work: over any basis, or none, a build lists the same
 * files and blocks.
 */
const finalFileBasis: { current?: PublicationFileBasis } = {};
const provisionalFileBasis: { current?: PublicationFileBasis } = {};

function listedBasis(holder: {
  current?: PublicationFileBasis;
}): ListedPublicationFiles | undefined {
  const basis = holder.current;
  if (basis === undefined || "members" in basis) return basis;
  const listed: ListedPublicationFiles = Object.freeze({
    files: basis.files,
    members: new Set(basis.files),
    byKey: new Map(basis.files.map((file) => [file.storageKey, file])),
    servedPaths: new Set(basis.files.map((file) => file.servedPath)),
    blocks: basis.blocks,
  });
  holder.current = listed;
  return listed;
}

/**
 * `built` sorted by storage key, each file's path and shape checked and its storage key and served
 * path unique, with its descriptor blocks. The basis files are checked and unique among
 * themselves, so only the files the basis lacks are checked and placed. A built list the basis
 * path cannot place (a file listed twice, a collision, a malformed file) is listed cold, which
 * refuses it as it always has. @internal Exported for its tests.
 */
export function listedPublicationFiles(
  built: readonly ProjectPublishedFile[],
  holder: { current?: PublicationFileBasis },
): ListedPublicationFiles {
  const basis = listedBasis(holder);
  const over = basis === undefined ? undefined : listedOverBasis(built, basis);
  if (over !== undefined) workCount("project-service.publication-files.listed-over-basis");
  const listed = over ?? listedCold(built);
  holder.current = listed;
  if (basis !== undefined && reuseAssertEnabled()) {
    const cold = listedCold(built);
    if (
      cold.files.some((file, index) => file !== listed.files[index]) ||
      cold.files.length !== listed.files.length ||
      cold.blocks.map((block) => block.piece.id).join() !==
        listed.blocks.map((block) => block.piece.id).join()
    )
      throw new TypeError("publication files listed over a basis differ from a cold listing");
  }
  return listed;
}

function listedCold(built: readonly ProjectPublishedFile[]): ListedPublicationFiles {
  const files = [...built].sort(byStorageKey);
  // Routes come from admitted inputs, so each file's path and shape is checked (once per frozen
  // file); storage keys and served paths name files, so equal outputs of two inputs would collide.
  files.forEach((file, index) => ownFile(file, index));
  const byKey = new Map<string, ProjectPublishedFile>();
  const servedPaths = new Set<string>();
  for (const [index, file] of files.entries()) {
    if (index > 0 && files[index - 1]!.storageKey === file.storageKey) {
      throw new TypeError("material files must be unique and sorted by storageKey");
    }
    if (servedPaths.has(file.servedPath))
      throw new TypeError("material served paths must be unique");
    servedPaths.add(file.servedPath);
    byKey.set(file.storageKey, file);
  }
  return Object.freeze({
    files: Object.freeze(files),
    members: new Set(files),
    byKey,
    servedPaths,
    blocks: descriptorBlocksOf([], files, []),
  });
}

function listedOverBasis(
  built: readonly ProjectPublishedFile[],
  basis: ListedPublicationFiles,
): ListedPublicationFiles | undefined {
  const members = new Set(built);
  if (members.size !== built.length) return undefined;
  const added = built.filter((file) => !basis.members.has(file)).sort(byStorageKey);
  const kept: ProjectPublishedFile[] = [];
  const removed: ProjectPublishedFile[] = [];
  for (const file of basis.files) (members.has(file) ? kept : removed).push(file);
  try {
    for (const file of added) ownFile(file, 0);
  } catch {
    return undefined;
  }
  const byKey = new Map(basis.byKey);
  const servedPaths = new Set(basis.servedPaths);
  for (const file of removed) {
    byKey.delete(file.storageKey);
    servedPaths.delete(file.servedPath);
  }
  for (const file of added) {
    if (byKey.has(file.storageKey) || servedPaths.has(file.servedPath)) return undefined;
    byKey.set(file.storageKey, file);
    servedPaths.add(file.servedPath);
  }
  // Both lists are sorted by storage key: merge them.
  const files: ProjectPublishedFile[] = [];
  let next = 0;
  for (const file of kept) {
    while (next < added.length && added[next]!.storageKey < file.storageKey)
      files.push(added[next++]!);
    files.push(file);
  }
  while (next < added.length) files.push(added[next++]!);
  return Object.freeze({
    files: Object.freeze(files),
    members,
    byKey,
    servedPaths,
    blocks: descriptorBlocksOf(basis.blocks, added, removed),
  });
}

type VerifiedDescriptorBlock = Readonly<{
  prefix: number;
  files: readonly ProjectPublishedFileDescriptor[];
}>;

/**
 * Own one immutable block independently of the publication selecting it. Blocks are accepted
 * history sidecars, whose bytes history hashed against their id when it loaded them.
 */
function decodeDescriptorBlock(bytes: Uint8Array | undefined): VerifiedDescriptorBlock {
  if (bytes === undefined) throw new TypeError("retained descriptor block is missing");
  const text = DEC.decode(bytes);
  const envelope = exactRecord(
    JSON.parse(text),
    ["kind", "revision", "value"],
    "retained descriptor block",
  );
  if (
    envelope.kind !== DESCRIPTOR_BLOCK_KIND ||
    envelope.revision !== 1 ||
    canonicalPublicationJson(envelope) !== text
  ) {
    throw new TypeError("retained descriptor block is not canonical");
  }
  const block = exactRecord(envelope.value, ["prefix", "files"], "retained descriptor block value");
  if (
    typeof block.prefix !== "number" ||
    !Number.isInteger(block.prefix) ||
    block.prefix < 0 ||
    block.prefix > 255 ||
    !Array.isArray(block.files) ||
    block.files.length === 0
  ) {
    throw new TypeError("retained descriptor block prefix or order is invalid");
  }
  let previousKey: string | undefined;
  const files = block.files.map((value: unknown) => {
    if (!Array.isArray(value) || value.length !== 6)
      throw new TypeError("retained descriptor block file is not a row");
    const [storageKey, servedPath, role, encoding, digest, byteLength] = value as unknown[];
    const key = ownStorageKey(storageKey);
    if (previousKey !== undefined && previousKey >= key) {
      throw new TypeError("retained descriptor storage keys are not unique and sorted");
    }
    if (
      typeof digest !== "string" ||
      !B3.test(digest) ||
      Number.parseInt(digest.slice(3, 5), 16) !== block.prefix
    ) {
      throw new TypeError("retained descriptor digest differs from its block prefix");
    }
    // One spelling: a served path that follows from the storage key is written as null.
    if (servedPath !== null && (typeof servedPath !== "string" || servedPath === `/${key}`))
      throw new TypeError("retained descriptor served path is not canonical");
    previousKey = key;
    return Object.freeze({
      storageKey: key,
      servedPath: servedPath ?? `/${key}`,
      role,
      encoding,
      digest,
      byteLength,
    }) as unknown as ProjectPublishedFileDescriptor;
  });
  return Object.freeze({ prefix: block.prefix, files: Object.freeze(files) });
}

/** The descriptor codec of a history serving contract; identities remain exact. */
function publicationFromDescriptorBlocks(
  value: unknown,
  blockOf: (id: `b3:${string}`) => VerifiedDescriptorBlock,
) {
  const publication = exactRecord(
    value,
    ["receipt", "checkpoint", "material"],
    "retained publication",
  );
  const material = exactRecord(
    publication.material,
    ["versionId", "checkpointId", "descriptorBlockIds", "publicationDigest"],
    "retained publication material",
  );
  if (!Array.isArray(material.descriptorBlockIds) || material.descriptorBlockIds.length > 256) {
    throw new TypeError("retained publication descriptor block ids are invalid");
  }
  const ids = material.descriptorBlockIds.map((id: unknown) => {
    if (typeof id !== "string" || !B3.test(id))
      throw new TypeError("retained descriptor block id is invalid");
    return id as `b3:${string}`;
  });
  const blocks = ids.map(blockOf);
  const files: ProjectPublishedFileDescriptor[] = [];
  const keys = new Set<string>();
  let previousPrefix = -1;
  for (const block of blocks) {
    if (block.prefix <= previousPrefix)
      throw new TypeError("retained descriptor block prefix or order is invalid");
    previousPrefix = block.prefix;
    for (const file of block.files) {
      if (keys.has(file.storageKey))
        throw new TypeError("retained descriptor storage keys are not unique and sorted");
      keys.add(file.storageKey);
      files.push(file);
    }
  }
  files.sort((a, b) => (a.storageKey < b.storageKey ? -1 : a.storageKey > b.storageKey ? 1 : 0));
  if (
    publication.receipt === null ||
    typeof publication.receipt !== "object" ||
    Array.isArray(publication.receipt) ||
    Object.hasOwn(publication.receipt, "artifactDigests")
  ) {
    throw new TypeError("retained publication receipt is invalid");
  }
  return {
    receipt: { ...publication.receipt, artifactDigests: publicationArtifactDigests(files) },
    checkpoint: publication.checkpoint,
    material: {
      versionId: material.versionId,
      checkpointId: material.checkpointId,
      publicationDigest: material.publicationDigest,
      files,
    },
  };
}

/**
 * The inline publication value named by `value` (a by-reference publication), with each
 * file's bytes supplied by `bytesOf`: accepted history sidecars, which history hashed against
 * their ids, so owning the result checks shapes but hashes no row again.
 */
function inlinePublication(
  value: unknown,
  at: string,
  bytesOf: (descriptor: Readonly<Record<string, unknown>>) => Uint8Array | undefined,
  nfKindOf: (id: string) => NfDataBinding["kind"] | undefined,
): unknown {
  const record = exactRecord(value, ["receipt", "checkpoint", "material"], at);
  const material = exactRecord(
    record.material,
    ["versionId", "checkpointId", "files", "publicationDigest"],
    `${at} material`,
  );
  if (!Array.isArray(material.files)) throw new TypeError(`${at} files are invalid`);
  const files = material.files.map((descriptor: unknown, index) => {
    const keys = ["storageKey", "servedPath", "role", "encoding", "digest", "byteLength"];
    const inline =
      descriptor !== null && typeof descriptor === "object" && Object.hasOwn(descriptor, "content");
    const row = exactRecord(
      descriptor,
      inline ? [...keys, "content"] : keys,
      `${at} files[${index}]`,
    );
    if (
      typeof row.digest !== "string" ||
      !B3.test(row.digest) ||
      (row.encoding !== "utf8" && row.encoding !== "base64")
    ) {
      throw new TypeError(`${at} files[${index}] identity is invalid`);
    }
    if (inline) {
      const { byteLength, ...file } = row;
      if (
        typeof file.content !== "string" ||
        projectPublishedFileDescriptor(file as unknown as ProjectPublishedFile).byteLength !==
          byteLength
      ) {
        throw new TypeError(`${at} files[${index}] content differs from its length`);
      }
      historyCarriedFileRows.set(file, undefined);
      return file;
    }
    const bytes = bytesOf(row);
    if (bytes === undefined) throw new TypeError(`publication content ${row.digest} is missing`);
    if (bytes.byteLength !== row.byteLength) {
      throw new TypeError(`publication content ${row.digest} differs from its length`);
    }
    const { byteLength: _byteLength, ...file } = row;
    const inlined = {
      ...file,
      content: row.encoding === "utf8" ? DEC.decode(bytes) : Buffer.from(bytes).toString("base64"),
    };
    historyCarriedFileRows.set(inlined, bytes);
    historyCarriedDescriptors.set(inlined, row as unknown as ProjectPublishedFileDescriptor);
    const kind =
      row.role === "client-data" || row.role === "server-data"
        ? nfKindOf(carriedArtifactIdOf(row))
        : undefined;
    if (kind !== undefined) historyCarriedNfKinds.set(inlined, kind);
    return inlined;
  });
  return {
    receipt: record.receipt,
    checkpoint: record.checkpoint,
    material: { ...material, files },
  };
}

export interface NfDataBinding {
  readonly id: string;
  /** A unit or record (domain-separated id), or a record's host-binding part (plain content id). */
  readonly kind: "unit" | "record" | "part";
}

const authenticDebugFiles = new WeakMap<
  NonNullable<EmittedModule["debugArtifacts"]>[number],
  ProjectPublishedFile
>();
const debugMapSources = new WeakMap<ProjectPublishedFile, readonly string[]>();
/** The debug map path a frozen client module's source annotation names, or null without one. */
const moduleDebugMaps = new WeakMap<ProjectPublishedFile, string | null>();
interface RetainedServingContract {
  readonly browserShellRuntimeId: string;
  readonly clientArtifactId: string;
  readonly projectId: string;
  readonly publication: BoundProjectPublication;
  readonly serverArtifactId: string;
  readonly styleArtifactId: string | null;
}
const retainedServingContracts = new Map<
  string,
  Readonly<{
    bytes: Uint8Array;
    value: RetainedServingContract;
  }>
>();

const DEC = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function sameFinalHead(
  left: ProjectDeliveryIntentV4["head"],
  right: ProjectDeliveryIntentV4["head"],
): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.walEpoch === right.walEpoch &&
    left.seq === right.seq &&
    left.projectId === right.projectId
  );
}

function exactStringArray(value: unknown, at: string): readonly string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new TypeError(`${at} must be a string array`);
  }
  return Object.freeze([...(value as string[])]);
}

/**
 * The bytes published at the client data URL of `id` (a unit id or NF record id), or
 * `undefined` when the publication holds none. The bytes are as stored; the reader verifies `id`
 * against them, or reads them with `projectClientNfData`.
 */
export function projectClientDataBytes(
  publication: BoundProjectPublication,
  id: string,
): Uint8Array | undefined {
  const file = clientDataFile(publication, id);
  return file === undefined ? undefined : projectPublishedFileBytes(file);
}

/** A UTF-8 file's text as stored; a base64 file's bytes decoded (without fatal errors). */
function publishedFileText(file: ProjectPublishedFile): string {
  return file.encoding === "utf8"
    ? file.content
    : DEC_LENIENT.decode(projectPublishedFileBytes(file));
}
const DEC_LENIENT = new TextDecoder();

export async function projectDeliveryArtifactWithId(
  kind: string,
  value: unknown,
): Promise<ReturnType<typeof deliveryArtifactNow>> {
  return deliveryArtifactNow(kind, value);
}

const BROWSER_SHELL_STORAGE_KEYS = new Set<string>([
  BROWSER_SHELL_PUBLICATION_FILE_V4.indexHtml.storageKey,
  BROWSER_SHELL_PUBLICATION_FILE_V4.shellJavaScript.storageKey,
  BROWSER_SHELL_PUBLICATION_FILE_V4.bootGuard.storageKey,
  BROWSER_SHELL_PUBLICATION_FILE_V4.shellCss.storageKey,
]);

/** Per publication: its delivery build and its serving contract both name it. */
const BROWSER_SHELL_ARTIFACTS = new WeakMap<
  BoundProjectPublication,
  ReturnType<typeof projectDeliveryArtifactWithId>
>();

export function projectBrowserShellRuntimeArtifact(publication: BoundProjectPublication) {
  let artifact = BROWSER_SHELL_ARTIFACTS.get(publication);
  if (artifact === undefined) {
    artifact = projectDeliveryArtifactWithId("project-browser-shell-runtime-v1", {
      browserShellDigest: publication.receipt.compilerInputs.browserShellDigest,
      files: publication.material.files.filter((file) =>
        BROWSER_SHELL_STORAGE_KEYS.has(file.storageKey),
      ),
    });
    BROWSER_SHELL_ARTIFACTS.set(publication, artifact);
  }
  return artifact;
}

/**
 * The serving contract names by digest each published file that a delivery artifact already
 * carries. Every file is referenced by digest; additional publication
 * pieces complete the accepted-history closure without embedding their bodies in the contract.
 */
const SERVING_CONTRACT_KIND = "project-serving-contract-v7";

/**
 * The exact array `publishedTextFile` hashed to each file's digest. It is never written, so a
 * publication piece takes it, bound to the digest, instead of encoding and hashing the text again.
 */
const HASHED_TEXT_FILE_BYTES = new WeakMap<ProjectPublishedFile, Uint8Array>();

function publicationPiece(
  file: ProjectPublishedFile,
): Readonly<{ id: `b3:${string}`; bytes: Uint8Array }> {
  const retained = PUBLICATION_PIECES.get(file);
  if (retained !== undefined) return retained;
  const id = carriedArtifactIdOf(file) as `b3:${string}`;
  const hashed = HASHED_TEXT_FILE_BYTES.get(file);
  if (hashed !== undefined && id === file.digest) {
    bindContentIdToBytes(hashed, id);
    workCount("project-service.publication-piece.hashed-bytes-reused", hashed.byteLength);
    const piece = Object.freeze({ id, bytes: hashed });
    PUBLICATION_PIECES.set(file, piece);
    return piece;
  }
  // Called only over an owned publication's files. These bytes are read-only delivery material;
  // the general projectPublishedFileBytes accessor continues returning detached arrays.
  const bytes = projectPublishedFileBytes(file);
  workCount("project-service.publication-piece.encode.bytes", bytes.byteLength);
  if (id === file.digest) {
    // This array is hashed once, here, before it is bound: delivery and history then take it by
    // reference (bind only the exact array hashed). The piece is retained per file.
    if (hashCanonicalId("b3:", bytes) !== id)
      throw new TypeError("published file bytes differ from their digest");
    bindContentIdToBytes(bytes, id);
  }
  const piece = Object.freeze({ id, bytes });
  PUBLICATION_PIECES.set(file, piece);
  return piece;
}

/** Retain the verified publication owner across its pre-WAL serving-contract handoff. */
export async function projectServingContractArtifact(
  value: RetainedServingContract,
  carriedArtifactIds: ReadonlySet<string>,
): Promise<
  Awaited<ReturnType<typeof projectDeliveryArtifactWithId>> & {
    readonly pieces: readonly Readonly<{ id: `b3:${string}`; bytes: Uint8Array }>[];
  }
> {
  const publication = value.publication;
  if (!ownedPublications.has(publication)) {
    throw new TypeError("serving contract requires an owned publication");
  }
  const browser = await projectBrowserShellRuntimeArtifact(publication);
  const server = publication.material.files.find((file) => file.role === "server-artifact");
  if (
    value.projectId !== publication.receipt.projectId ||
    value.clientArtifactId !== publication.receipt.clientImageId ||
    value.browserShellRuntimeId !== browser.contentId ||
    server?.digest !== value.serverArtifactId ||
    (value.styleArtifactId === null
      ? publication.receipt.stylesheetGraph.selectedEntries.length !== 0
      : value.styleArtifactId !== publication.receipt.stylesheetGraph.artifactId)
  ) {
    throw new TypeError("serving contract differs from its verified publication owner");
  }
  const blocks = await descriptorBlocks(publication);
  const artifact = await projectDeliveryArtifactWithId(SERVING_CONTRACT_KIND, {
    ...value,
    publication: await publicationByDescriptorBlocks(publication),
  });
  retainServingContract(artifact.contentId, artifact.publication.bytes, value, publication);
  const pieces = [
    ...new Map(
      [
        ...publication.material.files
          .filter(
            (file) =>
              !carriedArtifactIds.has(carriedArtifactIdOf(file)) &&
              servedProjectAssetOf(file) === undefined,
          )
          .map(publicationPiece),
        ...blocks.map((block) => block.piece),
      ].map((piece) => [piece.id, piece]),
    ).values(),
  ];
  return Object.freeze({ ...artifact, pieces: Object.freeze(pieces) });
}

/** Keep a serving contract's verified publication owner for a later byte-equal read. */
function retainServingContract(
  id: string,
  bytes: Uint8Array,
  value: RetainedServingContract,
  publication: BoundProjectPublication,
): void {
  retainedServingContracts.delete(id);
  retainedServingContracts.set(
    id,
    Object.freeze({
      bytes,
      value: Object.freeze({ ...value, publication }),
    }),
  );
  if (retainedServingContracts.size > 2) {
    const oldest = retainedServingContracts.keys().next();
    if (!oldest.done) retainedServingContracts.delete(oldest.value);
  }
}

function finalStyleAssetRoute(
  compileInputId: `sci2_b3:${string}`,
  contentId: `pa1_b3:${string}`,
): string {
  return `/__karst/style/${compileInputId}/${contentId.slice("pa1_b3:".length)}`;
}

/** The stylesheet route names its bytes alone; a compile-input change with identical CSS keeps it. */
function finalStylesheetRoute(cssDigest: ProjectContentDigest): string {
  return `/__karst/stylesheet/${cssDigest.slice("b3:".length)}`;
}

function retainedTextFile(
  storageKey: string,
  servedPath: string,
  role: ProjectPublishedFileRole,
): ProjectPublishedFile | undefined {
  const prior = RETAINED_TEXT_FILES.get(storageKey)?.file;
  // A lookup makes the file the most recent: the bounds drop the least recently used.
  return prior?.servedPath === servedPath && prior.role === role
    ? retainTextFile(prior)
    : undefined;
}

/** A text file whose UTF-8 `bytes` this module encoded from `content` and hashed to `digest`. */
function hashedTextFile(
  storageKey: string,
  servedPath: string,
  role: ProjectPublishedFileRole,
  content: string,
  bytes: Uint8Array,
  digest: ProjectContentDigest,
): ProjectPublishedFile {
  const file = Object.freeze({
    storageKey,
    servedPath,
    role,
    encoding: "utf8" as const,
    content,
    digest,
  });
  ownedPublishedFiles.add(file);
  HASHED_TEXT_FILE_BYTES.set(file, bytes);
  return retainTextFile(file);
}

async function publishedTextFile(
  storageKey: string,
  servedPath: string,
  role: ProjectPublishedFileRole,
  content: string,
): Promise<ProjectPublishedFile> {
  const retained = retainedTextFile(storageKey, servedPath, role);
  if (retained?.content === content) {
    workCount("project-service.published-file-hash.reused-bytes", content.length);
    return retained;
  }
  const bytes = ENC.encode(content);
  workCount("project-service.published-file-hash.bytes", bytes.length);
  return hashedTextFile(
    storageKey,
    servedPath,
    role,
    content,
    bytes,
    hashCanonicalId("b3:", bytes) as ProjectContentDigest,
  );
}

/**
 * A UTF-8 file whose bytes have a known digest (bound to them or checked by the caller). `DEC` is
 * fatal and keeps a BOM, so its text encodes back to exactly `bytes`: nothing is encoded or hashed.
 */
function publishedUtf8File(
  storageKey: string,
  servedPath: string,
  role: ProjectPublishedFileRole,
  bytes: Uint8Array,
  digest: ProjectContentDigest,
): ProjectPublishedFile {
  // The digest is bound to the bytes, so a retained file under it holds this text.
  const retained = retainedTextFile(storageKey, servedPath, role);
  if (retained?.digest === digest) {
    workCount("project-service.published-file-hash.reused-bytes", retained.content.length);
    return retained;
  }
  const content = DEC.decode(bytes);
  const file = Object.freeze({
    storageKey,
    servedPath,
    role,
    encoding: "utf8" as const,
    content,
    digest,
  });
  ownedPublishedFiles.add(file);
  return retainTextFile(file);
}

/** The style corpus file per exact archived corpus value (`archiveCorpus` keeps one per corpus). */
const STYLE_CORPUS_FILES = new WeakMap<object, Promise<ProjectPublishedFile>>();

function publishedStyleCorpusFile(corpus: object): Promise<ProjectPublishedFile> {
  const retained = STYLE_CORPUS_FILES.get(corpus);
  if (retained !== undefined) return retained;
  const file = publishedJsonFile(
    PROGRAM_STYLE_CORPUS_STORAGE_KEY,
    PROGRAM_STYLE_CORPUS_PATH,
    "style-corpus",
    corpus,
  );
  STYLE_CORPUS_FILES.set(corpus, file);
  void file.catch(() => {
    if (STYLE_CORPUS_FILES.get(corpus) === file) STYLE_CORPUS_FILES.delete(corpus);
  });
  return file;
}

/** The style index file per exact index value: `compiler.index` returns one object per CSS text. */
const STYLE_INDEX_FILES = new WeakMap<object, ProjectPublishedFile>();

/** `stored`: the served publication's file `index` was read from, carried as it is. */
function publishedStyleIndexFile(
  index: object,
  stored?: ProjectPublishedFile,
): ProjectPublishedFile {
  if (stored !== undefined) STYLE_INDEX_FILES.set(index, stored);
  const retained = STYLE_INDEX_FILES.get(index);
  if (retained !== undefined) {
    workCount("project-service.style-index-file.reused");
    return retained;
  }
  const body = canonicalPublicationJson(index);
  const bytes = ENC.encode(body);
  workCount("project-service.published-file-hash.bytes", bytes.length);
  const digest = hashCanonicalId("b3:", bytes) as ProjectContentDigest;
  const hex = digest.slice("b3:".length);
  const file = hashedTextFile(
    programStyleIndexPath(hex).slice(1),
    programStyleIndexPath(hex),
    "browser-asset",
    body,
    bytes,
    digest,
  );
  STYLE_INDEX_FILES.set(index, file);
  return file;
}

// Retain the parsed snapshot only for this exact immutable file and its canonical bytes.
async function publishedJsonFile(
  storageKey: string,
  servedPath: string,
  role: ProjectPublishedFileRole,
  value: unknown,
): Promise<ProjectPublishedFile> {
  const snapshot = snapshotCanonicalPublicationJson(value);
  const file = await publishedTextFile(storageKey, servedPath, role, snapshot.json);
  ownedPublishedJson.set(file, snapshot.value);
  return file;
}

async function publishedBinaryFile(
  storageKey: string,
  servedPath: string,
  role: ProjectPublishedFileRole,
  bytes: Uint8Array,
  /** The bytes' content id, when their producer already hashed them in this process. */
  digest?: ProjectContentDigest,
): Promise<ProjectPublishedFile> {
  const file = Object.freeze({
    storageKey,
    servedPath,
    role,
    encoding: "base64" as const,
    content: Buffer.from(bytes).toString("base64"),
    digest: digest ?? (hashCanonicalId("b3:", bytes) as ProjectContentDigest),
  });
  ownedPublishedFiles.add(file);
  return file;
}

async function publishedDebugFiles(
  modules: Iterable<EmittedModule>,
): Promise<readonly ProjectPublishedFile[]> {
  const byPath = new Map<string, ProjectPublishedFile>();
  const certifiedArtifacts = new WeakMap<object, string>();
  for (const module of modules)
    for (const artifact of module.debugArtifacts ?? []) {
      if (
        (artifact.kind !== "source-map" && artifact.kind !== "source") ||
        !isProjectDebugArtifactPath(artifact.url, artifact.hash) ||
        (artifact.kind === "source-map") !== (artifact.url.split("/").length === 5)
      ) {
        throw new TypeError("client debug artifact route differs from its content identity");
      }
      const authentic = isAuthenticClientEmittedModuleV1(module);
      if (
        authentic &&
        certifiedArtifacts.get(artifact) === artifact.url &&
        byPath.has(artifact.url)
      )
        continue;
      const prior = byPath.get(artifact.url);
      const retained = authentic ? authenticDebugFiles.get(artifact) : undefined;
      if (retained !== undefined && (prior === undefined || prior === retained)) {
        byPath.set(artifact.url, retained);
        certifiedArtifacts.set(artifact, artifact.url);
        continue;
      }
      const bytes = authentic ? artifact.bytes : Uint8Array.from(artifact.bytes);
      if (prior !== undefined) {
        if (
          prior.digest !== artifact.hash ||
          !Buffer.from(projectPublishedFileBytes(prior)).equals(Buffer.from(bytes))
        ) {
          throw new TypeError("one client debug route names different bytes");
        }
        if (authentic) certifiedArtifacts.set(artifact, artifact.url);
        continue;
      }
      if (!authentic && hashCanonicalId("b3:", bytes) !== artifact.hash) {
        throw new TypeError("client debug artifact bytes differ from their content identity");
      }
      const file = publishedUtf8File(
        artifact.url.slice(1),
        artifact.url,
        "client-debug",
        bytes,
        artifact.hash as ProjectContentDigest,
      );
      byPath.set(artifact.url, file);
      if (authentic) {
        authenticDebugFiles.set(artifact, file);
        certifiedArtifacts.set(artifact, artifact.url);
      }
    }
  return Object.freeze([...byPath.values()]);
}

async function publishedModuleFile(module: EmittedModule): Promise<ProjectPublishedFile> {
  if (!isClientModuleUrlOf(module.url, module.hash)) {
    throw new TypeError("retained client module URL differs from its content identity");
  }
  // Bytes this process hashed to exactly this id and never writes (the session library closure),
  // or the compiler's own output.
  const authentic =
    contentIdBoundTo(module.bytes) === module.hash || isAuthenticClientEmittedModuleV1(module);
  const bytes = authentic ? module.bytes : Uint8Array.from(module.bytes);
  if (!authentic && hashCanonicalId("b3:", bytes) !== module.hash) {
    throw new TypeError("retained client module bytes differ from their content identity");
  }
  // A retained file under this digest holds exactly these bytes as text: it is not decoded again.
  const retained = retainedTextFile(module.url.slice(1), module.url, "client-module");
  if (retained?.digest === module.hash) {
    workCount("project-service.published-file-hash.reused-bytes", bytes.byteLength);
    return retained;
  }
  return publishedUtf8File(
    module.url.slice(1),
    module.url,
    "client-module",
    bytes,
    module.hash as ProjectContentDigest,
  );
}

/**
 * Refuse interpreted data whose id does not name its bytes under `kind`'s domain. The array this
 * process's issuer hashed to the id is bound by identity and not hashed again;
 * any other array is hashed.
 */
function requireNfId(
  artifact: ProjectClientDataArtifact,
  kind: NfDataBinding["kind"],
  label: string,
): void {
  const bound =
    kind === "record"
      ? nfRecordIdBoundTo(artifact.bytes)
      : kind === "unit"
        ? nfUnitIdBoundTo(artifact.bytes)
        : contentIdBoundTo(artifact.bytes);
  if (bound !== artifact.id && nfDataIdOf(kind, artifact.bytes) !== artifact.id)
    throw new TypeError(`${label} bytes differ from their unit, NF record or record part id`);
}

/**
 * The data file published from each exact array: `requireNfId` bound the array to the file's id,
 * so a later build that publishes the same array under that id takes the file without checking
 * the id again or deriving its kind and key.
 */
const DATA_FILES_BY_BYTES = new WeakMap<Uint8Array, ProjectPublishedFile>();

function knownDataFile(
  artifact: ProjectClientDataArtifact,
  role: "client-data" | "server-data",
): ProjectPublishedFile | undefined {
  const file = DATA_FILES_BY_BYTES.get(artifact.bytes);
  if (file?.role !== role || nfDataFiles.get(file)?.id !== artifact.id) return undefined;
  workCount("project-service.published-data-file.reused");
  // Its key's newest file, as the per-key lookup would have kept it.
  return retainTextFile(file);
}

async function publishedDataFile(
  artifact: ProjectClientDataArtifact,
  kind: NfDataBinding["kind"],
  role: "client-data" | "server-data",
  storageKey: string,
  servedPath: string,
): Promise<ProjectPublishedFile> {
  requireNfId(artifact, kind, role === "client-data" ? "client data" : "server data");
  // A retained file bound to this id as `kind` holds exactly these bytes as text: a later
  // publication of the same unit reuses it instead of decoding, encoding and hashing it again.
  const retained = retainedTextFile(storageKey, servedPath, role);
  const binding = retained === undefined ? undefined : nfDataFiles.get(retained);
  if (retained !== undefined && binding?.id === artifact.id && binding.kind === kind) {
    workCount("project-service.published-data-file.reused");
    DATA_FILES_BY_BYTES.set(artifact.bytes, retained);
    return retained;
  }
  const file = await publishedTextFile(storageKey, servedPath, role, DEC.decode(artifact.bytes));
  nfDataFiles.set(file, Object.freeze({ id: artifact.id, kind }));
  DATA_FILES_BY_BYTES.set(artifact.bytes, file);
  return file;
}

/**
 * One interpreted-client data file at `/m/b3-<id>.json`. The id is a domain-separated unit or
 * NF record id, so it names the bytes without equalling the file's plain content digest.
 * Files of equal id are one file, so each content id is written once however many revisions
 * publish it.
 */
async function publishedClientDataFile(
  artifact: ProjectClientDataArtifact,
  kind: NfDataBinding["kind"],
): Promise<ProjectPublishedFile> {
  if (!B3.test(artifact.id)) throw new TypeError("client data id is not a canonical b3 id");
  const url = clientDataUrl(artifact.id);
  return publishedDataFile(artifact, kind, "client-data", url.slice(1), url);
}

async function publishedClientDataFiles(
  interpreted: ProjectInterpretedClientPublicationV1,
): Promise<readonly ProjectPublishedFile[]> {
  const byId = new Map<string, ProjectClientDataArtifact>();
  for (const artifact of interpreted.artifacts) {
    const prior = byId.get(artifact.id);
    if (prior !== undefined && !Buffer.from(prior.bytes).equals(Buffer.from(artifact.bytes))) {
      throw new TypeError("one client data id names different bytes");
    }
    byId.set(artifact.id, artifact);
  }
  const kindOf = interpretedDataKinds(
    interpreted.recordId,
    byId,
    "interpreted NF record is absent from the published client data",
  );
  return Promise.all(
    [...byId.values()].map(
      async (artifact) =>
        knownDataFile(artifact, "client-data") ??
        publishedClientDataFile(artifact, kindOf(artifact)),
    ),
  );
}

/**
 * What each interpreted data artifact of one projection is: its record, or a unit or record
 * host-binding part as its id names its bytes. An id the issuer bound to its array is not hashed;
 * `requireNfId` then checks the kind's id. The record must be present.
 */
function interpretedDataKinds(
  recordId: string,
  byId: ReadonlyMap<string, ProjectClientDataArtifact>,
  absent: string,
): (artifact: ProjectClientDataArtifact) => NfDataBinding["kind"] {
  if (!byId.has(recordId)) throw new TypeError(absent);
  return (artifact) =>
    artifact.id === recordId
      ? "record"
      : contentIdBoundTo(artifact.bytes) === artifact.id ||
          (nfUnitIdBoundTo(artifact.bytes) !== artifact.id &&
            nfDataIdOf("part", artifact.bytes) === artifact.id)
        ? "part"
        : "unit";
}

/**
 * The interpreted server data files, each id bound to its bytes (`requireNfId`).
 */
async function publishedServerDataFiles(
  interpreted: ProjectInterpretedServerPublicationV1,
  serverRecordId: string | undefined,
): Promise<readonly ProjectPublishedFile[]> {
  if (interpreted.recordId !== serverRecordId) {
    throw new TypeError("interpreted server data names another record than the server image");
  }
  const byId = new Map<string, ProjectClientDataArtifact>();
  for (const artifact of interpreted.artifacts) {
    if (!B3.test(artifact.id)) throw new TypeError("server data id is not a canonical b3 id");
    const prior = byId.get(artifact.id);
    if (prior !== undefined && !Buffer.from(prior.bytes).equals(Buffer.from(artifact.bytes))) {
      throw new TypeError("one server data id names different bytes");
    }
    byId.set(artifact.id, artifact);
  }
  const kindOf = interpretedDataKinds(
    interpreted.recordId,
    byId,
    "interpreted server record is absent from the published server data",
  );
  return Promise.all(
    [...byId.values()].map(async (artifact) => {
      const known = knownDataFile(artifact, "server-data");
      if (known !== undefined) return known;
      const kind = kindOf(artifact);
      const key = serverDataStorageKey(artifact.id);
      return publishedDataFile(
        artifact,
        kind,
        "server-data",
        key,
        `${SERVER_DATA_SERVED_PREFIX}${key.slice(SERVER_DATA_STORAGE_PREFIX.length)}`,
      );
    }),
  );
}

/** A publication's server half: its accepted server artifact and the interpreted record it names. */
type PublicationServerInputV1 = Pick<
  FinalBoundProjectPublicationInputV2,
  "serverArtifact" | "serverArtifactPieces" | "serverInterpreted"
>;

/**
 * The accepted server artifact a publication carries, decoded and retained. Producer-owned bytes
 * decode to the copy admitted when they were encoded, under the id hashed then; other bytes are
 * hashed against their id here, and their canonical decode counts as admitted.
 */
function admittedPublicationServerArtifact(input: PublicationServerInputV1): Readonly<{
  server: VersionArtifact;
  produced: boolean;
  pieces: readonly AcceptedServerArtifactPiece[];
}> {
  const produced = isProducedDeliveryArtifactV2(input.serverArtifact);
  if (!produced && hashCanonicalId("b3:", input.serverArtifact.bytes) !== input.serverArtifact.id) {
    throw new TypeError("accepted server artifact bytes differ from their owner identity");
  }
  const server = decodeAcceptedServerArtifact(
    input.serverArtifact.bytes,
    acceptedServerArtifactPieceSource(input.serverArtifactPieces ?? []),
  );
  const pieces = acceptedServerArtifactPiecesOf(input.serverArtifact.bytes);
  retainAcceptedServerArtifact(input.serverArtifact.id, server);
  return Object.freeze({ server, produced, pieces });
}

/** What a publication's server image leaves absent. */
function publicationSourceOnly(server: VersionArtifact): ProjectPublicationReceipt["sourceOnly"] {
  return Object.freeze({
    ...PROJECT_SOURCE_ONLY_ABSENCE,
    // A server function's call writes its request record to the project database: native ones
    // are `routes`, interpreted ones live in the server record. HTTP handlers are server code:
    // their image starts the database and the host's anonymous perimeter, without which every
    // matched entry refuses (KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN `ingress-without-profile`).
    server:
      server.routes.length > 0 ||
      server.serverRecordId !== undefined ||
      (server.serverOperations?.length ?? 0) > 0 ||
      (server.httpEntries?.entries.length ?? 0) > 0,
    schema: (server.entities?.length ?? 0) > 0,
  });
}

/**
 * The server half's files: the interpreted record's `server-data`, the accepted artifact's pieces,
 * its carrier and its HTTP method table. Unsorted; the caller sorts every file by storage key.
 */
async function publishedServerFiles(
  input: PublicationServerInputV1,
  admitted: ReturnType<typeof admittedPublicationServerArtifact>,
): Promise<readonly ProjectPublishedFile[]> {
  const { server, produced, pieces } = admitted;
  return [
    ...(input.serverInterpreted === undefined
      ? server.serverRecordId === undefined
        ? []
        : (() => {
            throw new TypeError(
              "server image names an interpreted record the publication does not carry",
            );
          })()
      : await publishedServerDataFiles(input.serverInterpreted, server.serverRecordId)),
    ...pieces.map(publishedServerPieceFile),
    await publishedBinaryFile(
      "server/accepted-artifact.json",
      ACCEPTED_SERVER_ARTIFACT_INTERNAL_PATH,
      "server-artifact",
      input.serverArtifact.bytes,
      produced ? input.serverArtifact.id : undefined,
    ),
    ...(server.httpEntries === undefined
      ? []
      : [
          await publishedJsonFile(
            HTTP_ENTRIES_STORAGE_KEY,
            HTTP_ENTRIES_SERVED_PATH,
            "http-entries",
            publishedHttpEntriesOf(server.httpEntries),
          ),
        ]),
  ];
}

/**
 * The material a live host admits as a provisional image of an unsaved candidate
 * (`ProjectLocalProcessLifecycle.applyPreview`): the candidate's server half, built as a save
 * builds it, with `saved`'s serving assets. It is no archive: no store commits it and history never
 * names it. Its receipt is `saved`'s with the candidate's version, absences and artifact digests,
 * so its `publicationRef` names only these files.
 */
export async function prepareProvisionalServerPublicationV1(
  saved: BoundProjectPublication,
  server: PublicationServerInputV1,
): Promise<BoundProjectPublication> {
  const admitted = admittedPublicationServerArtifact(server);
  const listed = listedPublicationFiles(
    [
      ...saved.material.files.filter(projectPublishedFileServedAsAsset),
      ...(await publishedServerFiles(server, admitted)),
    ],
    provisionalFileBasis,
  );
  const material = Object.freeze({
    versionId: admitted.server.v as ProjectVersionId,
    checkpointId: saved.receipt.projectId,
    files: listed.files,
  });
  const publicationDigest = publicationMaterialDigestOf(material, listed.blocks);
  const { builderInputDigest: _input, publicationRef: _ref, ...fields } = saved.receipt;
  const receipt = await deriveProjectPublicationReceipt({
    ...fields,
    artifactDigests: publicationArtifactDigests(listed.files),
    publicationDigest,
    versionId: material.versionId,
    sourceOnly: publicationSourceOnly(admitted.server),
  });
  return Object.freeze({
    receipt,
    checkpoint: saved.checkpoint,
    material: Object.freeze({ ...material, publicationDigest }),
  });
}

/** Immutable JSON data uses the existing content-addressed client data route. */
async function publishedRevisionDataBytes(
  bytes: Uint8Array,
  digest: ProjectContentDigest,
): Promise<ProjectPublishedFile> {
  const url = clientDataUrl(digest);
  return publishedUtf8File(url.slice(1), url, "browser-asset", bytes, digest);
}

const publishedRevisionPlans = new WeakMap<object, Promise<ProjectPublishedFile>>();
function publishedRevisionDataJson(value: object): Promise<ProjectPublishedFile> {
  let file = publishedRevisionPlans.get(value);
  if (file === undefined) {
    file = (async () => {
      // Text only: nothing reads these files back as JSON in this process.
      const bytes = ENC.encode(canonicalPublicationJson(value));
      return publishedRevisionDataBytes(
        bytes,
        hashCanonicalId("b3:", bytes) as ProjectContentDigest,
      );
    })();
    publishedRevisionPlans.set(value, file);
  }
  return file;
}

const publishedNativeParts = new WeakMap<
  NativeSolidDataOperationsPieceV1,
  Promise<ProjectPublishedFile>
>();
function publishedNativePart(
  part: NativeSolidDataOperationsPieceV1,
): Promise<ProjectPublishedFile> {
  let file = publishedNativeParts.get(part);
  if (file === undefined) {
    file = publishedRevisionDataBytes(part.bytes, part.id as ProjectContentDigest);
    publishedNativeParts.set(part, file);
  }
  return file;
}

const publishedUiPlanParts = new WeakMap<UiArtifactPieceV1, Promise<ProjectPublishedFile>>();
function publishedUiPlanPart(part: UiArtifactPieceV1): Promise<ProjectPublishedFile> {
  let file = publishedUiPlanParts.get(part);
  if (file === undefined) {
    file = publishedRevisionDataBytes(part.bytes, part.id as ProjectContentDigest);
    publishedUiPlanParts.set(part, file);
  }
  return file;
}

interface ProjectedUiBrowserPublication {
  readonly plan: UiPlanV1;
  /** The digest of the plan's canonical encoding, which the browser uses in place of re-encoding. */
  readonly planDigest: `b3:${string}`;
  readonly modules: readonly ProjectPublishedFile[];
  readonly debugDescriptors: NonNullable<AssetEntry["clientDebugArtifacts"]>;
  readonly nativeDataDigest: `b3:${string}`;
  readonly planDataDigest: ProjectContentDigest;
  readonly dataFiles: readonly ProjectPublishedFile[];
}

/**
 * What a client-owned root's revision manifest delivers from the accepted image's native data,
 * since its compiled module carries none: its record routes, its list routes
 * (`nativeListRoutesV1`) and its server identity table (`nativeServerIdentitiesV1`: the module
 * embeds no server reference or query version of the single-flight roster). Each is absent when
 * the image has none. They are a function of the native data bytes, whose decode is kept per
 * array, so each array derives them once and an edit that keeps it keeps the identity table's
 * published file.
 */
export interface ClientRootNativeRowsV1 {
  readonly recordRoutes: readonly RecordRouteV1[] | undefined;
  readonly listRoutes: readonly ListRouteV1[] | undefined;
  readonly serverIdentities: NativeServerIdentitiesV1;
}
const CLIENT_ROOT_NATIVE_ROWS = new WeakMap<Uint8Array, ClientRootNativeRowsV1>();

function deepFrozen<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const entry of Object.values(value)) deepFrozen(entry);
    Object.freeze(value);
  }
  return value;
}

/**
 * A server artifact's native rows (`ClientRootNativeRowsV1`), derived once per native data array:
 * publication, a preview's carried routes and a save's record route check share the decode.
 */
export function clientRootNativeRowsV1(server: {
  readonly nativeSolidDataOperations?: Uint8Array | undefined;
}): ClientRootNativeRowsV1 | undefined {
  const bytes = server.nativeSolidDataOperations;
  if (bytes === undefined) return undefined;
  let rows = CLIENT_ROOT_NATIVE_ROWS.get(bytes);
  if (rows === undefined) {
    workCount("project-service.native-rows.decoded");
    const operations = decodeNativeSolidDataOperations(bytes);
    // Every build shares these rows, so no reader may change them.
    rows = deepFrozen({
      recordRoutes: recordRouteRowsV1(operations.router),
      listRoutes: listRouteRowsV1(operations.router),
      serverIdentities: nativeServerIdentitiesV1(operations),
    });
    CLIENT_ROOT_NATIVE_ROWS.set(bytes, rows);
  }
  return rows;
}

/**
 * A native Router's record routes as a revision manifest delivers them (`recordRoutes`), in route
 * order; absent when it has none. A preview carries the same rows (`previewCarriedOf`).
 */
export function recordRouteRowsV1(
  router: NativeRouterOutput,
): readonly RecordRouteV1[] | undefined {
  const routes = [...nativeRecordRoutesV1(router)].flatMap(([collection, paths]) =>
    paths.map((path) => ({ collection, path })),
  );
  return routes.length === 0 ? undefined : routes;
}

/** A native Router's list routes as a revision manifest delivers them (`listRoutes`). */
export function listRouteRowsV1(router: NativeRouterOutput): readonly ListRouteV1[] | undefined {
  const routes = [...nativeListRoutesV1(router)].flatMap(([collection, paths]) =>
    paths.map((path) => ({ collection, path })),
  );
  return routes.length === 0 ? undefined : routes;
}

/**
 * Published client modules of the latest projection, by module digest. An accepted asset with the
 * same path and base64 text is the bytes already verified against that digest, so its published
 * file is reused instead of decoded and hashed again.
 */
type VerifiedUiClientModule = Readonly<{
  path: string;
  bytesBase64: string;
  file: ProjectPublishedFile;
}>;
let verifiedUiClientModules: ReadonlyMap<string, VerifiedUiClientModule> = new Map();

/**
 * The accepted server artifact is the only source of island-revision browser module bytes. Its decode admitted
 * every asset against its `contentId`, so a module is bound to its plan digest by id equality and
 * its bytes are not hashed here. `issued`: this process produced the artifact, so its native data
 * digest is not recomputed either.
 * @internal Exported for its test.
 */
export async function projectedUiBrowserPublication(
  server: ReturnType<typeof decodeAcceptedServerArtifact>,
  issued = false,
): Promise<ProjectedUiBrowserPublication | null> {
  if (server.uiArtifact === undefined) return null;
  // Both publication sites read the same carrier; the decoder reuses its admitted value by artifact
  // id, so the plan is decoded at most once per process.
  const plan = decodeUiArtifactV1(server.uiArtifact).plan;
  // A client-owned root still hydrates as one ordinary cold revision. Only a
  // server-owned Frames root uses the island revision.
  if (plan.entry.client !== null) {
    if (plan.sites.some((site) => site.client === null)) {
      throw new TypeError("client-owned root publication contains unprojected server UI");
    }
    return null;
  }
  if (server.nativeSolidDataOperations === undefined) {
    throw new TypeError("accepted UI projection has no native data operations");
  }
  const nativeDataBytes = server.nativeSolidDataOperations;
  // The issuer bound its plan to these native bytes when it admitted the image binding.
  const nativeDataDigest = issued
    ? (plan.nativeDataDigest as `b3:${string}`)
    : nativeSolidDataOperationsEntryDigestV1(nativeDataBytes);
  if (nativeDataDigest !== plan.nativeDataDigest) {
    throw new TypeError("accepted UI native data differs from its plan identity");
  }
  decodeNativeSolidDataOperations(nativeDataBytes);
  const selected = plan.modules.filter((module) => module.side === "client");
  const assets = new Map((server.assets ?? []).map((asset) => [asset.path, asset]));
  if (assets.size !== (server.assets ?? []).length) {
    throw new TypeError("accepted UI assets contain duplicate paths");
  }
  const verified = new Map<string, VerifiedUiClientModule>();
  const modules = await Promise.all(
    selected.map(async (module) => {
      const path = module.entryKey.startsWith("assets/")
        ? module.entryKey.slice("assets/".length)
        : "";
      if (
        !isClientModuleUrlOf(`/${path}`, module.digest) ||
        !/^m\/(?:r\/)?b3-[0-9a-f]{32}\.js$/u.test(path)
      ) {
        throw new TypeError("UI plan client module path differs from its content identity");
      }
      const route = `/${path}`;
      const asset = assets.get(path);
      if (
        asset === undefined ||
        asset.contentType !== "text/javascript" ||
        typeof asset.bytesBase64 !== "string"
      ) {
        throw new TypeError("UI plan client module is absent from accepted assets");
      }
      // Admission bound the asset's bytes to its contentId when the artifact was decoded, so equal
      // ids bind them to the module digest without hashing them again.
      if (asset.contentId !== module.digest) {
        throw new TypeError("UI plan client module differs from its accepted asset id");
      }
      const retained = verifiedUiClientModules.get(module.digest);
      if (
        retained !== undefined &&
        retained.path === path &&
        retained.bytesBase64 === asset.bytesBase64
      ) {
        workCount("project-service.ui-client-module-verify.reused");
        verified.set(module.digest, retained);
        return retained.file;
      }
      const bytes = canonicalBase64Bytes(asset.bytesBase64, `UI plan asset ${path}`);
      workCount("project-service.ui-client-module-verify");
      const file = publishedUtf8File(
        path,
        route,
        "client-module",
        bytes,
        module.digest as ProjectContentDigest,
      );
      verified.set(module.digest, Object.freeze({ path, bytesBase64: asset.bytesBase64, file }));
      return file;
    }),
  );
  verifiedUiClientModules = verified;
  const selectedPaths = new Set(selected.map((module) => module.entryKey.slice("assets/".length)));
  if (
    (server.assets ?? []).some(
      (asset) => asset.path.startsWith("m/") && !selectedPaths.has(asset.path),
    )
  ) {
    throw new TypeError("accepted UI module asset is outside the browser projection");
  }
  const debugDescriptors = selected.flatMap(
    (module) => assets.get(module.entryKey.slice("assets/".length))!.clientDebugArtifacts ?? [],
  );
  const planParts = uiPlanPartsV1(plan);
  const planData = await Promise.all([planParts.index, ...planParts.rows].map(publishedUiPlanPart));
  const nativeIndex = await publishedRevisionDataBytes(
    nativeDataBytes,
    nativeDataDigest as ProjectContentDigest,
  );
  const nativeParts = await Promise.all(
    nativeSolidDataOperationsPiecesV1(nativeDataBytes).map(publishedNativePart),
  );
  return Object.freeze({
    plan,
    planDigest: uiPlanImageDigestV1(plan),
    modules: Object.freeze(modules),
    debugDescriptors: Object.freeze(debugDescriptors),
    nativeDataDigest,
    planDataDigest: planParts.index.id as ProjectContentDigest,
    dataFiles: Object.freeze([...planData, nativeIndex, ...nativeParts]),
  });
}

/**
 * An island publication's client modules are exactly the library, the authored and selected links,
 * the installed modules those links import (named by URL in the published bytes) and the
 * projected modules.
 */
function requireIslandClientModules(
  files: readonly ProjectPublishedFile[],
  projection: ProjectedUiBrowserPublication,
  libraryFile: ProjectPublishedFile,
  links: readonly ProjectPublishedFile[],
): void {
  const publishedModules = new Map(
    files
      .filter((file) => file.role === "client-module" && file !== libraryFile)
      .map((file) => [file.servedPath, file]),
  );
  const libraryClosure = [...new Set(links)].flatMap((link) =>
    [
      ...libraryLinkClosureUrls(publishedFileText(link), (url) => {
        if (url === libraryFile.servedPath) return undefined;
        const file = publishedModules.get(url);
        if (file === undefined)
          throw new TypeError("published installed library closure omits a module it imports");
        return publishedFileText(file);
      }),
    ].map((url) => publishedModules.get(url)!.digest),
  );
  const expected = new Set([
    libraryFile.digest,
    ...links.map((file) => file.digest),
    ...libraryClosure,
    ...projection.modules.map((file) => file.digest),
  ]);
  const actual = files.filter((file) => file.role === "client-module");
  if (actual.length !== expected.size || actual.some((file) => !expected.has(file.digest))) {
    throw new TypeError("published client modules differ from the admitted UI projection");
  }
}

/** Every debug map a client module names, and every source a published map names, is published. */
function requirePublishedDebugClosure(
  files: readonly ProjectPublishedFile[],
  fileByKey: ReadonlyMap<string, ProjectPublishedFile>,
): void {
  for (const file of files) {
    if (file.role === "client-debug") {
      if (!isProjectDebugArtifactPath(file.servedPath, file.digest)) {
        throw new TypeError("client debug artifact route differs from its content identity");
      }
      if (file.servedPath.split("/").length === 5) {
        let sources = debugMapSources.get(file);
        if (sources === undefined) {
          const map = JSON.parse(file.content) as Record<string, unknown>;
          if (
            map === null ||
            typeof map !== "object" ||
            Array.isArray(map) ||
            map.version !== 3 ||
            Object.hasOwn(map, "sourcesContent") ||
            Object.hasOwn(map, "file") ||
            Object.hasOwn(map, "sourceRoot")
          ) {
            throw new TypeError("client debug map must reference external source snapshots");
          }
          sources = exactStringArray(map.sources, "client debug map sources");
          debugMapSources.set(file, sources);
        }
        for (const source of sources) {
          const sourcePath = `${file.servedPath.slice(0, file.servedPath.lastIndexOf("/") + 1)}${source.slice(2)}`;
          if (
            !source.startsWith("./sources/") ||
            fileByKey.get(sourcePath.slice(1))?.role !== "client-debug" ||
            !isProjectDebugArtifactPath(sourcePath)
          ) {
            throw new TypeError("client debug source is absent from final publication material");
          }
        }
      }
    }
    if (file.role !== "client-module") continue;
    let mapPath = moduleDebugMaps.get(file);
    if (mapPath === undefined) {
      const annotation = file.content.match(/^\/\/# sourceMappingURL=(\.\/debug\/[^\r\n]+)$/mu);
      mapPath = annotation === null ? null : `/m/${annotation[1]!.slice(2)}`;
      if (Object.isFrozen(file)) moduleDebugMaps.set(file, mapPath);
    }
    if (mapPath === null) continue;
    if (fileByKey.get(mapPath.slice(1))?.role !== "client-debug") {
      throw new TypeError("client module debug map is absent from final publication material");
    }
  }
}

/**
 * A module's bytes through its second line: a library link's ids and binding lines, which
 * `ecosystemLibraryIdsFromBytes` and `libraryBindingFromBytes` read, without encoding the rest.
 */
function publishedLinkHead(file: ProjectPublishedFile): Uint8Array {
  if (file.encoding !== "utf8") return projectPublishedFileBytes(file);
  const first = file.content.indexOf("\n");
  const second = first < 0 ? -1 : file.content.indexOf("\n", first + 1);
  return ENC.encode(second < 0 ? file.content : file.content.slice(0, second + 1));
}

/** A projected document executes its selected link, while the receipt retains the full authored link. */
function projectedLibraryFile(
  projection: ProjectedUiBrowserPublication | null,
  authoredBytes: Uint8Array | undefined,
): ProjectPublishedFile | undefined {
  if (projection === null) return undefined;
  const links = projection.modules.filter(
    (file) => libraryBindingFromBytes(publishedLinkHead(file)) !== undefined,
  );
  if (links.length > 1) throw new TypeError("UI projection names more than one library link");
  const selected = links[0];
  if (selected === undefined) return undefined;
  if (authoredBytes === undefined)
    throw new TypeError("UI projection library lacks authored authority");
  const bytes = publishedLinkHead(selected);
  const binding = libraryBindingFromBytes(bytes)!;
  const authored = libraryBindingFromBytes(authoredBytes);
  const ids = ecosystemLibraryIdsFromBytes(bytes);
  const authoredIds = ecosystemLibraryIdsFromBytes(authoredBytes);
  if (
    authored?.partition !== binding.partition ||
    (authored.extension !== undefined &&
      binding.extension !== undefined &&
      authored.extension !== binding.extension) ||
    Object.entries(ids).some(([specifier, id]) => authoredIds[specifier] !== id)
  ) {
    throw new TypeError("UI projection library differs from the admitted authored partition");
  }
  return selected;
}

/** Join admitted island descriptors to the compiler's retained immutable sidecar bytes. */
function projectedUiDebugModules(
  projection: ProjectedUiBrowserPublication | null,
  supplier: readonly EmittedModule[],
): readonly EmittedModule[] {
  if (projection === null) return [];
  const selected = new Set<string>(projection.modules.map((module) => module.digest));
  const modules = supplier.filter((module) => selected.has(module.hash));
  const expected = new Map(
    projection.debugDescriptors.map((descriptor) => [descriptor.url, descriptor]),
  );
  const actual = new Map(
    modules
      .flatMap((module) => module.debugArtifacts ?? [])
      .map((artifact) => [artifact.url, artifact]),
  );
  if (
    expected.size !== actual.size ||
    [...expected].some(([url, descriptor]) => {
      const artifact = actual.get(url);
      return (
        artifact === undefined ||
        artifact.kind !== descriptor.kind ||
        artifact.hash !== descriptor.hash
      );
    })
  ) {
    throw new TypeError("UI projection debug descriptors differ from retained compiler artifacts");
  }
  return modules;
}

let unselectedStyleArtifact: FinalStyleArtifactV1 | undefined;
/** The style artifact a publication of a project that selects no CSS carries: empty CSS, no assets. */
export function unselectedFinalStyleArtifactV1(): FinalStyleArtifactV1 {
  if (unselectedStyleArtifact !== undefined) return unselectedStyleArtifact;
  const css = finalStyleCssV1({ revision: 1, bytes: new Uint8Array() });
  const emittedAssets = finalStyleEmittedAssetManifestV1({ revision: 1, assets: [] });
  return (unselectedStyleArtifact = finalStyleArtifactV1({
    revision: 1,
    cssContentId: css.cssContentId,
    emittedAssetManifestId: emittedAssets.manifestId,
    urlRewritePolicyId: hashCanonicalId(
      "b3:",
      ENC.encode("final-unselected-style-url-policy-v1"),
    ) as `b3:${string}`,
    css,
    emittedAssets,
  }));
}

function finalStyleFor(input: FinalBoundProjectPublicationInputV2): Readonly<{
  artifact: FinalStyleArtifactV1;
  selectedEntries: readonly string[];
  graphId: string;
  compileInputId: `sci2_b3:${string}`;
}> {
  const selectedEntries = Object.freeze([...input.selectedCssEntries]);
  const sortedEntries = [...new Set(selectedEntries)].sort();
  if (
    selectedEntries.some((entry, index) => entry !== sortedEntries[index]) ||
    selectedEntries.length !== sortedEntries.length
  ) {
    throw new TypeError("prepared style selected entries must be sorted and unique");
  }
  if (input.style !== null) {
    const material = input.style.material;
    // An artifact the codec built or decoded is its admitted value; any other
    // value is admitted through its encoding.
    const artifact = isRetainedFinalStyleCanonicalValueV1(material.artifact, "artifact")
      ? material.artifact
      : decodeFinalStyleArtifactV1(encodeFinalStyleArtifactV1(material.artifact));
    if (
      artifact.artifactId !== input.style.binding.artifactId ||
      artifact.artifactId !== material.acceptedStyleState.artifactId ||
      material.compileInput.compileInputId !== input.style.binding.compileInputId ||
      material.projection.selectedCssGraphId !== material.epoch.selectedCssGraphId
    ) {
      throw new TypeError("prepared style publication identities disagree");
    }
    return Object.freeze({
      artifact,
      selectedEntries,
      graphId: material.projection.selectedCssGraphId,
      compileInputId: material.compileInput.compileInputId,
    });
  }
  if (selectedEntries.length !== 0) {
    throw new TypeError("unselected style handoff has selected CSS facts");
  }
  return Object.freeze({
    artifact: unselectedFinalStyleArtifactV1(),
    selectedEntries,
    graphId: hashCanonicalId("b3:", ENC.encode("final-unselected-style-graph-v1")),
    compileInputId: hashCanonicalId(
      "sci2_b3:",
      ENC.encode(`final-unselected-style-v1\0${input.occurrence.normalizedProjectRevisionId}`),
    ) as `sci2_b3:${string}`,
  });
}

/**
 * Assemble the immutable browser/server publication from exact admitted owner
 * outputs. This performs byte ownership and identity checks only; it never
 * parses source, normalizes a project, or invokes a compiler.
 */
export async function prepareFinalBoundProjectPublicationV2(
  input: FinalBoundProjectPublicationInputV2,
): Promise<BoundProjectPublication> {
  startPublicationBuild();
  const sourceTarget = certifiedSourceTargetV1(input.sourceTarget);
  const correspondence = correspondenceForSourceTarget(input.correspondence, sourceTarget);
  const applicationPlan = currentClientApplicationPlanV1(input.applicationPlan);
  const signalPlan = runtimeSignalPlanV1(input.signalPlan);
  const clientClaimManifest = decodeClientRevisionClaimManifestV2(input.client.claimManifest.bytes);
  if (
    input.facts.source.manifest.manifestId !== input.occurrence.sourceManifestId ||
    input.facts.assets.manifest.manifestId !== input.occurrence.projectAssetManifestId ||
    input.facts.normalized.revision.normalizedProjectRevisionId !==
      input.occurrence.normalizedProjectRevisionId ||
    input.occurrence.head.projectId !== input.occurrence.normalizedProjectRevisionId ||
    sourceTarget.acceptedRevisionId !== input.occurrence.acceptedRevisionId ||
    sourceTarget.acceptedTransitionId !== input.occurrence.acceptedTransitionId ||
    sourceTarget.rosterId !== input.occurrence.rosterId ||
    canonicalPublicationJson(sourceTarget.head) !==
      canonicalPublicationJson(input.occurrence.head) ||
    !sameCertifiedSourceTargetV1(applicationPlan.sourceTarget, sourceTarget) ||
    applicationPlan.imageId !== input.client.compilerExecutionId ||
    !sameCertifiedSourceTargetV1(signalPlan.sourceTarget, sourceTarget) ||
    signalPlan.imageId !== input.client.compilerExecutionId ||
    clientClaimManifest.authorityId !== input.client.claimManifest.authorityId ||
    clientClaimManifest.compilerExecutionId !== input.client.compilerExecutionId ||
    !sameCertifiedSourceTargetV1(clientClaimManifest.sourceTarget, sourceTarget) ||
    !sameCurrentClientApplicationPlanV1(clientClaimManifest.applicationPlan, applicationPlan)
  ) {
    throw new TypeError("final publication facts differ from the accepted occurrence");
  }
  const deltaEntries = [...input.client.deltas.entries()].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  if (
    deltaEntries.some(
      ([slot], index) => !slot || (index > 0 && deltaEntries[index - 1]![0] === slot),
    )
  ) {
    throw new TypeError("client publication has a duplicate or empty slot");
  }
  const deltaSlots = new Set(deltaEntries.map(([slot]) => slot));
  const removedSlots = [...input.removedSlots].sort();
  if (
    removedSlots.some(
      (slot, index) =>
        !slot || deltaSlots.has(slot) || (index > 0 && removedSlots[index - 1] === slot),
    ) ||
    (applicationPlan.predecessorImageId === null && removedSlots.length > 0)
  ) {
    throw new TypeError("client publication removed slots are invalid");
  }
  if (
    input.client.library.hash !== input.runtimeInputs.library.hash ||
    input.client.library.url !== input.runtimeInputs.library.url ||
    // Equal ids of modules whose bytes hash to them are equal bytes.
    !emittedModuleMatchesHashV1(input.client.library) ||
    !emittedModuleMatchesHashV1(input.runtimeInputs.library)
  ) {
    throw new TypeError("client publication names a different installed runtime library");
  }
  const serverHalf = admittedPublicationServerArtifact(input);
  const { server, produced } = serverHalf;
  const uiProjection = await projectedUiBrowserPublication(server, produced);
  if (uiProjection === null && input.client.cold === undefined) {
    throw new TypeError("whole-root publication lacks its linked cold module");
  }
  const nativeRows = uiProjection === null ? clientRootNativeRowsV1(server) : undefined;
  const recordRoutes = nativeRows?.recordRoutes;
  const listRoutes = nativeRows?.listRoutes;
  const serverIdentities = nativeRows?.serverIdentities;
  for (const module of input.libraryModules ?? []) {
    if (
      !isClientModuleUrlOf(module.url, module.hash) ||
      (contentIdBoundTo(module.bytes) !== module.hash &&
        hashCanonicalId("b3:", Uint8Array.from(module.bytes)) !== module.hash)
    ) {
      throw new TypeError("installed library module bytes differ from their identity");
    }
  }
  if (uiProjection !== null) {
    // Cold and delta modules are project-built (`/m/`); a dynamic module is one of those or a release
    // library module (`/m/r/`) an authored `import()` names.
    const projectBuilt = [
      ...(input.client.cold === undefined ? [] : [input.client.cold]),
      ...deltaEntries.map(([, delta]) => delta),
    ];
    for (const module of [...projectBuilt, ...input.client.dynamicModules]) {
      const addressed = projectBuilt.includes(module)
        ? module.url === clientModuleUrl(module.hash)
        : isClientModuleUrlOf(module.url, module.hash);
      // The compiler's authenticated modules are registered as verified: their ids are not
      // re-derived. Any other module is hashed.
      if (!addressed || !emittedModuleMatchesHashV1(module)) {
        throw new TypeError("private client authority bytes differ from their accepted identity");
      }
    }
  }
  const carrier = input.client.sourceModules.find((row) => row.path === input.client.entryPath);
  if (carrier === undefined) {
    throw new TypeError("client publication entry has no exact authored carrier");
  }
  const finalStyle = finalStyleFor(input);
  const styleArtifactBytes = encodeFinalStyleArtifactV1(finalStyle.artifact);
  // The session's style authority is one deeply frozen value: it is detached and digested once.
  const persistedStyleAuthority = frozenPublicationJsonSnapshot(input.styleAuthority).value;
  const projectAssets = Object.freeze(
    await Promise.all(
      input.facts.assets.saved.map(async (asset) => {
        if (
          projectAssetContentIdV1(asset.bytes) !== asset.contentId ||
          asset.bytes.byteLength !== asset.byteLength
        ) {
          throw new TypeError("project asset bytes differ from their prepared identity");
        }
        return Object.freeze({
          path: asset.path,
          contentId: asset.contentId,
          digest: hashCanonicalId("b3:", asset.bytes) as `b3:${string}`,
          byteLength: asset.byteLength,
          mimeType: asset.mimeType,
        });
      }),
    ),
  );
  const completeCheckpoint = {
    revision: 6,
    acceptedRevisionId: input.occurrence.acceptedRevisionId,
    sourceManifestId: input.occurrence.sourceManifestId,
    projectAssetManifestId: input.occurrence.projectAssetManifestId,
    normalizedProjectRevisionId: input.occurrence.normalizedProjectRevisionId,
    sourceTarget,
    applicationPlan,
    signalPlan,
    clientClaimManifestId: clientClaimManifest.authorityId,
    clientClaimManifestBytesBase64: Buffer.from(clientClaimManifest.bytes).toString("base64"),
    projectId: input.occurrence.head.projectId,
    epoch: input.occurrence.head.walEpoch,
    carrier: Object.freeze({ ...carrier }),
    entry: input.client.entry,
    projectAssets,
    styleAuthority: persistedStyleAuthority,
    style: Object.freeze({
      selectedEntries: finalStyle.selectedEntries,
      graphId: finalStyle.graphId,
      compileInputId: finalStyle.compileInputId,
      artifactBytesBase64: Buffer.from(styleArtifactBytes).toString("base64"),
    }),
    frozenSources: Object.freeze(
      finalStyle.artifact.emittedAssets.assets.map((asset) => {
        const digest = projectAssets.find(
          (candidate) => candidate.contentId === asset.contentId,
        )?.digest;
        if (digest === undefined)
          throw new TypeError("final style asset differs from its selected project asset");
        return Object.freeze({
          kind: "asset" as const,
          contentId: digest,
          mimeType: asset.mimeType,
        });
      }),
    ),
    environmentNames: publicationEnvironmentNamesV1(server, input.client),
  } satisfies FinalProjectPublicationCheckpointV6;
  const split = splitPublicationCheckpoint(completeCheckpoint, clientClaimManifest.preaccept);
  for (const file of split.files) ownedPublishedFiles.add(file);
  const archive = snapshotCanonicalPublicationJson(split.checkpoint);
  const checkpointDigest = await projectPublicationDigestOf(archive.value);
  retainedExpandedCheckpoints.set(checkpointDigest, Object.freeze(completeCheckpoint));
  if (retainedExpandedCheckpoints.size > 4)
    retainedExpandedCheckpoints.delete(retainedExpandedCheckpoints.keys().next().value!);
  const css = DEC.decode(finalStyle.artifact.css.bytes);
  const cssDigest = hashCanonicalId("b3:", finalStyle.artifact.css.bytes) as ProjectContentDigest;
  const browserShellDigest = await projectPublicationDigestOf(input.runtimeInputs.browserShell);
  const ecosystemIdentity = input.client.ecosystemIdentity;
  if ((ecosystemIdentity === undefined) !== (input.client.ecosystem === undefined)) {
    throw new TypeError("client publication ecosystem identity is incomplete");
  }
  if (
    ecosystemIdentity?.ecosystemModuleHash !== undefined &&
    (ecosystemIdentity.ecosystemModuleHash !== input.client.ecosystem!.hash ||
      ecosystemIdentity.ecosystemModuleUrl !== input.client.ecosystem!.url)
  ) {
    throw new TypeError("client publication ecosystem identity differs from its link module");
  }
  const compilerInputs = Object.freeze({
    installedGraphIdentity:
      ecosystemIdentity?.installedGraphIdentity ?? input.runtimeInputs.installedGraphIdentity,
    sortedRequestedSpecifiers: ecosystemIdentity?.sortedRequestedSpecifiers ?? Object.freeze([]),
    baseClientLibraryHash: input.client.library.hash as ProjectContentDigest,
    ecosystemCandidateDigest:
      (ecosystemIdentity?.ecosystemCandidateDigest as ProjectContentDigest | undefined) ?? null,
    ecosystemModuleHash:
      (ecosystemIdentity?.ecosystemModuleHash as ProjectContentDigest | undefined) ?? null,
    ecosystemModuleUrl: ecosystemIdentity?.ecosystemModuleUrl ?? null,
    browserShellDigest,
  });
  const stylePath = `assets/style.${finalStyle.artifact.artifactId.slice("b3:".length)}.css`;
  const styleServedPath = finalStylesheetRoute(cssDigest);
  const revisionPath = "/assets/client-revision.json";
  const uiLibrary = projectedLibraryFile(uiProjection, input.client.ecosystem?.bytes);
  const browserEcosystemBytes =
    uiProjection === null
      ? input.client.ecosystem?.bytes
      : uiLibrary === undefined
        ? undefined
        : publishedLinkHead(uiLibrary);
  const libraryBinding =
    browserEcosystemBytes === undefined
      ? undefined
      : libraryBindingFromBytes(browserEcosystemBytes);
  const browserLibrary = [
    input.client.library,
    ...(uiProjection === null
      ? input.client.ecosystem === undefined
        ? []
        : [input.client.ecosystem]
      : uiLibrary === undefined
        ? []
        : [{ url: uiLibrary.servedPath, hash: uiLibrary.digest }]),
  ];
  const sourceOnly = publicationSourceOnly(server);
  const signalPlanData =
    uiProjection === null ? undefined : await publishedRevisionDataJson(signalPlan);
  // A whole root's server identity table is its own content-addressed data file: an edit that
  // keeps it keeps the file, and a browser that installed it does not fetch it again.
  const serverIdentitiesData =
    serverIdentities === undefined ? undefined : await publishedRevisionDataJson(serverIdentities);
  const revisionManifest = {
    revision: uiProjection === null ? 9 : 6,
    versionId: server.v,
    projectId: input.occurrence.head.projectId,
    compilerExecutionId: input.client.compilerExecutionId,
    entry: input.client.entry,
    cold:
      uiProjection === null ? { url: input.client.cold!.url, hash: input.client.cold!.hash } : null,
    predecessorImageId: applicationPlan.predecessorImageId,
    deltas:
      uiProjection === null
        ? deltaEntries.map(([slot, module]) => ({ slot, url: module.url, hash: module.hash }))
        : [],
    removed: uiProjection === null ? removedSlots : [],
    library: browserLibrary.map(({ url, hash }) => ({ url, hash })),
    ...(libraryBinding === undefined ? {} : { libraryBinding }),
    // Runtime tracking: only a project that turned it off says so.
    ...(input.client.runtimeTracking === false ? { runtimeTracking: false as const } : {}),
    // Only a project that turned the reactive journal on says so; the page
    // decides it at its first boot.
    ...(input.reactiveJournal === true ? { reactiveJournal: true as const } : {}),
    ecosystemTouched: input.client.ecosystemTouched,
    sortedRequestedSpecifiers: compilerInputs.sortedRequestedSpecifiers,
    ecosystemCandidateDigest: compilerInputs.ecosystemCandidateDigest,
    authoredImportTables: uiProjection === null ? input.client.authoredImportTables : [],
    projectNamespaces: uiProjection === null ? input.client.projectNamespaces : [],
    // The module scopes that declare a class: a patch that recreates one reloads the document.
    ...(uiProjection !== null || input.client.classScopes.length === 0
      ? {}
      : { classScopes: [...input.client.classScopes].sort() }),
    // The compiler proved that no compiled code holds a public environment value: the page
    // follows changed `PUBLIC_` values in place. Without the field the page reloads for them.
    ...(uiProjection === null && input.client.environmentFollowsInPlace === true
      ? { environmentFollowsInPlace: true as const }
      : {}),
    style: { path: styleServedPath, styleId: finalStyle.artifact.artifactId },
    sourceOnly,
    sourceTarget,
    applicationPlan,
    ...(signalPlanData === undefined
      ? { signalPlan }
      : { signalPlanDigest: signalPlanData.digest }),
    ...(input.interpreted === undefined
      ? {}
      : {
          interpreted: {
            record: {
              url: clientDataUrl(input.interpreted.recordId),
              hash: input.interpreted.recordId,
            },
          },
        }),
    ...(uiProjection === null
      ? {}
      : {
          uiPlanDataDigest: uiProjection.planDataDigest,
          uiPlanDigest: uiProjection.planDigest,
          nativeDataDigest: uiProjection.nativeDataDigest,
        }),
    ...(recordRoutes === undefined ? {} : { recordRoutes }),
    ...(listRoutes === undefined ? {} : { listRoutes }),
    ...(serverIdentitiesData === undefined
      ? {}
      : {
          serverIdentities: {
            url: serverIdentitiesData.servedPath,
            hash: serverIdentitiesData.digest,
          },
        }),
    // The single-flight publication: the browser installs it from here, so a patch never imports
    // the successor's cold module for it.
    ...(uiProjection !== null || input.client.singleFlightPublication === undefined
      ? {}
      : { singleFlightPublication: input.client.singleFlightPublication }),
    // The image's attachment support tables, with
    // `execution.attachmentHooks` only, so the page resolves anchors against what it runs.
    ...(uiProjection !== null || input.client.attachmentSupport === undefined
      ? {}
      : {
          attachmentSupport: [...input.client.attachmentSupport]
            .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
            .map(([slot, table]) => ({ slot, table })),
        }),
  };
  const catalog = {
    publication: { versionId: server.v },
    client: {
      path: uiProjection === null ? input.client.cold!.url : null,
      hash: uiProjection === null ? input.client.cold!.hash : null,
      revisionPath,
    },
    library: { path: input.client.library.url, hash: input.client.library.hash },
    style: { path: styleServedPath, styleId: finalStyle.artifact.artifactId },
  };
  const modules = new Map<string, EmittedModule>();
  for (const module of [
    ...(uiProjection === null ? [input.client.cold!] : []),
    input.client.library,
    ...(input.client.ecosystem === undefined ? [] : [input.client.ecosystem]),
    ...(input.libraryModules ?? []),
    ...(uiProjection === null ? input.client.dynamicModules : []),
    ...(uiProjection === null ? deltaEntries.map(([, module]) => module) : []),
  ]) {
    const prior = modules.get(module.hash);
    if (prior !== undefined && !Buffer.from(prior.bytes).equals(Buffer.from(module.bytes))) {
      throw new TypeError("one final client module identity names different bytes");
    }
    modules.set(module.hash, module);
  }
  // A projected module's bytes were issued or verified under its digest, and a client dependency's
  // are verified under its hash when it is published, so equal ids name equal bytes: one file.
  const projectedFiles = (uiProjection?.modules ?? []).filter((file) => !modules.has(file.digest));
  const shell = input.runtimeInputs.browserShell;
  const publicProjectAssets = input.facts.assets.saved.filter((asset) =>
    asset.path.startsWith("public/"),
  );
  // Admission refuses these (KST_ROUTE_RESERVED_HOST_PATH); the store's verifier reads `/__karst/style/*` files as
  // compiled style assets, so a publication that held one would not verify once stored.
  if (
    publicProjectAssets.some(
      (asset) =>
        publicFileReservedHostPathV1(`/${asset.path.slice("public/".length)}`) !== undefined,
    )
  ) {
    throw new TypeError("public project asset is served under a host-owned path");
  }
  // The style artifact names each asset it reaches by project content id; the bytes are the
  // project asset's, verified against that id above.
  const emittedStyleAssets = finalStyle.artifact.emittedAssets.assets.map((asset) => {
    const projectAsset = projectAssets.find((candidate) => candidate.path === asset.path);
    if (
      projectAsset === undefined ||
      projectAsset.contentId !== asset.contentId ||
      projectAsset.byteLength !== asset.byteLength ||
      projectAsset.mimeType !== asset.mimeType
    ) {
      throw new TypeError("final style asset differs from its selected project asset");
    }
    const { bytes } = input.facts.assets.saved.find((candidate) => candidate.path === asset.path)!;
    return Object.freeze({ projectAsset, bytes });
  });
  // Files are sorted by storage key below, so the ready ones lead without changing the result.
  const built = [
    ...split.files,
    ...(signalPlanData === undefined ? [] : [signalPlanData]),
    ...(serverIdentitiesData === undefined ? [] : [serverIdentitiesData]),
    ...(uiProjection?.dataFiles ?? []),
    ...(input.interpreted === undefined ? [] : await publishedClientDataFiles(input.interpreted)),
    ...(await publishedServerFiles(input, serverHalf)),
    ...(await publishedDebugFiles([
      ...modules.values(),
      ...projectedUiDebugModules(uiProjection, input.client.uiBrowserModules ?? []),
    ])),
    ...projectedFiles,
    ...(await Promise.all([
      publishedTextFile(
        BROWSER_SHELL_PUBLICATION_FILE_V4.indexHtml.storageKey,
        BROWSER_SHELL_PUBLICATION_FILE_V4.indexHtml.servedPath,
        BROWSER_SHELL_PUBLICATION_FILE_V4.indexHtml.role,
        shell.indexHtml,
      ),
      publishedTextFile(
        BROWSER_SHELL_PUBLICATION_FILE_V4.shellJavaScript.storageKey,
        BROWSER_SHELL_PUBLICATION_FILE_V4.shellJavaScript.servedPath,
        BROWSER_SHELL_PUBLICATION_FILE_V4.shellJavaScript.role,
        shell.shellJs,
      ),
      publishedTextFile(
        BROWSER_SHELL_PUBLICATION_FILE_V4.bootGuard.storageKey,
        BROWSER_SHELL_PUBLICATION_FILE_V4.bootGuard.servedPath,
        BROWSER_SHELL_PUBLICATION_FILE_V4.bootGuard.role,
        shell.bootGuardJs,
      ),
      publishedTextFile(
        BROWSER_SHELL_PUBLICATION_FILE_V4.shellCss.storageKey,
        BROWSER_SHELL_PUBLICATION_FILE_V4.shellCss.servedPath,
        BROWSER_SHELL_PUBLICATION_FILE_V4.shellCss.role,
        shell.shellCss,
      ),
      publishedTextFile(stylePath, styleServedPath, "browser-asset", css),
      ...(input.programStyle === undefined
        ? []
        : [
            publishedStyleIndexFile(input.programStyle.index, input.programStyle.indexFile),
            publishedStyleCorpusFile(input.programStyle.corpus as object),
          ]),
      ...emittedStyleAssets.map(({ projectAsset, bytes }) =>
        publishedBinaryFile(
          finalStyleAssetRoute(
            finalStyle.compileInputId,
            projectAsset.contentId as `pa1_b3:${string}`,
          ).slice(1),
          finalStyleAssetRoute(
            finalStyle.compileInputId,
            projectAsset.contentId as `pa1_b3:${string}`,
          ),
          "browser-asset",
          bytes,
        ),
      ),
      ...publicProjectAssets.map((asset) =>
        publishedBinaryFile(
          `project-assets/${asset.path.slice("public/".length)}`,
          `/${asset.path.slice("public/".length)}`,
          "browser-asset",
          asset.bytes,
        ),
      ),
      ...[...modules.values()].map(publishedModuleFile),
      publishedJsonFile(revisionPath.slice(1), revisionPath, "client-manifest", revisionManifest),
      publishedJsonFile(
        BROWSER_SHELL_PUBLICATION_FILE_V4.catalog.storageKey,
        BROWSER_SHELL_PUBLICATION_FILE_V4.catalog.servedPath,
        BROWSER_SHELL_PUBLICATION_FILE_V4.catalog.role,
        catalog,
      ),
    ])),
  ];
  const listed = listedPublicationFiles(built, finalFileBasis);
  const { files, byKey: fileByKey } = listed;
  const materialWithoutDigest = Object.freeze({
    versionId: server.v as ProjectVersionId,
    checkpointId: input.occurrence.head.projectId,
    files,
  });
  const material = Object.freeze({
    ...materialWithoutDigest,
    publicationDigest: publicationMaterialDigestOf(materialWithoutDigest, listed.blocks),
  });
  const receiptIdentity = Object.freeze({
    projectId: input.occurrence.head.projectId,
    carrier: Object.freeze({ ...carrier }),
    clientImageId: input.client.compilerExecutionId,
    coldModule:
      input.client.cold === undefined
        ? null
        : Object.freeze({
            url: input.client.cold.url,
            hash: input.client.cold.hash as ProjectContentDigest,
          }),
    styleAuthorityDigest: await projectPublicationDigestOf(persistedStyleAuthority),
    stylesheetGraph: Object.freeze({
      selectedEntries: finalStyle.selectedEntries,
      graphId: finalStyle.graphId,
      compileInputId: finalStyle.compileInputId,
      artifactId: finalStyle.artifact.artifactId as ProjectContentDigest,
      cssDigest,
    }),
    compilerInputs,
  });
  const receipt = await deriveProjectPublicationReceipt({
    acceptedRevisionId: input.occurrence.acceptedRevisionId,
    acceptedHead: input.occurrence.head,
    checkpointDigest,
    ...receiptIdentity,
    artifactDigests: publicationArtifactDigests(files),
    publicationDigest: material.publicationDigest,
    versionId: material.versionId,
    sourceOnly,
  });
  // Module annotations and island link imports name other published files by URL.
  requirePublishedDebugClosure(files, fileByKey);
  if (uiProjection !== null) {
    const moduleFile = (module: EmittedModule): ProjectPublishedFile =>
      fileByKey.get(module.url.slice(1))!;
    requireIslandClientModules(files, uiProjection, moduleFile(input.client.library), [
      ...(input.client.ecosystem === undefined ? [] : [moduleFile(input.client.ecosystem)]),
      ...(uiLibrary === undefined ? [] : [uiLibrary]),
    ]);
  }
  // This function built every part of the publication from admitted owner outputs and derived its
  // digests, so it owns the result without re-deriving it. Publications read from accepted
  // history are owned by `ownCarriedPublication`.
  const publication: BoundProjectPublication = Object.freeze({
    receipt,
    checkpoint: archive.value as Readonly<Record<string, unknown>>,
    material,
  });
  // The handoff pairs server sites with the release `input.previous` serves, whose plan it reads.
  let uiHandoff: PublicationUiHandoffV1 | undefined;
  if (uiProjection !== null && correspondence !== undefined && input.previous !== undefined) {
    // The served release is owned, so its plan reads cleanly; a client-root plan has no handoff.
    uiHandoff = publicationUiHandoffV1(
      {
        publicationDigest: input.previous.material.publicationDigest,
        acceptedHead: input.previous.receipt.acceptedHead,
        plan: publicationUiPlan(input.previous),
      },
      uiProjection.plan,
      correspondence,
      input.correspondence!.authoredSites,
    );
  }
  publicationDescriptorBlocks.set(publication, Promise.resolve(listed.blocks));
  ownedPublications.set(
    publication,
    Object.freeze({
      checkpoint: completeCheckpoint,
      environmentNames: completeCheckpoint.environmentNames,
      ...(uiHandoff === undefined ? {} : { uiHandoff }),
    }),
  );
  // These projected files were built from the accepted UI artifact. Keep the plan already admitted
  // from it; cold/external publications still use the checked parts decoder.
  if (uiProjection !== null)
    revisionUiPlans.set(
      publication.material,
      Object.freeze({
        digest: uiProjection.planDataDigest,
        plan: uiProjection.plan,
      }),
    );
  return publication;
}

/**
 * Own a publication value `retainedProjectPublicationFromAcceptedRevision` read from accepted
 * history sidecars. The builder wrote every one of them and history hashed each against its id
 * when it loaded it, so this decodes their shapes and checks nothing the builder's own
 * construction already guarantees: no digest, route, roster or cross-reference is re-derived.
 */
function ownCarriedPublication(value: unknown): BoundProjectPublication {
  const record = exactRecord(value, ["receipt", "checkpoint", "material"], "bound publication");
  const receipt = ownProjectPublicationReceipt(record.receipt);
  const materialRecord = exactRecord(
    record.material,
    ["versionId", "checkpointId", "files", "publicationDigest"],
    "material",
  );
  if (!Array.isArray(materialRecord.files)) throw new TypeError("material.files is invalid");
  const files = materialRecord.files.map((file, index) => ownFile(file, index));
  const { value: persisted } = snapshotCanonicalPublicationJson(record.checkpoint);
  const checkpoint = exactRecord(persisted, Object.keys(persisted as object), "checkpoint");
  const expanded = (retainedExpandedCheckpoints.get(receipt.checkpointDigest) ??
    expandPublicationCheckpoint(
      checkpoint,
      files,
    )) as unknown as FinalProjectPublicationCheckpointV6;
  const owned = Object.freeze({
    receipt,
    checkpoint: persisted as Readonly<Record<string, unknown>>,
    material: Object.freeze({
      versionId: receipt.versionId,
      checkpointId: receipt.projectId,
      files: Object.freeze(files),
      publicationDigest: materialRecord.publicationDigest as ProjectContentDigest,
    }),
  });
  ownedPublications.set(
    owned,
    Object.freeze({ checkpoint: expanded, environmentNames: expanded.environmentNames }),
  );
  return owned;
}

/**
 * The full client module an accepted revision served, from its retained serving contract, or null
 * for an island publication or unreadable contract. Restart promotes restored client link scans only
 * when the link reproduces this hash, so this read gates reuse and does not re-own the publication;
 * `retainedProjectPublicationFromAcceptedRevision` refuses a malformed contract.
 */
export function acceptedServedClientModuleHash(
  sidecars: readonly Readonly<{ kind: string; id: string; bytes: Uint8Array }>[],
  servingContractId: string,
): string | null {
  const artifact = sidecars.find(
    (value) => value.kind === "artifact" && value.id === servingContractId,
  );
  if (artifact === undefined) return null;
  let cold = retainedServingContracts.get(artifact.id)?.value.publication.receipt
    .coldModule as unknown;
  if (cold === undefined) {
    try {
      const envelope = JSON.parse(DEC.decode(artifact.bytes)) as {
        readonly kind?: unknown;
        readonly value?: {
          readonly publication?: { readonly receipt?: { readonly coldModule?: unknown } };
        };
      };
      if (envelope.kind === SERVING_CONTRACT_KIND)
        cold = envelope.value?.publication?.receipt?.coldModule;
    } catch {
      return null;
    }
  }
  const hash = (cold as { readonly hash?: unknown } | null | undefined)?.hash;
  return typeof hash === "string" ? hash : null;
}

/** Own the exact pre-WAL publication named by the retained serving contract. */
export async function retainedProjectPublicationFromAcceptedRevision(input: {
  readonly loaded: RetainedLoadedAcceptedRevisionV2;
  readonly intent: ProjectDeliveryIntentV4;
}): Promise<BoundProjectPublication> {
  if (
    input.loaded.material.deliveryIntent?.intentId !== input.intent.intentId ||
    input.loaded.value.deliveryIntentId !== input.intent.intentId
  ) {
    throw new TypeError("retained delivery intent differs from accepted history");
  }
  const artifact = input.loaded.material.sidecars.find(
    (value) => value.kind === "artifact" && value.id === input.intent.servingContractId,
  );
  if (artifact === undefined) throw new TypeError("retained serving contract is absent");
  const retained = retainedServingContracts.get(artifact.id);
  const retainedMatches =
    retained !== undefined &&
    (retained.bytes === artifact.bytes ||
      Buffer.from(retained.bytes).equals(Buffer.from(artifact.bytes)));
  let value: RetainedServingContract;
  if (retainedMatches) {
    retainedServingContracts.delete(artifact.id);
    retainedServingContracts.set(artifact.id, retained);
    value = retained.value;
  } else {
    let decoded: unknown;
    try {
      decoded = JSON.parse(DEC.decode(artifact.bytes)) as unknown;
    } catch (error) {
      throw new TypeError("retained serving contract is not JSON", { cause: error });
    }
    const envelope = exactRecord(
      decoded,
      ["kind", "revision", "value"],
      "retained serving contract",
    );
    if (envelope.kind !== SERVING_CONTRACT_KIND) {
      throw new TypeError("retained serving contract kind is unsupported");
    }
    value = exactRecord(
      envelope.value,
      [
        "browserShellRuntimeId",
        "clientArtifactId",
        "projectId",
        "publication",
        "serverArtifactId",
        "styleArtifactId",
      ],
      "retained serving contract value",
    ) as unknown as RetainedServingContract;
    const publication = exactRecord(
      value.publication,
      ["receipt", "checkpoint", "material"],
      "retained serving contract publication",
    );
    // This private parsed envelope and later publication ownership share one detached snapshot.
    // Its canonical text serves both checks; the complete envelope must still match the bytes.
    publication.checkpoint = snapshotCanonicalPublicationJson(publication.checkpoint).value;
    if (
      envelope.revision !== 1 ||
      canonicalPublicationJson(envelope) !== DEC.decode(artifact.bytes)
    ) {
      throw new TypeError("retained serving contract is not canonical");
    }
  }
  if (
    value.browserShellRuntimeId !== input.intent.browserShellRuntimeId ||
    value.clientArtifactId !== input.intent.clientArtifactId ||
    value.projectId !== input.intent.head.projectId ||
    value.serverArtifactId !== input.intent.serverArtifactId ||
    value.styleArtifactId !== (input.intent.style?.styleArtifactId ?? null)
  ) {
    throw new TypeError("retained serving contract names different delivery artifacts");
  }
  let publication: BoundProjectPublication;
  // The read publication becomes the next build's basis once every check below has passed.
  let carriedBasis: PublicationFileBasis | undefined;
  if (retainedMatches) {
    publication = value.publication;
  } else {
    const sidecars = new Map(
      input.loaded.material.sidecars
        .filter((sidecar) => sidecar.kind === "artifact")
        .map((sidecar) => [sidecar.id, sidecar.bytes]),
    );
    // A served project asset's bytes are the loaded asset's, read from its own object; the
    // manifest check below binds the publication to this revision's assets.
    // Each row's `bytes` reads a copy, so only a served asset is read.
    const assetsByPath = new Map(
      input.loaded.material.assets.assets.map((asset) => [asset.path, asset]),
    );
    const assetPathsById = new Map<string, string>(
      input.loaded.material.assetRefs.map((ref) => [ref.contentId, ref.path]),
    );
    const bytesOf = (descriptor: Readonly<Record<string, unknown>>) => {
      const asset = servedProjectAssetOf(descriptor);
      if (asset === undefined) return sidecars.get(carriedArtifactIdOf(descriptor));
      const path = "path" in asset ? asset.path : assetPathsById.get(asset.contentId);
      return path === undefined ? undefined : assetsByPath.get(path)?.bytes;
    };
    // Every sidecar was hashed against its id when history loaded it, an interpreted one under the
    // scheme the intent names for it.
    const nfKinds = new Map<string, NfDataBinding["kind"]>(
      deliveryInterpretedArtifactKindsV1(input.intent.interpreted),
    );
    for (const id of input.intent.interpreted?.partIds ?? []) nfKinds.set(id, "part");
    const carriedBlocks: PublicationDescriptorBlock[] = [];
    publication = ownCarriedPublication(
      inlinePublication(
        publicationFromDescriptorBlocks(value.publication, (id) => {
          const bytes = sidecars.get(id);
          const block = decodeDescriptorBlock(bytes);
          carriedBlocks.push(
            Object.freeze({ ...block, piece: Object.freeze({ id, bytes: bytes! }) }),
          );
          return block;
        }),
        "retained serving contract publication",
        bytesOf,
        (id) => nfKinds.get(id as `b3:${string}`),
      ),
    );
    // History hashed these block sidecars against their ids, and the publication was read from
    // them, so its commit and the next edit's blocks encode none of them again. The id list is
    // ascending by prefix (the decoder above refuses another order).
    const blocks = Object.freeze(carriedBlocks);
    publicationDescriptorBlocks.set(publication, Promise.resolve(blocks));
    carriedBasis = Object.freeze({ files: publication.material.files, blocks });
  }
  const archive = ownedPublications.get(publication)!.checkpoint!;
  const archiveSourceTarget = certifiedSourceTargetV1(archive.sourceTarget);
  const archiveApplicationPlan = currentClientApplicationPlanV1(archive.applicationPlan);
  if (
    publication.receipt.acceptedRevisionId !== input.loaded.value.acceptedRevisionId ||
    publication.receipt.acceptedHead.sessionId !== input.intent.head.sessionId ||
    publication.receipt.acceptedHead.walEpoch !== input.intent.head.walEpoch ||
    publication.receipt.acceptedHead.seq !== input.intent.head.seq ||
    publication.receipt.acceptedHead.projectId !== input.intent.head.projectId
  ) {
    throw new TypeError("retained publication belongs to another accepted revision");
  }
  if (
    archive.sourceManifestId !== input.intent.sourceManifestId ||
    archive.projectAssetManifestId !== input.intent.projectAssetManifestId ||
    !sameCertifiedSourceTargetV1(archiveSourceTarget, input.intent.sourceTarget) ||
    !sameCertifiedSourceTargetV1(archiveApplicationPlan.sourceTarget, archiveSourceTarget) ||
    archiveApplicationPlan.imageId !== input.intent.clientArtifactId
  ) {
    throw new TypeError(
      "retained publication carries different accepted source or asset manifests",
    );
  }
  if (
    (input.intent.style !== undefined &&
      publication.receipt.stylesheetGraph.artifactId !== input.intent.style.styleArtifactId) ||
    publication.receipt.compilerInputs.ecosystemCandidateDigest !==
      (input.intent.ecosystem?.ecosystemCandidateDigest ?? null)
  ) {
    throw new TypeError("retained publication was built from different accepted dependencies");
  }
  const debugIds = [
    ...new Set(
      publication.material.files
        .filter((file) => file.role === "client-debug")
        .map((file) => file.digest),
    ),
  ].sort();
  if (!sameCanonicalPublicationValue(debugIds, input.intent.debugArtifactIds ?? [])) {
    throw new TypeError("retained publication debug artifacts differ from delivery intent");
  }
  const pieceIds = publication.material.files
    .filter((file) => file.role === "server-piece")
    .map((file) => file.digest)
    .sort();
  if (!sameCanonicalPublicationValue(pieceIds, input.intent.serverPieceIds ?? [])) {
    throw new TypeError("retained publication server pieces differ from delivery intent");
  }
  // History hashed every sidecar against its id when it loaded it, so presence is the check.
  for (const id of debugIds) {
    if (
      !input.loaded.material.sidecars.some(
        (sidecar) => sidecar.kind === "artifact" && sidecar.id === id,
      )
    ) {
      throw new TypeError("retained debug artifact is missing");
    }
  }
  if (retainedMatches) return publication;
  // History required the browser-shell runtime artifact under the intent's id and hashed the
  // shell files and the serving contract naming the shell digest, so it is not encoded again.
  const server = publication.material.files.find((file) => file.role === "server-artifact");
  if (
    publication.receipt.clientImageId !== input.intent.clientArtifactId ||
    server === undefined ||
    // The server artifact file holds the sidecar bytes history verified under its digest.
    server.digest !== input.intent.serverArtifactId
  ) {
    throw new TypeError(
      "retained publication bytes do not re-derive the delivery artifact identities",
    );
  }
  // A restart settles its retained delivery twice; the second read of the same contract bytes
  // takes the byte-equal path above instead of re-owning the whole publication.
  retainServingContract(artifact.id, artifact.bytes, value, publication);
  finalFileBasis.current = carriedBasis;
  return publication;
}

function exactPublicationOf(
  loaded: RetainedLoadedAcceptedRevisionV2,
  selector: ProjectPublicationActivationSelector,
): Promise<BoundProjectPublication> {
  const intent = loaded.material.deliveryIntent;
  if (
    loaded.value.acceptedRevisionId !== selector.acceptedRevisionId ||
    loaded.value.acceptedRecordId !== selector.acceptedRecordId ||
    !sameFinalHead(loaded.value.head, selector.head) ||
    intent === undefined
  ) {
    throw new TypeError("accepted history has no exact serving material for the selected revision");
  }
  return retainedProjectPublicationFromAcceptedRevision({ loaded, intent });
}

/**
 * The exact publication of one accepted revision, built from accepted history's loaded material.
 * Refuses a selector history does not hold or whose record carries no delivery intent.
 */
export async function publicationAt(
  history: Pick<NativeAcceptedProjectHistory, "loadAcceptedRevision">,
  selector: ProjectPublicationActivationSelector,
): Promise<BoundProjectPublication> {
  const loaded = await history.loadAcceptedRevision(
    Object.freeze({
      acceptedRevisionId: selector.acceptedRevisionId,
      acceptedRecordId: selector.acceptedRecordId,
    }),
  );
  if (loaded.kind !== "loaded") {
    throw new TypeError(
      `accepted history cannot load the selected revision: ${loaded.diagnostics[0]?.code ?? "held"}`,
    );
  }
  return exactPublicationOf(loaded, selector);
}

/** {@link publicationAt} over a read-only history open (the tenant publisher). */
export async function publicationAtReadOnly(
  history: Pick<AcceptedProjectHistoryReadOnly, "loadAcceptedRevisionMaterial">,
  selector: ProjectPublicationActivationSelector,
): Promise<BoundProjectPublication> {
  const loaded = await history.loadAcceptedRevisionMaterial(
    Object.freeze({
      acceptedRevisionId: selector.acceptedRevisionId,
      acceptedRecordId: selector.acceptedRecordId,
    }),
  );
  return exactPublicationOf({ value: loaded.accepted, material: loaded.material }, selector);
}

export interface RetainedAcceptedStylesheetV2 {
  readonly contentId: `b3:${string}`;
  readonly bytes: Uint8Array;
}

/** Decode the exact accepted stylesheet from verified retained history material. */
export async function retainedAcceptedStylesheetV2(
  loaded: AcceptedProjectHistoryReadOnlyLoadedRevision,
): Promise<RetainedAcceptedStylesheetV2 | null> {
  const intent = loaded.material.deliveryIntent;
  if (intent === undefined) return null;
  const publication = await retainedProjectPublicationFromAcceptedRevision({
    loaded: Object.freeze({ value: loaded.accepted, material: loaded.material }),
    intent,
  });
  const storageKey = `assets/style.${publication.receipt.stylesheetGraph.artifactId.slice("b3:".length)}.css`;
  const stylesheet = publication.material.files.find((file) => file.storageKey === storageKey);
  if (
    stylesheet === undefined ||
    stylesheet.role !== "browser-asset" ||
    stylesheet.digest !== publication.receipt.stylesheetGraph.cssDigest
  ) {
    throw new TypeError("retained accepted stylesheet differs from its publication receipt");
  }
  return Object.freeze({
    contentId: stylesheet.digest,
    bytes: Uint8Array.from(projectPublishedFileBytes(stylesheet)),
  });
}
