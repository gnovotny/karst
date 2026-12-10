/**
 * Operation artifact projection: derived rows → one {@link VersionArtifact}.
 * Rows ride the artifact unchanged; a row names no carrier, and its version is
 * its `operationVersion`. {@link admitServerOperationArtifactRows} is the one
 * admission function both gate and publish call — not the host re-derivation.
 */
import { hashCanonicalId, canonicalBytewiseCompare, uvarint } from "@karst/crypto";
import { workCount, workEnd, workStart } from "@karst/crypto/work";
import type { ProjectCallableAnalysis } from "@karst/nf-effects";
import { inlineServerFunctionSitesOf, nativeFactsViewV1 } from "@karst/nf-transform";
import {
  nativeSolidDataOperationsEntryBytesOf,
  type AdmittedNativeSolidDataOperationsArtifact,
} from "@karst/atlas";
import { encodeTransportValue } from "@karst/server-operation";
import {
  AcceptedServerArtifactAdmissionError,
  acceptedServerArtifactPieceOf,
  encodeAcceptedServerArtifactWithId,
  type AcceptedServerArtifactPiece,
  type AcceptedServerArtifactPieces,
  type VersionArtifact,
} from "@karst/app-host/publication";
import type { ClientRestoreGuardV1 } from "@karst/client-compiler/session-compile";
import { moduleStatements, someChild, type NormNode } from "@karst/nf-core";

import type { ProjectAnalysisServerPieceV2 } from "./project-analysis-snapshot-v2.js";
import { PublishError } from "./publish-error";
import type { ServerAnalysisFrameV1 } from "./server-analysis-retention.js";
import type { ColdFactSnapshot } from "./project-revision-preparer.js";
import { projectServerContributorProjectionOriginV1 } from "./project-server-contributor-projection.js";
import type { ProjectServerContributorProjectionV1 } from "./project-server-contributor-projection.js";
import {
  isAuthenticServerOperationDerivationRosterV1,
  serverOperationDerivationOriginV1,
  serverOperationSourcePathV1,
  type ServerOperationDerivationOriginV1,
  type ServerOperationArtifactRow,
} from "./server-operation-derive";
import {
  concatBytes,
  lengthPrefixedBytes,
  lengthPrefixedText,
} from "./project-preparation-codec-internal.js";

export interface ServerOperationClaimOwnerV1 {
  readonly rows: readonly ServerOperationArtifactRow[];
  readonly sourcePaths: readonly string[];
  readonly artifactVersion: string;
  readonly artifactAuthorityId: `b3:${string}`;
  readonly artifact: VersionArtifact;
  readonly artifactBytes: Uint8Array;
  readonly carrierPath: string;
  readonly carrierModuleId: string;
  readonly derivation: ServerOperationDerivationOriginV1;
  readonly contributorPaths: readonly string[];
  readonly entityPaths: readonly string[];
}

const SERVER_OPERATION_CLAIM_OWNERS = new WeakMap<object, ServerOperationClaimOwnerV1>();
const AUTHENTIC_SERVER_OPERATION_CLAIM_OWNERS = new WeakSet<ServerOperationClaimOwnerV1>();
const SERVER_OPERATION_SOURCE_PATH_INDEX = new WeakMap<
  ServerOperationClaimOwnerV1,
  ReadonlySet<string>
>();
const SERVER_OPERATION_RETAINED_PROJECT_FILES = new WeakMap<
  ServerOperationClaimOwnerV1,
  ReadonlyMap<string, ServerOperationDerivationOriginV1["project"]["files"][number]>
>();
type PendingServerOperationClaimOwnerV1 = Omit<
  ServerOperationClaimOwnerV1,
  "artifactAuthorityId" | "artifact" | "artifactBytes" | "contributorPaths" | "entityPaths"
>;
const PENDING_SERVER_OPERATION_CLAIM_OWNERS = new WeakMap<
  object,
  PendingServerOperationClaimOwnerV1
>();
const PENDING_SERVER_OPERATION_ORIGINAL_ROWS = new WeakMap<
  object,
  readonly ServerOperationArtifactRow[]
>();
const SERVER_OPERATION_CONTRIBUTOR_PROJECTIONS = new WeakMap<
  VersionArtifact,
  ProjectServerContributorProjectionV1
>();
const SERVER_OPERATION_NATIVE_SOLID_DATA_OPERATIONS = new WeakMap<
  VersionArtifact,
  AdmittedNativeSolidDataOperationsArtifact
>();
const SERVER_OPERATION_PROGRAM_IDS = new WeakMap<
  object,
  ServerOperationDerivationOriginV1["project"]["id"]
>();
/**
 * Canonical encodings of an emitted artifact's rows and project module statements, by identity.
 */
const ARTIFACT_ENCODING_PIECES = new WeakMap<VersionArtifact, AcceptedServerArtifactPieces>();

interface RetainedEncodingPieceV1 {
  /** What the encoding is of: a row object, or a module's NF content id. */
  readonly of: object | string;
  /** A row's one piece, or a module's top-level statement pieces in statement order. */
  readonly encoding: readonly AcceptedServerArtifactPiece[];
}

/**
 * One module's encodings as the restart snapshot stores them: its statements, in order, and its
 * operation rows.
 */
interface RestoredServerArtifactPieceV1 {
  readonly moduleId?: string;
  readonly statements: readonly AcceptedServerArtifactPiece[];
  /** By callable id; a row encoding names its row's operation version. */
  readonly rows: ReadonlyMap<
    string,
    Readonly<{ operationVersion: string; piece: AcceptedServerArtifactPiece }>
  >;
}

/** Restart snapshot module pieces of one accepted server artifact, by source path. */
export type ServerArtifactPieceRestoreV1 = ReadonlyMap<string, RestoredServerArtifactPieceV1>;

/**
 * Key restart snapshot module pieces by path: a module's statement rows in order, which must name
 * one module id, and its operation rows, each once. The snapshot decode bound each piece's bytes
 * to its id. A piece the artifact references under another id changes the server artifact id, so
 * restored pieces serve only an artifact equal to the accepted one.
 */
export function restoreServerArtifactPiecesV1(
  pieces: readonly ProjectAnalysisServerPieceV2[],
): ServerArtifactPieceRestoreV1 {
  const restored = new Map<
    string,
    {
      moduleId?: string;
      statements: AcceptedServerArtifactPiece[];
      rows: Map<string, Readonly<{ operationVersion: string; piece: AcceptedServerArtifactPiece }>>;
    }
  >();
  for (const { row, bytes } of pieces) {
    const [path, moduleId, id, callableId] = row;
    let module = restored.get(path);
    if (module === undefined) restored.set(path, (module = { statements: [], rows: new Map() }));
    const piece = Object.freeze({ id, bytes });
    if (callableId === undefined) {
      if (module.moduleId !== undefined && module.moduleId !== moduleId) {
        throw new TypeError("stored server pieces name two modules at one path");
      }
      module.moduleId = moduleId;
      module.statements.push(piece);
    } else {
      if (module.rows.has(callableId)) {
        throw new TypeError("stored server piece repeats an operation row");
      }
      module.rows.set(callableId, Object.freeze({ operationVersion: moduleId, piece }));
    }
  }
  return restored;
}

/** Each piece's snapshot row, kept by object so an unchanged module's row keeps its page. */
const PIECE_ROWS = new WeakMap<AcceptedServerArtifactPiece, ProjectAnalysisServerPieceV2["row"]>();

/**
 * The restart snapshot pieces of `artifact`'s canonical project and operation rows, when this
 * process encoded them.
 */
export function serverArtifactSnapshotPiecesV1(
  artifact: VersionArtifact,
): readonly ProjectAnalysisServerPieceV2[] {
  const pieces = ARTIFACT_ENCODING_PIECES.get(artifact);
  if (pieces === undefined) return [];
  const rowOf = (
    piece: AcceptedServerArtifactPiece,
    path: string,
    moduleId: string,
    callableId?: string,
  ): ProjectAnalysisServerPieceV2 => {
    let row = PIECE_ROWS.get(piece);
    if (row?.[0] !== path || row[1] !== moduleId || row[3] !== callableId) {
      row = Object.freeze(
        callableId === undefined
          ? ([path, moduleId, piece.id] as const)
          : ([path, moduleId, piece.id, callableId] as const),
      );
      PIECE_ROWS.set(piece, row);
    }
    return Object.freeze({ row, bytes: piece.bytes });
  };
  const rows = artifact.serverOperations ?? [];
  const sourcePaths = PENDING_SERVER_OPERATION_CLAIM_OWNERS.get(rows)?.sourcePaths;
  return [
    ...(artifact.canonicalProject?.files ?? []).flatMap((file) => {
      const statements = moduleStatements(file.module).map((child) => pieces.get(child));
      return statements.every((piece) => typeof piece === "object")
        ? statements.map((piece) => rowOf(piece, file.path, file.module.id))
        : [];
    }),
    ...rows.flatMap((row, at) => {
      const piece = pieces.get(row);
      const path = sourcePaths?.[at];
      return piece === undefined || typeof piece === "string" || path === undefined
        ? []
        : [rowOf(piece, path, row.operationVersion, row.callableId)];
    }),
  ];
}

/**
 * Encode once, and retain per module, the artifact parts that recur across edits: each row and
 * each top-level statement of each module of the canonical or linked project. A part is reused
 * while its frame key holds and it is the identical value (the same derived row object, the
 * statements of a module with the same NF content id); the claim owner splices them into the
 * artifact's one canonical encoding. A row's part is keyed by its callable id and operation version
 * and outlives an edit to its module while both hold; the identical row object is still its only
 * match. A changed module encodes only the statements the codec does not already hold by content id
 * (`artifactPieceOf`).
 */
export function retainServerArtifactEncodingPiecesV1(
  artifact: VersionArtifact,
  frame: ServerAnalysisFrameV1,
): void {
  const pieces = new Map<object, AcceptedServerArtifactPiece>();
  // A module's NF nodes are re-issued on every derivation, but its statements' encodings are a
  // function of its tree, which its content id names; a row's encoding is held only by the
  // identical row. `values[i]` is encoded by `encoding[i]`.
  const piece = (
    path: string,
    name: string,
    key: string,
    values: readonly object[],
    of: object | string,
    encode: () => readonly AcceptedServerArtifactPiece[],
    restored?: readonly AcceptedServerArtifactPiece[],
    /** Survive a change to the module while this holds (`ServerAnalysisPartV1.readKey`). */
    readKey?: string,
  ): void => {
    const bind = (encoding: readonly AcceptedServerArtifactPiece[]): void =>
      values.forEach((value, index) => pieces.set(value, encoding[index]!));
    // Each piece also holds its decoded copy (accepted-artifact-pieces.ts).
    const bytes = (encoding: readonly AcceptedServerArtifactPiece[]): number =>
      encoding.reduce((total, part) => total + 64 + 4 * part.bytes.byteLength, 0);
    const retained = frame.reuse<RetainedEncodingPieceV1>(
      path,
      name,
      key,
      readKey === undefined ? undefined : () => readKey,
    );
    if (retained?.of === of) {
      bind(retained.encoding);
      return;
    }
    if (restored !== undefined && restored.length === values.length) {
      frame.adopt<RetainedEncodingPieceV1>(path, name, key, {
        value: Object.freeze({ of, encoding: restored }),
        bytes: bytes(restored),
        ...(readKey === undefined ? {} : { readKey }),
      });
      bind(restored);
      return;
    }
    const encoding = Object.freeze(encode());
    frame.retain<RetainedEncodingPieceV1>(path, name, key, {
      value: Object.freeze({ of, encoding }),
      bytes: bytes(encoding),
      ...(readKey === undefined ? {} : { readKey }),
    });
    bind(encoding);
  };
  for (const file of artifact.canonicalProject?.files ?? []) {
    const stored = frame.restored(file.path) as RestoredServerArtifactPieceV1 | undefined;
    const statements = moduleStatements(file.module);
    piece(
      file.path,
      "encoded-module",
      file.module.id,
      statements,
      file.module.id,
      () => statements.map((child) => acceptedServerArtifactPieceOf(child)),
      stored?.moduleId === file.module.id ? stored.statements : undefined,
    );
  }
  const rows = artifact.serverOperations ?? [];
  const sourcePaths = PENDING_SERVER_OPERATION_CLAIM_OWNERS.get(rows)?.sourcePaths;
  if (sourcePaths !== undefined) {
    rows.forEach((row, index) => {
      const path = sourcePaths[index]!;
      const stored = (frame.restored(path) as RestoredServerArtifactPieceV1 | undefined)?.rows.get(
        row.callableId,
      );
      // A stored piece is only a candidate for this row: the restore attempt's artifact id
      // comparison rejects an attempt whose spliced piece is not this row's encoding.
      piece(
        path,
        `encoded-row\0${row.callableId}`,
        row.operationVersion,
        [row],
        row,
        () => [acceptedServerArtifactPieceOf(row)],
        stored?.operationVersion === row.operationVersion ? [stored.piece] : undefined,
        row.operationVersion,
      );
    });
  }
  ARTIFACT_ENCODING_PIECES.set(artifact, pieces);
}

/** The modules whose encoding pieces an artifact holds: its canonical project's. */
export function serverArtifactPiecePathsV1(artifact: VersionArtifact): readonly string[] {
  return (artifact.canonicalProject?.files ?? []).map((file) => file.path);
}

/** Identity of the server-executable declaration partitions, excluding client-only modules. */
export function serverOperationProgramIdV1(
  project: ServerOperationDerivationOriginV1["project"],
): ServerOperationDerivationOriginV1["project"]["id"] {
  // The id reads only the files: a frozen files array keys it, so projects sharing it share one.
  const owner = Object.isFrozen(project.files) ? project.files : project;
  const retained = SERVER_OPERATION_PROGRAM_IDS.get(owner);
  if (retained !== undefined) return retained;
  const rows = project.files
    .flatMap((file) =>
      [...file.module.serverFunctionNodes.values()].map((node) => `${file.path}\0${node.id}`),
    )
    .sort(canonicalBytewiseCompare);
  const digest = hashCanonicalId("b3:", new TextEncoder().encode(JSON.stringify(rows)));
  const id =
    `prj_${digest.slice("b3:".length)}` as ServerOperationDerivationOriginV1["project"]["id"];
  SERVER_OPERATION_PROGRAM_IDS.set(owner, id);
  return id;
}

/** Evidence exists only for the exact row roster admitted onto a carrier. */
function serverOperationClaimOwnerV1(
  rows: readonly ServerOperationArtifactRow[],
): ServerOperationClaimOwnerV1 | undefined {
  return SERVER_OPERATION_CLAIM_OWNERS.get(rows);
}

export function isAuthenticServerOperationClaimOwnerV1(
  owner: ServerOperationClaimOwnerV1,
): boolean {
  return AUTHENTIC_SERVER_OPERATION_CLAIM_OWNERS.has(owner);
}

const FROZEN_PUBLISHED_ROWS = new WeakSet<object>();
/** These authentic producer records are readonly JSON; seal borrowed nested facts once. */
function freezePublishedRows(value: unknown): void {
  if (value === null || typeof value !== "object" || FROZEN_PUBLISHED_ROWS.has(value)) return;
  if (value instanceof Uint8Array)
    throw new TypeError("published route/entity rows must be JSON data");
  for (const child of Object.values(value)) freezePublishedRows(child);
  Object.freeze(value);
  FROZEN_PUBLISHED_ROWS.add(value);
}

/** Bind one exact final publisher artifact to its authentic analysis projection. */
export function retainServerOperationContributorProjectionV1(
  artifact: VersionArtifact,
  projection: ProjectServerContributorProjectionV1,
): VersionArtifact {
  if (!Object.isFrozen(artifact) || SERVER_OPERATION_CONTRIBUTOR_PROJECTIONS.has(artifact)) {
    throw new TypeError("server contributor projection requires one frozen final artifact");
  }
  const rows = artifact.serverOperations;
  const pending = rows === undefined ? undefined : PENDING_SERVER_OPERATION_CLAIM_OWNERS.get(rows);
  const originalRows =
    rows === undefined ? undefined : PENDING_SERVER_OPERATION_ORIGINAL_ROWS.get(rows);
  const origin = projectServerContributorProjectionOriginV1(projection);
  if (
    rows === undefined ||
    pending === undefined ||
    originalRows === undefined ||
    origin === undefined ||
    origin.derivation !== pending.derivation ||
    origin.rows !== originalRows ||
    origin.serverModules !== artifact.serverModules ||
    ((artifact.entities?.length ?? 0) === 0
      ? origin.entities.length !== 0
      : origin.entities !== artifact.entities)
  ) {
    throw new TypeError("server contributor projection does not own the final artifact roster");
  }
  // The analysis-only project is the contributor projection's, interpreted or ESM: a module the
  // server reads nothing of stays out, so its edit leaves the artifact unchanged.
  if (artifact.canonicalProject !== projection.canonicalProject) {
    throw new TypeError("server contributor projection does not own the artifact project");
  }
  // The projection proved these are the producer's exact readonly records. Preserve that
  // invariant through publication so later UI-only rebinding retains each body by identity.
  freezePublishedRows(artifact.routes);
  freezePublishedRows(artifact.entities);
  SERVER_OPERATION_CONTRIBUTOR_PROJECTIONS.set(artifact, projection);
  return artifact;
}

/** Bind final artifact bytes to the exact admitted native input used by publication. */
export function retainServerOperationNativeSolidDataOperationsV1(
  artifact: VersionArtifact,
  native: AdmittedNativeSolidDataOperationsArtifact,
): VersionArtifact {
  const expected = nativeSolidDataOperationsEntryBytesOf(native);
  if (
    !Object.isFrozen(artifact) ||
    artifact.nativeSolidDataOperations === undefined ||
    SERVER_OPERATION_NATIVE_SOLID_DATA_OPERATIONS.has(artifact) ||
    !Buffer.from(
      artifact.nativeSolidDataOperations.buffer,
      artifact.nativeSolidDataOperations.byteOffset,
      artifact.nativeSolidDataOperations.byteLength,
    ).equals(expected)
  ) {
    throw new TypeError("native operation authority does not own the final artifact bytes");
  }
  SERVER_OPERATION_NATIVE_SOLID_DATA_OPERATIONS.set(artifact, native);
  return artifact;
}

/** The derivation of an emitted artifact's rows, before or after its claim owner exists. */
export function serverOperationArtifactDerivationV1(
  artifact: VersionArtifact,
): ServerOperationDerivationOriginV1 | undefined {
  const rows = artifact.serverOperations;
  return rows === undefined
    ? undefined
    : PENDING_SERVER_OPERATION_CLAIM_OWNERS.get(rows)?.derivation;
}

/**
 * Rebind an exact emitted server artifact under a replaced UI carrier. Every
 * other field keeps the same value and position, so the result is the artifact
 * the publisher builds for the same server graph and UI plan. The row roster is
 * a fresh array so the successor owns its claim owner exclusively. The emitted
 * artifact need not be encoded or admitted: its claim owner encodes, admits and
 * hashes the rebound result once.
 */
export function rebindServerOperationArtifactUiV1(
  before: VersionArtifact,
  uiArtifact: Uint8Array | undefined,
  assets?: VersionArtifact["assets"],
): VersionArtifact {
  const rows = before.serverOperations;
  const pending = rows === undefined ? undefined : PENDING_SERVER_OPERATION_CLAIM_OWNERS.get(rows);
  const originalRows =
    rows === undefined ? undefined : PENDING_SERVER_OPERATION_ORIGINAL_ROWS.get(rows);
  if (rows === undefined || pending === undefined || originalRows === undefined) {
    throw new TypeError("server UI rebinding requires an authenticated emitted artifact");
  }
  const successorRows = Object.freeze([...pending.rows]);
  PENDING_SERVER_OPERATION_CLAIM_OWNERS.set(
    successorRows,
    Object.freeze({ ...pending, rows: successorRows }),
  );
  PENDING_SERVER_OPERATION_ORIGINAL_ROWS.set(successorRows, originalRows);
  const { v, uiArtifact: _replaced, assets: _oldAssets, ...rest } = before;
  const artifact: VersionArtifact = Object.freeze({
    v,
    ...(uiArtifact === undefined ? {} : { uiArtifact }),
    ...rest,
    ...(assets === undefined ? {} : { assets }),
    serverOperations: successorRows,
  });
  const projection = SERVER_OPERATION_CONTRIBUTOR_PROJECTIONS.get(before);
  if (projection !== undefined) retainServerOperationContributorProjectionV1(artifact, projection);
  const pieces = ARTIFACT_ENCODING_PIECES.get(before);
  if (pieces !== undefined) ARTIFACT_ENCODING_PIECES.set(artifact, pieces);
  const native = SERVER_OPERATION_NATIVE_SOLID_DATA_OPERATIONS.get(before);
  if (native !== undefined) retainServerOperationNativeSolidDataOperationsV1(artifact, native);
  return artifact;
}

/** Bounded lookup of one server executable module partition. */
export function serverOperationPartitionAuthorityV1(
  owner: ServerOperationClaimOwnerV1,
  path: string,
  observe?: (operation: "read", path: string) => void,
): `b3:${string}` | undefined {
  if (!isAuthenticServerOperationClaimOwnerV1(owner)) {
    throw new TypeError("server partition lookup requires authenticated emitted output");
  }
  if (!SERVER_OPERATION_SOURCE_PATH_INDEX.get(owner)?.has(path)) return undefined;
  const files = owner.derivation.project.files;
  let low = 0;
  let high = files.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const file = files[middle]!;
    observe?.("read", file.path);
    if (canonicalBytewiseCompare(file.path, path) < 0) low = middle + 1;
    else high = middle;
  }
  return files[low]?.path === path ? (files[low]!.module.nf.id as `b3:${string}`) : undefined;
}

/** Exact admitted native input retained by this authenticated server publication. */
export function serverOperationRetainedNativeSolidDataOperationsV1(
  owner: ServerOperationClaimOwnerV1,
): AdmittedNativeSolidDataOperationsArtifact | undefined {
  if (!isAuthenticServerOperationClaimOwnerV1(owner)) {
    throw new TypeError("server native input lookup requires authenticated emitted output");
  }
  return SERVER_OPERATION_NATIVE_SOLID_DATA_OPERATIONS.get(owner.artifact);
}

/** Exact callable analysis retained by this authenticated server publication. */
export function serverOperationRetainedCallableAnalysisV1(
  owner: ServerOperationClaimOwnerV1,
): ProjectCallableAnalysis | undefined {
  if (!isAuthenticServerOperationClaimOwnerV1(owner)) {
    throw new TypeError("server callable analysis lookup requires authenticated emitted output");
  }
  const projection = SERVER_OPERATION_CONTRIBUTOR_PROJECTIONS.get(owner.artifact);
  return projection === undefined
    ? undefined
    : projectServerContributorProjectionOriginV1(projection)?.callableAnalysis;
}

/**
 * Read the owner retained on the exact emitted artifact row roster. `restore` is a restart restore
 * attempt's guard and the accepted record's server artifact id: an artifact encoding to that id
 * skips its admission under the guard.
 */
export function serverOperationClaimOwnerFromArtifactV1(
  artifact: VersionArtifact,
  restore?: Readonly<{ acceptedArtifactId: `b3:${string}`; guard: ClientRestoreGuardV1 }>,
): ServerOperationClaimOwnerV1 | undefined {
  if (artifact.serverOperations === undefined) return undefined;
  const retained = SERVER_OPERATION_CLAIM_OWNERS.get(artifact.serverOperations);
  if (retained !== undefined && retained.artifact === artifact) return retained;
  const pending = PENDING_SERVER_OPERATION_CLAIM_OWNERS.get(artifact.serverOperations);
  const originalRows = PENDING_SERVER_OPERATION_ORIGINAL_ROWS.get(artifact.serverOperations);
  if (
    pending === undefined ||
    artifact.v !== pending.artifactVersion ||
    originalRows === undefined ||
    (artifact.carrier !== undefined &&
      (artifact.carrier.path !== pending.carrierPath ||
        artifact.carrier.moduleId !== pending.carrierModuleId))
  )
    return undefined;
  const retainedProjection = SERVER_OPERATION_CONTRIBUTOR_PROJECTIONS.get(artifact);
  const projectionOrigin =
    retainedProjection === undefined
      ? undefined
      : projectServerContributorProjectionOriginV1(retainedProjection);
  const projectionRequired =
    pending.rows.length > 0 ||
    (artifact.entities?.length ?? 0) > 0 ||
    Object.keys(artifact.serverModules ?? {}).some((path) => !path.startsWith("__karst/"));
  if (
    (projectionRequired && projectionOrigin === undefined) ||
    (projectionOrigin !== undefined &&
      (projectionOrigin.derivation !== pending.derivation ||
        projectionOrigin.rows !== originalRows ||
        projectionOrigin.serverModules !== artifact.serverModules ||
        ((artifact.entities?.length ?? 0) === 0
          ? projectionOrigin.entities.length !== 0
          : projectionOrigin.entities !== artifact.entities)))
  )
    return undefined;
  // The one encoding, admission and hash of this artifact: the codec parses the
  // canonical text and admits the decoded copy, which it retains for these exact bytes.
  const encodeStarted = workStart();
  let encoded: ReturnType<typeof encodeAcceptedServerArtifactWithId>;
  try {
    encoded = encodeAcceptedServerArtifactWithId(
      artifact,
      ARTIFACT_ENCODING_PIECES.get(artifact),
      restore?.acceptedArtifactId,
    );
  } catch (error) {
    if (!(error instanceof AcceptedServerArtifactAdmissionError)) throw error;
    // The artifact's one preview admission: a failure is a publish-boundary system fault.
    const [failure] = error.failures;
    throw new PublishError(
      `server artifact failed preview admission (${failure?.code}): ${failure?.message}`,
    );
  }
  const { bytes: artifactBytes, id: artifactAuthorityId } = encoded;
  // The skip rests on the id comparison, so any failure of the attempt after it reruns cold.
  if (artifactAuthorityId === restore?.acceptedArtifactId) restore.guard.use();
  workEnd("service.server-claim-owner-encode", encodeStarted);
  workCount("service.server-claim-owner-encode.bytes", artifactBytes.length);
  workCount("service.server-claim-owner-hash");
  workCount("service.server-claim-owner-hash.bytes", artifactBytes.length);
  const owner = Object.freeze({
    ...pending,
    contributorPaths: projectionOrigin?.contributorPaths ?? Object.freeze([]),
    entityPaths: projectionOrigin?.entityPaths ?? Object.freeze([]),
    artifact,
    artifactBytes,
    artifactAuthorityId,
  });
  SERVER_OPERATION_CLAIM_OWNERS.set(artifact.serverOperations, owner);
  AUTHENTIC_SERVER_OPERATION_CLAIM_OWNERS.add(owner);
  const retainedPaths = new Set([
    ...owner.sourcePaths,
    ...owner.contributorPaths,
    ...owner.entityPaths,
    owner.carrierPath,
  ]);
  SERVER_OPERATION_SOURCE_PATH_INDEX.set(owner, retainedPaths);
  SERVER_OPERATION_RETAINED_PROJECT_FILES.set(
    owner,
    new Map(
      owner.derivation.project.files.flatMap((file) =>
        retainedPaths.has(file.path) ? [[file.path, file] as const] : [],
      ),
    ),
  );
  return owner;
}

/** Structural walk: some node in `root` has content id `id`. */
function containsNodeId(root: NormNode, id: string): boolean {
  return root.id === id || someChild(root, (child) => containsNodeId(child, id));
}

function sameOrderedRows<T>(
  left: readonly T[] | undefined,
  right: readonly T[] | undefined,
  equal: (left: T, right: T) => boolean,
): boolean {
  const previous = left ?? [];
  const next = right ?? [];
  return (
    previous.length === next.length && previous.every((row, index) => equal(row, next[index]!))
  );
}

/** Exact source, carrier, producer-roster, and activation binding to one cold fact snapshot. */
export function serverOperationClaimOwnerMatchesColdFactsV1(
  owner: ServerOperationClaimOwnerV1,
  facts: ColdFactSnapshot,
): boolean {
  if (serverOperationClaimOwnerV1(owner.rows) !== owner) return false;
  const producerModules = owner.derivation.project.files;
  const at = <T extends { readonly path: string }>(
    rows: readonly T[],
    path: string,
  ): T | undefined => {
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (canonicalBytewiseCompare(rows[middle]!.path, path) < 0) low = middle + 1;
      else high = middle;
    }
    return rows[low]?.path === path ? rows[low] : undefined;
  };
  // Operations belong to reached declarations, not their query/action use sites.
  // usedByNativeCall covers query/action targets; named direct calls use the
  // same exact root classifier as operation derivation.
  const view = nativeFactsViewV1(facts.derived);
  const roots = view.serverRoots();
  const inlineDeclarations = facts.derived.files.flatMap((file) =>
    inlineServerFunctionSitesOf(file.module.nf, file.path).map((site) => ({
      path: file.path,
      declarationId: site.declarationId,
    })),
  );
  const expectedPaths = new Set([
    ...facts.derived.files
      .filter((file) => view.serverFunctions(file.path).some((row) => row.usedByNativeCall))
      .map((file) => file.path),
    ...roots.invocation.map((row) => row.key.modulePath),
    ...roots.query.map((row) => row.key.modulePath),
    ...inlineDeclarations.map((row) => row.path),
  ]);
  const actualPaths = new Set(owner.sourcePaths);
  // A caller can switch between declarations in one unchanged server module.
  // Match the canonical declaration roster as well as its module paths, keeping
  // repeated inline declaration ids as separate occurrences.
  const namedRoots = new Map(
    [...roots.invocation, ...roots.query].map(
      (row) => [`${row.key.modulePath}\0${row.key.localName}`, row.key] as const,
    ),
  );
  const expectedDeclarations = [
    ...[...namedRoots.values()].map((key) => {
      const declaration = at(facts.derived.files, key.modulePath)?.module.serverTierFnNodes.get(
        key.localName,
      );
      return `${key.modulePath}\0${declaration?.id ?? ""}`;
    }),
    ...inlineDeclarations.map((site) => `${site.path}\0${site.declarationId}`),
  ].sort(canonicalBytewiseCompare);
  const actualDeclarations = owner.rows
    .map((row, index) => `${owner.sourcePaths[index] ?? ""}\0${row.declarationId}`)
    .sort(canonicalBytewiseCompare);
  const contributorPaths = new Set([
    ...owner.sourcePaths,
    ...owner.contributorPaths,
    ...owner.entityPaths,
    owner.carrierPath,
  ]);
  const retainedProjection = SERVER_OPERATION_CONTRIBUTOR_PROJECTIONS.get(owner.artifact);
  const projectionOrigin =
    retainedProjection === undefined
      ? undefined
      : projectServerContributorProjectionOriginV1(retainedProjection);
  return (
    owner.derivation.pins.programId === serverOperationProgramIdV1(owner.derivation.project) &&
    (projectionOrigin === undefined
      ? owner.contributorPaths.length === 0 && owner.entityPaths.length === 0
      : projectionOrigin.derivation === owner.derivation &&
        projectionOrigin.contributorPaths === owner.contributorPaths &&
        projectionOrigin.entityPaths === owner.entityPaths &&
        projectionOrigin.serverModules === owner.artifact.serverModules) &&
    [...contributorPaths].every((path) => {
      const file = at(producerModules, path);
      const cold = at(facts.derived.files, path);
      if (file === undefined) return false;
      return (
        cold !== undefined &&
        cold.module.nf.id === file.module.nf.id &&
        sameOrderedRows(
          file.imports,
          cold.imports,
          (left, right) =>
            left.local === right.local &&
            left.imported === right.imported &&
            left.specifier === right.specifier,
        )
      );
    }) &&
    at(facts.derived.files, owner.carrierPath)?.module.nf.id === owner.carrierModuleId &&
    at(owner.derivation.project.files, owner.carrierPath)?.module.nf.id === owner.carrierModuleId &&
    expectedPaths.size === actualPaths.size &&
    [...expectedPaths].every((path) => actualPaths.has(path)) &&
    sameOrderedRows(expectedDeclarations, actualDeclarations, (left, right) => left === right) &&
    owner.rows.length === owner.sourcePaths.length &&
    owner.rows.every((row, index) => {
      const sourcePath = owner.sourcePaths[index];
      const module =
        sourcePath === undefined ? undefined : at(facts.derived.files, sourcePath)?.module.nf;
      return module !== undefined && containsNodeId(module, row.declarationId);
    }) &&
    (owner.rows.length === 0 ||
      (owner.artifact.operationPins?.programId === owner.derivation.pins.programId &&
        owner.artifact.operationPins.activationId === owner.derivation.pins.activationId))
  );
}

/** Canonical bytes from the server-operation owner's transport codec. */
export function encodeServerOperationClaimOwnerV1(owner: ServerOperationClaimOwnerV1): Uint8Array {
  if (serverOperationClaimOwnerV1(owner.rows) !== owner) {
    throw new TypeError("server operation claim owner lacks artifact provenance");
  }
  const encoded = encodeTransportValue(owner.rows);
  if (!encoded.ok) throw new TypeError("server operation claim owner is not canonically encodable");
  const sourcePaths = concatBytes([
    uvarint(owner.sourcePaths.length),
    ...owner.sourcePaths.map(lengthPrefixedText),
  ]);
  return concatBytes([
    lengthPrefixedBytes(new TextEncoder().encode(encoded.encoded)),
    lengthPrefixedBytes(sourcePaths),
    lengthPrefixedText(owner.artifactAuthorityId),
    lengthPrefixedText(owner.derivation.pins.programId),
    lengthPrefixedText(owner.derivation.pins.activationId),
    lengthPrefixedText(owner.artifactVersion),
    lengthPrefixedText(owner.carrierPath),
    lengthPrefixedText(owner.carrierModuleId),
  ]);
}

function refuse(reason: string): never {
  throw new PublishError(`server operation artifact rows refused: ${reason}`);
}

function requireId(value: string, field: string, where: string): void {
  if (typeof value !== "string" || value.length === 0) {
    refuse(`${where} has an empty ${field}`);
  }
}

/**
 * Internal-consistency admission over a whole operation collection. Shared by
 * the gate and publish sides so they cannot diverge.
 */
export function admitServerOperationArtifactRows(
  rows: readonly ServerOperationArtifactRow[],
): void {
  let previousCallableId: string | undefined;

  for (const row of rows) {
    const where = `operation row ${JSON.stringify(row.callableId)}`;
    requireId(row.callableId, "callableId", "an operation row");
    requireId(row.declarationId, "declarationId", where);
    requireId(row.operationVersion, "operationVersion", where);

    // Sorted strictly ascending by the pinned key: this is both the ordering
    // invariant (Constraint 7) and the duplicate check, since equal adjacent
    // keys fail the strict comparison.
    if (previousCallableId !== undefined) {
      const order = canonicalBytewiseCompare(previousCallableId, row.callableId);
      if (order === 0) refuse(`duplicate callableId ${JSON.stringify(row.callableId)}`);
      if (order > 0) {
        refuse(
          `collection is not sorted by callableId (${JSON.stringify(previousCallableId)} ` +
            `precedes ${JSON.stringify(row.callableId)})`,
        );
      }
    }
    previousCallableId = row.callableId;

    if (
      row.projection.kind !== "server-function-ref" ||
      row.projection.callableId !== row.callableId
    ) {
      refuse(`${where} carries a projection descriptor for another callable`);
    }
    if (
      row.contract.callableId !== row.callableId ||
      row.contract.version !== row.operationVersion
    ) {
      refuse(`${where} disagrees with its own contract identity`);
    }
  }
}

/**
 * The artifact-level pin field for a derived row roster: its derivation's pins, present exactly
 * when the roster has rows. Rows carry no pins of their own.
 */
export function serverOperationArtifactPinsFieldV1(rows: readonly ServerOperationArtifactRow[]): {
  readonly operationPins?: NonNullable<VersionArtifact["operationPins"]>;
} {
  if (rows.length === 0) return {};
  const pins = serverOperationDerivationOriginV1(rows)?.pins;
  if (pins === undefined) refuse("operation rows carry no derivation pins");
  // Key-sorted, as every identity-bearing serialization of the artifact sees it.
  return {
    operationPins: Object.freeze({ activationId: pins.activationId, programId: pins.programId }),
  };
}

/**
 * Admit the derived rows for one carrier and retain their claim owner. The rows
 * ride unchanged, as the same objects, so an unchanged row keeps its encoding;
 * the roster is a fresh array so each artifact owns its claim owner exclusively.
 */
export function projectServerOperationArtifactRows(
  rows: readonly ServerOperationArtifactRow[],
  carrier: {
    readonly version: string;
    readonly path: string;
    readonly module: { readonly nf: NormNode };
    readonly project: ServerOperationDerivationOriginV1["project"];
  },
): readonly ServerOperationArtifactRow[] {
  const carrierVersion = carrier.version;
  requireId(carrierVersion, "carrier version", "the version artifact");
  requireId(carrier.path, "carrier path", "the version artifact");
  admitServerOperationArtifactRows(rows);
  const sourcePaths = rows.map(serverOperationSourcePathV1);
  const derivation = serverOperationDerivationOriginV1(rows);
  const admitted = Object.freeze([...rows]);
  if (
    isAuthenticServerOperationDerivationRosterV1(rows) &&
    derivation !== undefined &&
    derivation.project.id === carrier.project.id &&
    derivation.project.files.length === carrier.project.files.length &&
    (() => {
      const carrierIds = new Map(
        carrier.project.files.map((file) => [file.path, file.module.nf.id] as const),
      );
      return derivation.project.files.every(
        (file) => carrierIds.get(file.path) === file.module.nf.id,
      );
    })() &&
    carrier.project.files.some(
      (file) => file.path === carrier.path && file.module === carrier.module,
    ) &&
    derivation.project.files.some(
      (file) => file.path === carrier.path && file.module.nf.id === carrier.module.nf.id,
    ) &&
    sourcePaths.every((path): path is string => path !== undefined)
  ) {
    const owner = Object.freeze({
      rows: admitted,
      sourcePaths: Object.freeze(sourcePaths),
      artifactVersion: carrierVersion,
      carrierPath: carrier.path,
      carrierModuleId: carrier.module.nf.id,
      derivation,
    });
    PENDING_SERVER_OPERATION_CLAIM_OWNERS.set(admitted, owner);
    PENDING_SERVER_OPERATION_ORIGINAL_ROWS.set(admitted, rows);
  }
  return admitted;
}
