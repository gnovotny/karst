/**
 * Values shared by every successor preparation lane.
 *
 * This module contains only pure domain values and validation. It does not
 * prepare a project, observe a workspace, assess admission, or write history.
 */

import { hashCanonicalId, uvarint } from "@karst/crypto";
import { isPortableLogicalPath } from "@karst/nf-transform/style-dependency";
import { sourceContentHash } from "@karst/nf-transform/project-correspondence";
import { ACCEPTED_PROJECT_SOURCE_LIMITS_V1, projectSourceContentId } from "@karst/atlas";
import { STYLE_GRAPH_LIMITS } from "@karst/style-engine/identity";
import {
  isProjectAssetMimeV2,
  PROJECT_ASSET_LIMITS_V2,
  projectAssetMimeForPathV2,
  projectAssetMimeForSuffixV2,
  projectAssetMimeOfV2,
  type ProjectAssetMimeV2,
} from "@karst/nf-transform/project-asset-roster";
import type ts from "@typescript/typescript6";

import {
  CanonicalReader,
  compareText,
  concatBytes,
  denseArray,
  exactByteRecord,
  exactRecord,
  immutableByteRecord,
  immutableByteRecordHolds,
  immutableByteRecordSharing,
  lengthPrefixedBytes,
  lengthPrefixedText,
  observeByteCopies,
  readImmutableByteRecord,
  ownedBytes,
  requireCanonicalId,
  requireSafeInteger,
  requireText,
  sameBytes,
} from "./project-preparation-codec-internal.js";

import {
  contentBytesReader,
  updateContentIndex,
  type ContentIndex,
  type ContentIndexOperation,
} from "./project-content-index.js";

export type { ProjectAssetMimeV2 };
export type ProjectAssetContentIdV1 = `pa1_b3:${string}`;

export interface CompleteCanonicalProjectAssetsV1 {
  readonly revision: 1;
  readonly assets: readonly {
    readonly path: string;
    readonly bytes: Uint8Array;
  }[];
}

export interface SavedProjectAssetV1 {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly contentId: ProjectAssetContentIdV1;
  readonly byteLength: number;
  readonly mimeType: ProjectAssetMimeV2;
}

export interface SavedProjectSourceV2 {
  readonly canonicalPath: string;
  readonly contentHash: `b3:${string}`;
  readonly bytes: Uint8Array;
  readonly scriptSnapshot: ts.IScriptSnapshot;
}

export interface WatchCursorV2 {
  readonly adapter: string;
  readonly cursor: string;
}

export interface WorkspaceRevisionRefV2 {
  readonly attachmentId: string;
  readonly bindingIncarnation: number;
  readonly generation: number;
  readonly contentId: `b3:${string}`;
}

export interface SavedWorkspaceRevisionV2 {
  readonly revision: 2;
  readonly ref: WorkspaceRevisionRefV2;
  readonly watchCursors: readonly WatchCursorV2[];
  readonly sources: readonly SavedProjectSourceV2[];
  readonly assets: readonly SavedProjectAssetV1[];
}

const SAVED_WORKSPACE_CONTENT_INDEXES = new WeakMap<
  SavedWorkspaceRevisionV2,
  Readonly<{ source: ContentIndex; assets: ContentIndex }>
>();

/** Only canonical capture can attach this evidence; caller-supplied maps are never trusted. */
export function retainedSavedWorkspaceContentIndexesV2(revision: SavedWorkspaceRevisionV2) {
  return SAVED_WORKSPACE_CONTENT_INDEXES.get(revision);
}

export type SavedWorkspaceRevisionOperationV2 =
  | { readonly kind: "capture-index-operation"; readonly operation: ContentIndexOperation }
  | { readonly kind: "capture-source-enumerated" }
  | { readonly kind: "capture-asset-enumerated" }
  | { readonly kind: "capture-source-copied" }
  | { readonly kind: "capture-asset-copied" }
  | { readonly kind: "capture-source-canonicalized" }
  | { readonly kind: "capture-asset-canonicalized" }
  | { readonly kind: "capture-source-hashed" }
  | { readonly kind: "capture-asset-hashed" }
  | { readonly kind: "capture-source-sort-compared" }
  | { readonly kind: "capture-asset-sort-compared" }
  | { readonly kind: "capture-root-source-read" }
  | { readonly kind: "capture-root-asset-read" }
  | { readonly kind: "capture-root-hashed" }
  | { readonly kind: "capture-root-authority-transition-read" };

export type CaptureTransientFailureV2 =
  | "enumeration-timeout"
  | "file-io"
  | "watcher-disconnected"
  | "unstable-snapshot";

export type ObservationGapReasonV2 = "recrawl" | "fresh-instance" | "cursor-lost";

export type SavedWorkspaceCaptureV2 =
  | { readonly kind: "captured"; readonly revision: SavedWorkspaceRevisionV2 }
  | { readonly kind: "cancelled" }
  | { readonly kind: "transient-failure"; readonly reason: CaptureTransientFailureV2 }
  | {
      readonly kind: "observation-gap";
      readonly reason: ObservationGapReasonV2;
      readonly current: SavedWorkspaceRevisionV2;
    };

export interface SavedWorkspaceTrackerV2 {
  captureSavedRevision(signal: AbortSignal): Promise<SavedWorkspaceCaptureV2>;
  close(): Promise<void>;
}

export interface FinalProjectHeadRefV2 {
  readonly sessionId: string;
  readonly walEpoch: string;
  readonly seq: number;
  readonly projectId: `npr2_b3:${string}`;
}

export interface AcknowledgedProjectSourceRefV2 {
  readonly canonicalPath: string;
  readonly contentHash: `b3:${string}`;
  readonly blobRef: string;
  readonly origin?: "session" | "end-user";
  readonly generationTier?: "workspace-author" | "end-user";
}

export interface AcknowledgedProjectAssetRefV1 {
  readonly path: string;
  readonly contentId: ProjectAssetContentIdV1;
  readonly byteLength: number;
  readonly mimeType: ProjectAssetMimeV2;
  readonly blobRef: string;
}

export interface ProjectContentAcknowledgementV2 {
  readonly revision: 2;
  readonly attachmentId: string;
  readonly workspace: WorkspaceRevisionRefV2;
  readonly head: FinalProjectHeadRefV2;
  readonly sources: readonly AcknowledgedProjectSourceRefV2[];
  readonly assets: readonly AcknowledgedProjectAssetRefV1[];
  readonly observationProof: {
    readonly adapter: string;
    readonly cursor: string;
  };
}

export type ProjectContentAcknowledgementAdvanceResultV2 =
  | { readonly kind: "advanced" }
  | { readonly kind: "stale-expected" }
  | {
      readonly kind: "unreadable-content";
      readonly population: "source" | "asset";
      readonly path: string;
      readonly blobRef: string;
    }
  | { readonly kind: "non-monotonic" };

export interface ProjectContentAcknowledgementStore {
  load(attachmentId: string): Promise<ProjectContentAcknowledgementV2 | null>;
  advance(
    expected: ProjectContentAcknowledgementV2 | null,
    next: ProjectContentAcknowledgementV2,
  ): Promise<ProjectContentAcknowledgementAdvanceResultV2>;
}

export type ProjectAssetMime = ProjectAssetMimeV2;
export type SavedProjectAsset = SavedProjectAssetV1;
export type SavedWorkspaceTracker = SavedWorkspaceTrackerV2;
export type AcknowledgedProjectAssetRef = AcknowledgedProjectAssetRefV1;
export type ProjectContentAcknowledgement = ProjectContentAcknowledgementV2;
export type ProjectContentAcknowledgementAdvanceResult =
  ProjectContentAcknowledgementAdvanceResultV2;

const PROJECT_ASSET_DOMAIN_V1 = "project-asset-v1";
const COMPLETE_PROJECT_ASSETS_DOMAIN_V1 = "complete-canonical-project-assets-v1";
const SAVED_PROJECT_CONTENT_DOMAIN_V2 = "saved-project-content-v2";
const PROJECT_CONTENT_ACKNOWLEDGEMENT_DOMAIN_V2 = "project-content-acknowledgement-v2";
const UTF8 = new TextEncoder();
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function canonicalProjectPath(value: unknown, label: string): string {
  const path = requireText(value, label, { nonempty: true });
  if (
    !isPortableLogicalPath(path) ||
    UTF8.encode(path).byteLength > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxPathUtf8Bytes ||
    path.split("/").length > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxPathSegments
  ) {
    throw new TypeError(`${label} must be a bounded canonical project-relative path`);
  }
  return path;
}

function selectedAssetPath(value: unknown, label: string): string {
  const path = canonicalProjectPath(value, label);
  if (projectAssetMimeForPathV2(path) === undefined) {
    const mime = projectAssetMimeForSuffixV2(path);
    throw new TypeError(
      mime === undefined
        ? `${label}: unsupported project asset path`
        : `${label}: ${path} holds ${mime}, which only public/ admits`,
    );
  }
  return path;
}

function selectedSourceKind(path: string): "module" | "stylesheet" {
  if (path.endsWith(".d.ts") || path.endsWith(".module.css")) {
    throw new TypeError(`unsupported saved source path ${JSON.stringify(path)}`);
  }
  if (path.endsWith(".ts") || path.endsWith(".tsx")) return "module";
  if (path.endsWith(".css")) return "stylesheet";
  throw new TypeError(`unsupported saved source path ${JSON.stringify(path)}`);
}

function selectedSourcePath(value: unknown, label: string): string {
  const path = canonicalProjectPath(value, label);
  selectedSourceKind(path);
  return path;
}

/** @internal Closed saved-workspace source roster used by capture and monitoring adapters. */
export function isSelectedSavedProjectSourcePathV2(path: string): boolean {
  return (
    (path.endsWith(".ts") || path.endsWith(".tsx") || path.endsWith(".css")) &&
    !path.endsWith(".d.ts") &&
    !path.endsWith(".module.css")
  );
}

/** @internal Closed saved-workspace asset roster used by capture and monitoring adapters. */
export function isSelectedSavedProjectAssetPathV2(path: string): boolean {
  return projectAssetMimeForPathV2(path) !== undefined;
}

/** One asset is at most `PROJECT_ASSET_LIMITS_V2.fileBytes`: the payload one history object holds. */
function assetFileBytes(path: string, byteLength: number): number {
  if (byteLength > PROJECT_ASSET_LIMITS_V2.fileBytes) {
    throw new RangeError(
      `${path}: ${byteLength} bytes exceed the ${PROJECT_ASSET_LIMITS_V2.fileBytes}-byte limit for one asset`,
    );
  }
  return byteLength;
}

/** The asset's media type: its bytes must hold the type its (selected) suffix names. */
function projectAssetMime(path: string, bytes: Uint8Array): ProjectAssetMimeV2 {
  assetFileBytes(path, bytes.byteLength);
  const mime = projectAssetMimeOfV2(path, bytes);
  if (mime === undefined)
    throw new TypeError(`${path}: bytes do not hold ${projectAssetMimeForPathV2(path)}`);
  return mime;
}

function frozenAsset(path: string, bytesValue: Uint8Array): SavedProjectAssetV1 {
  const bytes = ownedBytes(bytesValue, "saved project asset bytes");
  const mimeType = projectAssetMime(path, bytes);
  return immutableByteRecord(
    {
      path,
      contentId: projectAssetContentIdV1(bytes),
      byteLength: bytes.byteLength,
      mimeType,
    },
    bytes,
  );
}

/** A frozen text snapshot equivalent to `ts.ScriptSnapshot.fromString`, without loading TypeScript. */
export function immutableScriptSnapshot(text: string): ts.IScriptSnapshot {
  return Object.freeze({
    getText: (start: number, end: number) => text.slice(start, end),
    getLength: () => text.length,
    getChangeRange: (_oldSnapshot: ts.IScriptSnapshot) => undefined,
  });
}

function assertUniquePaths(rows: readonly { readonly path: string }[], label: string): void {
  for (let index = 1; index < rows.length; index += 1) {
    if (rows[index - 1]!.path === rows[index]!.path) {
      throw new TypeError(`duplicate ${label} path ${JSON.stringify(rows[index]!.path)}`);
    }
  }
}

function assertDisjointPaths(
  sources: readonly { readonly canonicalPath: string }[],
  assets: readonly { readonly path: string }[],
): void {
  const sourcePaths = new Set(sources.map((source) => source.canonicalPath));
  const overlap = assets.find((asset) => sourcePaths.has(asset.path));
  if (overlap !== undefined) {
    throw new TypeError(`source and asset paths overlap at ${JSON.stringify(overlap.path)}`);
  }
}

/** @internal Synchronous codec work scope; restored before another async operation can run. */
let assetHashObserver: (() => void) | undefined;
export function observeProjectAssetHashing<Result>(
  observer: () => void,
  operation: () => Result,
): Result {
  const previous = assetHashObserver;
  assetHashObserver = observer;
  try {
    return operation();
  } finally {
    assetHashObserver = previous;
  }
}

export function projectAssetContentIdV1(bytesValue: Uint8Array): ProjectAssetContentIdV1 {
  const bytes = ownedBytes(bytesValue, "project asset bytes");
  assetHashObserver?.();
  return hashCanonicalId(
    "pa1_b3:",
    concatBytes([
      lengthPrefixedText(PROJECT_ASSET_DOMAIN_V1),
      uvarint(1),
      lengthPrefixedBytes(bytes),
    ]),
  ) as ProjectAssetContentIdV1;
}

export function savedProjectAssetV1(
  pathValue: string,
  bytesValue: Uint8Array,
): SavedProjectAssetV1 {
  const path = selectedAssetPath(pathValue, "project asset path");
  const bytes = ownedBytes(bytesValue, "project asset bytes");
  return frozenAsset(path, bytes);
}

/**
 * A saved asset over the bytes of `record`: an immutable byte record's are hashed and shared,
 * never copied; another record's are copied as `savedProjectAssetV1` does.
 */
export function sharedSavedProjectAssetV1(
  pathValue: string,
  record: { readonly bytes: Uint8Array },
): SavedProjectAssetV1 {
  const path = selectedAssetPath(pathValue, "project asset path");
  const members = readImmutableByteRecord(record, (bytes) => ({
    path,
    contentId: projectAssetContentIdV1(bytes),
    byteLength: bytes.byteLength,
    mimeType: projectAssetMime(path, bytes),
  }));
  return members === undefined
    ? savedProjectAssetV1(path, record.bytes)
    : immutableByteRecordSharing(members, record);
}

export function canonicalCompleteProjectAssetsV1(
  value: unknown,
  sourcePathsValue: readonly string[] = [],
  observe?: (kind: "assetUnitsEnumerated" | "assetUnitsCanonicalized") => void,
): CompleteCanonicalProjectAssetsV1 {
  const record = exactRecord(value, "complete project assets", ["revision", "assets"]);
  if (record.revision !== 1) throw new TypeError("complete project assets revision must be 1");
  const sourcePaths = new Set(
    denseArray(sourcePathsValue, "source paths").map((sourcePath, index) =>
      canonicalProjectPath(sourcePath, `source paths[${index}]`),
    ),
  );
  const inputs = denseArray(record.assets, "complete project assets.assets");
  if (inputs.length > STYLE_GRAPH_LIMITS.assetCount) {
    throw new RangeError("project asset count exceeds the selected limit");
  }
  const paths = new Set<string>();
  let totalBytes = 0;
  const assets = inputs
    .map((entry, index) => {
      observe?.("assetUnitsEnumerated");
      const asset = exactByteRecord(entry, `complete project assets.assets[${index}]`, [
        "path",
        "bytes",
      ]);
      const path = selectedAssetPath(asset.path, `complete project assets.assets[${index}].path`);
      const bytes = ownedBytes(asset.bytes, `complete project assets.assets[${index}].bytes`);
      projectAssetMime(path, bytes);
      if (paths.has(path))
        throw new TypeError(`duplicate project asset path ${JSON.stringify(path)}`);
      if (sourcePaths.has(path))
        throw new TypeError(`source and asset paths overlap at ${JSON.stringify(path)}`);
      paths.add(path);
      totalBytes += bytes.byteLength;
      if (!Number.isSafeInteger(totalBytes) || totalBytes > STYLE_GRAPH_LIMITS.assetBytes) {
        throw new RangeError("project asset bytes exceed the selected limit");
      }
      // This source carrier has no content ID. Hash only when constructing a saved asset.
      const canonical = immutableByteRecord({ path }, bytes);
      observe?.("assetUnitsCanonicalized");
      return canonical;
    })
    .sort((left, right) => compareText(left.path, right.path));
  return Object.freeze({
    revision: 1 as const,
    assets: Object.freeze(assets),
  });
}

export function encodeCompleteCanonicalProjectAssetsV1(value: unknown): Uint8Array {
  const canonical = canonicalCompleteProjectAssetsV1(value);
  return concatBytes([
    lengthPrefixedText(COMPLETE_PROJECT_ASSETS_DOMAIN_V1),
    uvarint(1),
    uvarint(canonical.assets.length),
    ...canonical.assets.map((asset) =>
      lengthPrefixedBytes(
        concatBytes([lengthPrefixedText(asset.path), lengthPrefixedBytes(asset.bytes)]),
      ),
    ),
  ]);
}

export function decodeCompleteCanonicalProjectAssetsV1(
  bytesValue: Uint8Array,
): CompleteCanonicalProjectAssetsV1 {
  const reader = new CanonicalReader(bytesValue, "complete project assets");
  if (reader.readText("domain") !== COMPLETE_PROJECT_ASSETS_DOMAIN_V1) {
    throw new TypeError("complete project assets domain is invalid");
  }
  if (reader.readUvarint("revision", 1) !== 1) {
    throw new TypeError("complete project assets revision must be 1");
  }
  const count = reader.readUvarint("asset count", STYLE_GRAPH_LIMITS.assetCount);
  const assets: { path: string; bytes: Uint8Array }[] = [];
  for (let index = 0; index < count; index += 1) {
    // The row includes metadata; the payload limit applies to its inner bytes.
    const row = new CanonicalReader(
      reader.readBytes(`assets[${index}]`),
      `complete project assets.assets[${index}]`,
    );
    const path = row.readText("path");
    const bytes = row.readBytes("bytes", PROJECT_ASSET_LIMITS_V2.fileBytes);
    row.finish();
    assets.push({ path, bytes });
  }
  reader.finish();
  const canonical = canonicalCompleteProjectAssetsV1({ revision: 1, assets });
  if (!sameBytes(encodeCompleteCanonicalProjectAssetsV1(canonical), bytesValue)) {
    throw new TypeError("complete project assets are noncanonical");
  }
  return canonical;
}

interface CanonicalSavedSourceIdentityV2 {
  readonly canonicalPath: string;
  readonly sourceKind: "module" | "stylesheet";
  readonly contentHash: `b3:${string}`;
}

interface CanonicalSavedAssetIdentityV2 {
  readonly path: string;
  readonly contentId: ProjectAssetContentIdV1;
  readonly byteLength: number;
  readonly mimeType: ProjectAssetMimeV2;
}

function canonicalSavedSourceIdentities(
  sourcesValue: readonly Pick<SavedProjectSourceV2, "canonicalPath" | "contentHash">[],
): readonly CanonicalSavedSourceIdentityV2[] {
  const sources = denseArray(sourcesValue, "saved sources")
    .map((entry, index) => {
      const source = exactRecord(entry, `saved sources[${index}]`, [
        "canonicalPath",
        "contentHash",
      ]);
      const canonicalPath = selectedSourcePath(
        source.canonicalPath,
        `saved sources[${index}].canonicalPath`,
      );
      return Object.freeze({
        canonicalPath,
        sourceKind: selectedSourceKind(canonicalPath),
        contentHash: requireCanonicalId(
          "b3:",
          source.contentHash,
          `saved sources[${index}].contentHash`,
        ),
      });
    })
    .sort((left, right) => compareText(left.canonicalPath, right.canonicalPath));
  if (sources.length > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxFiles) {
    throw new RangeError("saved source count exceeds the selected limit");
  }
  for (let index = 1; index < sources.length; index += 1) {
    if (sources[index - 1]!.canonicalPath === sources[index]!.canonicalPath) {
      throw new TypeError(
        `duplicate saved source path ${JSON.stringify(sources[index]!.canonicalPath)}`,
      );
    }
  }
  return Object.freeze(sources);
}

function canonicalSavedAssetIdentities(
  assetsValue: readonly Pick<
    SavedProjectAssetV1,
    "path" | "contentId" | "byteLength" | "mimeType"
  >[],
): readonly CanonicalSavedAssetIdentityV2[] {
  const assets = denseArray(assetsValue, "saved assets")
    .map((entry, index) => {
      const asset = exactRecord(entry, `saved assets[${index}]`, [
        "path",
        "contentId",
        "byteLength",
        "mimeType",
      ]);
      const mimeType = requireText(asset.mimeType, `saved assets[${index}].mimeType`, {
        nonempty: true,
      });
      if (!isProjectAssetMimeV2(mimeType)) {
        throw new TypeError(`saved assets[${index}].mimeType is unsupported`);
      }
      const path = selectedAssetPath(asset.path, `saved assets[${index}].path`);
      return Object.freeze({
        path,
        contentId: requireCanonicalId(
          "pa1_b3:",
          asset.contentId,
          `saved assets[${index}].contentId`,
        ),
        byteLength: assetFileBytes(
          path,
          requireSafeInteger(asset.byteLength, `saved assets[${index}].byteLength`, {
            positive: true,
          }),
        ),
        mimeType,
      });
    })
    .sort((left, right) => compareText(left.path, right.path));
  if (assets.length > STYLE_GRAPH_LIMITS.assetCount) {
    throw new RangeError("saved asset count exceeds the selected limit");
  }
  const totalByteLength = assets.reduce((sum, asset) => sum + asset.byteLength, 0);
  if (!Number.isSafeInteger(totalByteLength) || totalByteLength > STYLE_GRAPH_LIMITS.assetBytes) {
    throw new RangeError("saved asset bytes exceed the selected limit");
  }
  assertUniquePaths(assets, "saved asset");
  return Object.freeze(assets);
}

function encodeSavedWorkspaceContentV2(
  sources: readonly Pick<SavedProjectSourceV2, "canonicalPath" | "contentHash">[],
  assets: readonly CanonicalSavedAssetIdentityV2[],
  observe: (operation: SavedWorkspaceRevisionOperationV2) => void = () => {},
): Uint8Array {
  return concatBytes([
    lengthPrefixedText(SAVED_PROJECT_CONTENT_DOMAIN_V2),
    uvarint(2),
    uvarint(0),
    uvarint(sources.length),
    ...sources.map((source) => {
      observe({ kind: "capture-root-source-read" });
      return lengthPrefixedBytes(
        concatBytes([
          lengthPrefixedText(source.canonicalPath),
          lengthPrefixedText(selectedSourceKind(source.canonicalPath)),
          lengthPrefixedText(source.contentHash),
        ]),
      );
    }),
    uvarint(1),
    uvarint(assets.length),
    ...assets.map((asset) => {
      observe({ kind: "capture-root-asset-read" });
      return lengthPrefixedBytes(
        concatBytes([
          lengthPrefixedText(asset.path),
          lengthPrefixedText(asset.contentId),
          uvarint(asset.byteLength),
          lengthPrefixedText(asset.mimeType),
        ]),
      );
    }),
  ]);
}

export function savedWorkspaceContentIdV2(
  sourcesValue: readonly Pick<SavedProjectSourceV2, "canonicalPath" | "contentHash">[],
  assetsValue: readonly Pick<
    SavedProjectAssetV1,
    "path" | "contentId" | "byteLength" | "mimeType"
  >[],
  observe: (operation: SavedWorkspaceRevisionOperationV2) => void = () => {},
): `b3:${string}` {
  const sources = canonicalSavedSourceIdentities(sourcesValue);
  const assets = canonicalSavedAssetIdentities(assetsValue);
  assertDisjointPaths(sources, assets);
  const contentId = hashCanonicalId(
    "b3:",
    encodeSavedWorkspaceContentV2(sources, assets, observe),
  ) as `b3:${string}`;
  observe({ kind: "capture-root-hashed" });
  return contentId;
}

function savedWorkspaceContentIdFromCanonicalV2(
  sources: readonly Pick<SavedProjectSourceV2, "canonicalPath" | "contentHash">[],
  assets: readonly CanonicalSavedAssetIdentityV2[],
  observe: (operation: SavedWorkspaceRevisionOperationV2) => void,
): `b3:${string}` {
  const contentId = hashCanonicalId(
    "b3:",
    encodeSavedWorkspaceContentV2(sources, assets, observe),
  ) as `b3:${string}`;
  observe({ kind: "capture-root-hashed" });
  return contentId;
}

function canonicalWorkspaceRef(value: unknown, label: string): WorkspaceRevisionRefV2 {
  const ref = exactRecord(value, label, [
    "attachmentId",
    "bindingIncarnation",
    "generation",
    "contentId",
  ]);
  return Object.freeze({
    attachmentId: requireText(ref.attachmentId, `${label}.attachmentId`, { nonempty: true }),
    bindingIncarnation: requireSafeInteger(ref.bindingIncarnation, `${label}.bindingIncarnation`),
    generation: requireSafeInteger(ref.generation, `${label}.generation`),
    contentId: requireCanonicalId("b3:", ref.contentId, `${label}.contentId`),
  });
}

function canonicalWatchCursors(value: unknown, label: string): readonly WatchCursorV2[] {
  const cursors = denseArray(value, label)
    .map((entry, index) => {
      const cursor = exactRecord(entry, `${label}[${index}]`, ["adapter", "cursor"]);
      return Object.freeze({
        adapter: requireText(cursor.adapter, `${label}[${index}].adapter`, { nonempty: true }),
        cursor: requireText(cursor.cursor, `${label}[${index}].cursor`, { nonempty: true }),
      });
    })
    .sort(
      (left, right) =>
        compareText(left.adapter, right.adapter) || compareText(left.cursor, right.cursor),
    );
  for (let index = 1; index < cursors.length; index += 1) {
    if (cursors[index - 1]!.adapter === cursors[index]!.adapter) {
      throw new TypeError(
        `${label} has duplicate adapter ${JSON.stringify(cursors[index]!.adapter)}`,
      );
    }
  }
  return Object.freeze(cursors);
}

/**
 * The canonical record of each saved source path, with its text, byte length and source content
 * id. A capture lists every file, and most keep their bytes between edits; equal bytes, or the
 * record itself passed back, reuse it instead of decoding, hashing and copying them again. Least
 * recently used path first out.
 */
type KnownSavedSource = Readonly<{
  canonical: SavedProjectSourceV2;
  text: string;
  byteLength: number;
  canonicalContentId: Awaited<ReturnType<typeof projectSourceContentId>>;
}>;
const SAVED_SOURCES_BY_PATH = new Map<string, KnownSavedSource>();
// A few captures' worth: paths of deleted or renamed files leave soon.
const SAVED_SOURCES_BY_PATH_LIMIT = 4 * ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxFiles;

/** Canonical saved-source records whose `contentHash` was checked against their immutable bytes. */
const VERIFIED_SAVED_SOURCES = new WeakSet<object>();

/**
 * Whether `value` is a canonical saved-source record from `canonicalSavedWorkspaceRevisionV2`: its
 * immutable bytes hash to its `contentHash`, so a reader that holds equal bytes needs no hash.
 */
export function isVerifiedSavedSourceV2(value: object): boolean {
  return VERIFIED_SAVED_SOURCES.has(value);
}

/**
 * The last saved-source content index and the record each of its paths held. Captures of one
 * workspace list nearly the same sources, so the next index starts from it and updates only the
 * paths whose record changed. The index is a canonical radix trie: equal contents give equal
 * nodes however it was built.
 */
let LAST_SAVED_SOURCE_INDEX:
  | Readonly<{
      index: ContentIndex;
      records: ReadonlyMap<string, SavedProjectSourceV2>;
    }>
  | undefined;

/** Forget every known saved source and the last index, so a test observes a cold capture. */
export function resetSavedSourceCacheForTests(): void {
  SAVED_SOURCES_BY_PATH.clear();
  LAST_SAVED_SOURCE_INDEX = undefined;
}

/** One saved-source input checked and made canonical, or the known record of equal bytes. */
async function canonicalSavedSource(
  input: unknown,
  label: string,
  admitBytes: (byteLength: number) => void,
  observe: (operation: SavedWorkspaceRevisionOperationV2) => void,
): Promise<KnownSavedSource> {
  const source = observeByteCopies(
    () => observe({ kind: "capture-source-copied" }),
    () =>
      exactByteRecord(input, label, ["canonicalPath", "contentHash", "bytes", "scriptSnapshot"]),
  );
  const canonicalPath = selectedSourcePath(source.canonicalPath, `${label}.canonicalPath`);
  const bytes = ownedBytes(source.bytes, `${label}.bytes`);
  observe({ kind: "capture-source-copied" });
  admitBytes(bytes.byteLength);
  // A known record names a canonical hash, so equal text proves this one canonical too.
  const known = SAVED_SOURCES_BY_PATH.get(canonicalPath);
  const reused =
    known !== undefined &&
    known.canonical.contentHash === source.contentHash &&
    immutableByteRecordHolds(known.canonical, bytes)
      ? known
      : undefined;
  let text: string;
  if (reused !== undefined) text = reused.text;
  else {
    try {
      text = UTF8_FATAL.decode(bytes);
    } catch {
      throw new TypeError(`${label}.bytes must be UTF-8`);
    }
  }
  const snapshot = source.scriptSnapshot as Partial<ts.IScriptSnapshot> | undefined;
  if (
    snapshot === undefined ||
    typeof snapshot.getLength !== "function" ||
    typeof snapshot.getText !== "function" ||
    snapshot.getLength() !== text.length ||
    snapshot.getText(0, text.length) !== text
  ) {
    throw new TypeError(`${label}.scriptSnapshot must match bytes`);
  }
  const contentHash = requireCanonicalId("b3:", source.contentHash, `${label}.contentHash`);
  if (reused !== undefined) return reused;
  observe({ kind: "capture-source-hashed" });
  if ((await sourceContentHash(bytes)) !== contentHash) {
    throw new TypeError(`${label}.contentHash does not match bytes`);
  }
  const canonical = observeByteCopies(
    () => observe({ kind: "capture-source-copied" }),
    () =>
      immutableByteRecord(
        { canonicalPath, contentHash, scriptSnapshot: immutableScriptSnapshot(text) },
        bytes,
      ),
  );
  VERIFIED_SAVED_SOURCES.add(canonical);
  // The saved observation hash and canonical source blob identity have different domains.
  observe({ kind: "capture-source-hashed" });
  observe({ kind: "capture-source-copied" });
  const canonicalContentId = await projectSourceContentId(bytes);
  return Object.freeze({ canonical, text, byteLength: bytes.byteLength, canonicalContentId });
}

async function canonicalSavedSources(
  value: unknown,
  label: string,
  observe: (operation: SavedWorkspaceRevisionOperationV2) => void,
): Promise<
  Readonly<{
    sources: readonly SavedProjectSourceV2[];
    sourceIndex: ReadonlyMap<string, SavedProjectSourceV2>;
    contentIndex: ContentIndex;
  }>
> {
  const inputs = denseArray(value, label);
  if (inputs.length > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxFiles) {
    throw new RangeError("saved source count exceeds the selected limit");
  }
  const sources: SavedProjectSourceV2[] = [];
  const sourceIndex = new Map<string, SavedProjectSourceV2>();
  const last = LAST_SAVED_SOURCE_INDEX;
  let contentIndex: ContentIndex = last?.index;
  const observeIndex = (operation: ContentIndexOperation) =>
    observe({ kind: "capture-index-operation", operation });
  let totalBytes = 0;
  const admitBytes = (byteLength: number): void => {
    totalBytes += byteLength;
    if (
      byteLength > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxSourceBlobBytes ||
      !Number.isSafeInteger(totalBytes) ||
      totalBytes > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxAggregateSourceBytes
    ) {
      throw new RangeError("saved source bytes exceed the selected limit");
    }
  };
  for (let index = 0; index < inputs.length; index += 1) {
    observe({ kind: "capture-source-enumerated" });
    const input = inputs[index];
    // A record issued here and still known for its path was checked when it was issued: its
    // bytes are immutable and its text and content ids are known. It is taken as it is.
    const issued =
      typeof input === "object" && input !== null && VERIFIED_SAVED_SOURCES.has(input)
        ? SAVED_SOURCES_BY_PATH.get((input as SavedProjectSourceV2).canonicalPath)
        : undefined;
    // `canonicalSavedSource` admits the bytes it checks, so only a record taken as it is counts here.
    const taken = issued !== undefined && issued.canonical === input;
    const known = taken
      ? issued
      : await canonicalSavedSource(input, `${label}[${index}]`, admitBytes, observe);
    if (taken) admitBytes(known.byteLength);
    const canonical = known.canonical;
    const canonicalPath = canonical.canonicalPath;
    observe({ kind: "capture-source-canonicalized" });
    if (sourceIndex.has(canonicalPath)) {
      throw new TypeError(`duplicate saved source path ${JSON.stringify(canonicalPath)}`);
    }
    sources.push(canonical);
    sourceIndex.set(canonicalPath, canonical);
    SAVED_SOURCES_BY_PATH.delete(canonicalPath);
    SAVED_SOURCES_BY_PATH.set(canonicalPath, known);
    if (SAVED_SOURCES_BY_PATH.size > SAVED_SOURCES_BY_PATH_LIMIT) {
      SAVED_SOURCES_BY_PATH.delete(SAVED_SOURCES_BY_PATH.keys().next().value!);
    }
    // The same record holds the same path, kind, bytes and content id: its leaf is already there.
    if (last?.records.get(canonicalPath) === canonical) continue;
    observeIndex("contentIndexUnitsRead");
    contentIndex = updateContentIndex(
      contentIndex,
      canonicalPath,
      {
        path: canonicalPath,
        kind: canonicalPath.endsWith(".css") ? "stylesheet" : "module",
        contentId: known.canonicalContentId,
        byteLength: known.byteLength,
        readBytes: contentBytesReader(canonical),
      },
      observeIndex,
    );
  }
  if (last !== undefined) {
    for (const path of last.records.keys()) {
      if (!sourceIndex.has(path))
        contentIndex = updateContentIndex(contentIndex, path, undefined, observeIndex);
    }
  }
  // A private copy: callers receive `sourceIndex` itself.
  LAST_SAVED_SOURCE_INDEX = Object.freeze({ index: contentIndex, records: new Map(sourceIndex) });
  sources.sort((left, right) => {
    observe({ kind: "capture-source-sort-compared" });
    return compareText(left.canonicalPath, right.canonicalPath);
  });
  return Object.freeze({
    sources: Object.freeze(sources),
    sourceIndex,
    contentIndex,
  });
}

function canonicalSavedAssets(
  value: unknown,
  label: string,
  sourceIndex: ReadonlyMap<string, SavedProjectSourceV2>,
  observe: (operation: SavedWorkspaceRevisionOperationV2) => void,
): Readonly<{ assets: readonly SavedProjectAssetV1[]; contentIndex: ContentIndex }> {
  const inputs = denseArray(value, label);
  let contentIndex: ContentIndex;
  const observeIndex = (operation: ContentIndexOperation) =>
    observe({ kind: "capture-index-operation", operation });
  if (inputs.length > STYLE_GRAPH_LIMITS.assetCount) {
    throw new RangeError("project asset count exceeds the selected limit");
  }
  const assetPaths = new Set<string>();
  let totalBytes = 0;
  const assets = inputs
    .map((entry, index) => {
      observe({ kind: "capture-asset-enumerated" });
      const asset = exactByteRecord(entry, `${label}[${index}]`, [
        "path",
        "bytes",
        "contentId",
        "byteLength",
        "mimeType",
      ]);
      const bytes = ownedBytes(asset.bytes, `${label}[${index}].bytes`);
      const canonical = observeProjectAssetHashing(
        () => observe({ kind: "capture-asset-hashed" }),
        () => savedProjectAssetV1(selectedAssetPath(asset.path, `${label}[${index}].path`), bytes),
      );
      observe({ kind: "capture-asset-canonicalized" });
      if (asset.contentId !== canonical.contentId) {
        throw new TypeError(`${label}[${index}].contentId does not match bytes`);
      }
      if (asset.byteLength !== canonical.byteLength) {
        throw new TypeError(`${label}[${index}].byteLength does not match bytes`);
      }
      if (asset.mimeType !== canonical.mimeType) {
        throw new TypeError(`${label}[${index}].mimeType does not match bytes`);
      }
      if (assetPaths.has(canonical.path)) {
        throw new TypeError(`duplicate saved asset path ${JSON.stringify(canonical.path)}`);
      }
      if (sourceIndex.has(canonical.path)) {
        throw new TypeError(`source and asset paths overlap at ${JSON.stringify(canonical.path)}`);
      }
      assetPaths.add(canonical.path);
      totalBytes += canonical.byteLength;
      if (!Number.isSafeInteger(totalBytes) || totalBytes > STYLE_GRAPH_LIMITS.assetBytes) {
        throw new RangeError("project asset bytes exceed the selected limit");
      }
      observeIndex("contentIndexUnitsRead");
      contentIndex = updateContentIndex(
        contentIndex,
        canonical.path,
        {
          path: canonical.path,
          kind: "asset",
          contentId: canonical.contentId,
          byteLength: canonical.byteLength,
          readBytes: contentBytesReader(canonical),
        },
        observeIndex,
      );
      return canonical;
    })
    .sort((left, right) => {
      observe({ kind: "capture-asset-sort-compared" });
      return compareText(left.path, right.path);
    });
  return Object.freeze({ assets: Object.freeze(assets), contentIndex });
}

export async function canonicalSavedWorkspaceRevisionV2(
  value: unknown,
  observe: (operation: SavedWorkspaceRevisionOperationV2) => void = () => {},
): Promise<SavedWorkspaceRevisionV2> {
  const record = exactRecord(value, "saved workspace revision", [
    "revision",
    "ref",
    "watchCursors",
    "sources",
    "assets",
  ]);
  if (record.revision !== 2) throw new TypeError("saved workspace revision must be revision 2");
  const ref = canonicalWorkspaceRef(record.ref, "saved workspace revision.ref");
  const watchCursors = canonicalWatchCursors(
    record.watchCursors,
    "saved workspace revision.watchCursors",
  );
  const canonicalSources = await canonicalSavedSources(
    record.sources,
    "saved workspace revision.sources",
    observe,
  );
  const sources = canonicalSources.sources;
  const canonicalAssets = observeByteCopies(
    () => observe({ kind: "capture-asset-copied" }),
    () =>
      canonicalSavedAssets(
        record.assets,
        "saved workspace revision.assets",
        canonicalSources.sourceIndex,
        observe,
      ),
  );
  const assets = canonicalAssets.assets;
  const contentId = savedWorkspaceContentIdFromCanonicalV2(sources, assets, observe);
  if (contentId !== ref.contentId) {
    throw new TypeError("saved workspace revision has a mismatched workspace content identity");
  }
  const revision = Object.freeze({
    revision: 2 as const,
    ref,
    watchCursors,
    sources,
    assets,
  });
  SAVED_WORKSPACE_CONTENT_INDEXES.set(
    revision,
    Object.freeze({
      source: canonicalSources.contentIndex,
      assets: canonicalAssets.contentIndex,
    }),
  );
  return revision;
}

function canonicalAcknowledgedSources(
  value: unknown,
  observe: (operation: SavedWorkspaceRevisionOperationV2) => void,
): Readonly<{
  sources: readonly AcknowledgedProjectSourceRefV2[];
  paths: ReadonlySet<string>;
}> {
  const paths = new Set<string>();
  const sources = denseArray(value, "project content acknowledgement.sources")
    .map((entry, index) => {
      observe({ kind: "capture-source-enumerated" });
      const label = `project content acknowledgement.sources[${index}]`;
      const source = exactRecord(
        entry,
        label,
        ["canonicalPath", "contentHash", "blobRef"],
        ["origin", "generationTier"],
      );
      const hasOrigin = Object.prototype.hasOwnProperty.call(source, "origin");
      const hasTier = Object.prototype.hasOwnProperty.call(source, "generationTier");
      if (hasOrigin !== hasTier)
        throw new TypeError(`${label} provenance must be wholly present or absent`);
      if (hasOrigin && source.origin !== "session" && source.origin !== "end-user") {
        throw new TypeError(`${label}.origin is invalid`);
      }
      if (
        hasTier &&
        source.generationTier !== "workspace-author" &&
        source.generationTier !== "end-user"
      ) {
        throw new TypeError(`${label}.generationTier is invalid`);
      }
      const canonicalPath = selectedSourcePath(source.canonicalPath, `${label}.canonicalPath`);
      if (paths.has(canonicalPath)) {
        throw new TypeError(`duplicate acknowledged source path ${JSON.stringify(canonicalPath)}`);
      }
      paths.add(canonicalPath);
      const canonical = Object.freeze({
        canonicalPath,
        contentHash: requireCanonicalId("b3:", source.contentHash, `${label}.contentHash`),
        blobRef: requireText(source.blobRef, `${label}.blobRef`, { nonempty: true }),
        ...(hasOrigin
          ? {
              origin: source.origin as "session" | "end-user",
              generationTier: source.generationTier as "workspace-author" | "end-user",
            }
          : {}),
      });
      observe({ kind: "capture-source-canonicalized" });
      return canonical;
    })
    .sort((left, right) => {
      observe({ kind: "capture-source-sort-compared" });
      return compareText(left.canonicalPath, right.canonicalPath);
    });
  if (sources.length > ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxFiles) {
    throw new RangeError("acknowledged source count exceeds the selected limit");
  }
  return Object.freeze({ sources: Object.freeze(sources), paths });
}

function canonicalAcknowledgedAssets(
  value: unknown,
  sourcePaths: ReadonlySet<string>,
  observe: (operation: SavedWorkspaceRevisionOperationV2) => void,
): readonly AcknowledgedProjectAssetRefV1[] {
  const paths = new Set<string>();
  let totalByteLength = 0;
  const assets = denseArray(value, "project content acknowledgement.assets")
    .map((entry, index) => {
      observe({ kind: "capture-asset-enumerated" });
      const label = `project content acknowledgement.assets[${index}]`;
      const asset = exactRecord(entry, label, [
        "path",
        "contentId",
        "byteLength",
        "mimeType",
        "blobRef",
      ]);
      const mimeType = requireText(asset.mimeType, `${label}.mimeType`, { nonempty: true });
      if (!isProjectAssetMimeV2(mimeType)) throw new TypeError(`${label}.mimeType is unsupported`);
      const path = selectedAssetPath(asset.path, `${label}.path`);
      const canonical = Object.freeze({
        path,
        contentId: requireCanonicalId("pa1_b3:", asset.contentId, `${label}.contentId`),
        byteLength: assetFileBytes(
          path,
          requireSafeInteger(asset.byteLength, `${label}.byteLength`, { positive: true }),
        ),
        mimeType,
        blobRef: requireText(asset.blobRef, `${label}.blobRef`, { nonempty: true }),
      });
      observe({ kind: "capture-asset-canonicalized" });
      if (paths.has(canonical.path)) {
        throw new TypeError(`duplicate acknowledged asset path ${JSON.stringify(canonical.path)}`);
      }
      if (sourcePaths.has(canonical.path)) {
        throw new TypeError(`source and asset paths overlap at ${JSON.stringify(canonical.path)}`);
      }
      paths.add(canonical.path);
      totalByteLength += canonical.byteLength;
      return canonical;
    })
    .sort((left, right) => {
      observe({ kind: "capture-asset-sort-compared" });
      return compareText(left.path, right.path);
    });
  if (assets.length > STYLE_GRAPH_LIMITS.assetCount) {
    throw new RangeError("acknowledged asset count exceeds the selected limit");
  }
  if (!Number.isSafeInteger(totalByteLength) || totalByteLength > STYLE_GRAPH_LIMITS.assetBytes) {
    throw new RangeError("acknowledged asset bytes exceed the selected limit");
  }
  return Object.freeze(assets);
}

function canonicalFinalProjectHeadRefV2(value: unknown, label: string): FinalProjectHeadRefV2 {
  const head = exactRecord(value, label, ["sessionId", "walEpoch", "seq", "projectId"]);
  return Object.freeze({
    sessionId: requireText(head.sessionId, `${label}.sessionId`, { nonempty: true }),
    walEpoch: requireText(head.walEpoch, `${label}.walEpoch`, { nonempty: true }),
    seq: requireSafeInteger(head.seq, `${label}.seq`),
    projectId: requireCanonicalId("npr2_b3:", head.projectId, `${label}.projectId`),
  });
}

/**
 * Acknowledgements this function returned. Each is frozen through every member down to primitive
 * fields, so it is canonical for as long as it lives; a call without an observer returns it as is.
 * An observed call still walks it, so its operation counts do not depend on earlier calls.
 */
const CANONICAL_ACKNOWLEDGEMENTS_V2 = new WeakSet<object>();
const UNOBSERVED_ACKNOWLEDGEMENT = (_operation: SavedWorkspaceRevisionOperationV2): void => {};

export function canonicalProjectContentAcknowledgement(
  value: unknown,
  observe: (operation: SavedWorkspaceRevisionOperationV2) => void = UNOBSERVED_ACKNOWLEDGEMENT,
): ProjectContentAcknowledgementV2 {
  if (
    observe === UNOBSERVED_ACKNOWLEDGEMENT &&
    typeof value === "object" &&
    value !== null &&
    CANONICAL_ACKNOWLEDGEMENTS_V2.has(value)
  ) {
    return value as ProjectContentAcknowledgementV2;
  }
  const record = exactRecord(value, "project content acknowledgement", [
    "revision",
    "attachmentId",
    "workspace",
    "head",
    "sources",
    "assets",
    "observationProof",
  ]);
  if (record.revision !== 2)
    throw new TypeError("project content acknowledgement revision must be 2");
  const attachmentId = requireText(
    record.attachmentId,
    "project content acknowledgement.attachmentId",
    {
      nonempty: true,
    },
  );
  const workspace = canonicalWorkspaceRef(
    record.workspace,
    "project content acknowledgement.workspace",
  );
  if (workspace.attachmentId !== attachmentId) {
    throw new TypeError("project content acknowledgement attachment does not match workspace");
  }
  const head = canonicalFinalProjectHeadRefV2(record.head, "project content acknowledgement.head");
  const canonicalSources = canonicalAcknowledgedSources(record.sources, observe);
  const sources = canonicalSources.sources;
  const assets = canonicalAcknowledgedAssets(record.assets, canonicalSources.paths, observe);
  if (savedWorkspaceContentIdFromCanonicalV2(sources, assets, observe) !== workspace.contentId) {
    throw new TypeError(
      "project content acknowledgement has a mismatched workspace content identity",
    );
  }
  const proofValue = exactRecord(
    record.observationProof,
    "project content acknowledgement.observationProof",
    ["adapter", "cursor"],
  );
  const observationProof = Object.freeze({
    adapter: requireText(
      proofValue.adapter,
      "project content acknowledgement.observationProof.adapter",
      { nonempty: true },
    ),
    cursor: requireText(
      proofValue.cursor,
      "project content acknowledgement.observationProof.cursor",
      { nonempty: true },
    ),
  });
  const acknowledgement = Object.freeze({
    revision: 2 as const,
    attachmentId,
    workspace,
    head,
    sources,
    assets,
    observationProof,
  });
  CANONICAL_ACKNOWLEDGEMENTS_V2.add(acknowledgement);
  return acknowledgement;
}

export function encodeWorkspaceRevisionRefV2(value: unknown): Uint8Array {
  const ref = canonicalWorkspaceRef(value, "workspace revision ref");
  return concatBytes([
    lengthPrefixedText(ref.attachmentId),
    uvarint(ref.bindingIncarnation),
    uvarint(ref.generation),
    lengthPrefixedText(ref.contentId),
  ]);
}

function decodeWorkspaceRevisionRefV2(bytes: Uint8Array, label: string): WorkspaceRevisionRefV2 {
  const reader = new CanonicalReader(bytes, label);
  const ref = canonicalWorkspaceRef(
    {
      attachmentId: reader.readText("attachmentId"),
      bindingIncarnation: reader.readUvarint("bindingIncarnation"),
      generation: reader.readUvarint("generation"),
      contentId: reader.readText("contentId"),
    },
    label,
  );
  reader.finish();
  return ref;
}

export function encodeFinalProjectHeadRefV2(value: unknown): Uint8Array {
  const head = canonicalFinalProjectHeadRefV2(value, "final project head");
  return concatBytes([
    lengthPrefixedText(head.sessionId),
    lengthPrefixedText(head.walEpoch),
    uvarint(head.seq),
    lengthPrefixedText(head.projectId),
  ]);
}

function decodeFinalProjectHeadRefV2(bytes: Uint8Array, label: string): FinalProjectHeadRefV2 {
  const reader = new CanonicalReader(bytes, label);
  const head = canonicalFinalProjectHeadRefV2(
    {
      sessionId: reader.readText("sessionId"),
      walEpoch: reader.readText("walEpoch"),
      seq: reader.readUvarint("seq"),
      projectId: reader.readText("projectId"),
    },
    label,
  );
  reader.finish();
  return head;
}

export function encodeProjectContentAcknowledgement(value: unknown): Uint8Array {
  const acknowledgement = canonicalProjectContentAcknowledgement(value);
  return concatBytes([
    lengthPrefixedText(PROJECT_CONTENT_ACKNOWLEDGEMENT_DOMAIN_V2),
    uvarint(2),
    lengthPrefixedText(acknowledgement.attachmentId),
    lengthPrefixedBytes(encodeWorkspaceRevisionRefV2(acknowledgement.workspace)),
    lengthPrefixedBytes(encodeFinalProjectHeadRefV2(acknowledgement.head)),
    uvarint(acknowledgement.sources.length),
    ...acknowledgement.sources.map((source) =>
      lengthPrefixedBytes(
        concatBytes([
          lengthPrefixedText(source.canonicalPath),
          lengthPrefixedText(source.contentHash),
          lengthPrefixedText(source.blobRef),
          ...(source.origin === undefined
            ? [uvarint(0)]
            : [
                uvarint(1),
                lengthPrefixedText(source.origin),
                lengthPrefixedText(source.generationTier!),
              ]),
        ]),
      ),
    ),
    uvarint(acknowledgement.assets.length),
    ...acknowledgement.assets.map((asset) =>
      lengthPrefixedBytes(
        concatBytes([
          lengthPrefixedText(asset.path),
          lengthPrefixedText(asset.contentId),
          uvarint(asset.byteLength),
          lengthPrefixedText(asset.mimeType),
          lengthPrefixedText(asset.blobRef),
        ]),
      ),
    ),
    lengthPrefixedBytes(
      concatBytes([
        lengthPrefixedText(acknowledgement.observationProof.adapter),
        lengthPrefixedText(acknowledgement.observationProof.cursor),
      ]),
    ),
  ]);
}

export function decodeProjectContentAcknowledgement(
  bytesValue: Uint8Array,
): ProjectContentAcknowledgementV2 {
  const bytes = ownedBytes(bytesValue, "project content acknowledgement bytes");
  const reader = new CanonicalReader(bytes, "project content acknowledgement");
  if (reader.readText("domain") !== PROJECT_CONTENT_ACKNOWLEDGEMENT_DOMAIN_V2) {
    throw new TypeError("project content acknowledgement domain is invalid");
  }
  const revision = reader.readUvarint("revision", 2);
  const attachmentId = reader.readText("attachmentId");
  const workspace = decodeWorkspaceRevisionRefV2(
    reader.readBytes("workspace"),
    "project content acknowledgement.workspace",
  );
  const head = decodeFinalProjectHeadRefV2(
    reader.readBytes("head"),
    "project content acknowledgement.head",
  );
  const sourceCount = reader.readUvarint(
    "source count",
    ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxFiles,
  );
  const sources = Array.from({ length: sourceCount }, (_, index) => {
    const row = new CanonicalReader(
      reader.readBytes(`sources[${index}]`),
      `project content acknowledgement.sources[${index}]`,
    );
    const source = {
      canonicalPath: row.readText("canonicalPath"),
      contentHash: row.readText("contentHash"),
      blobRef: row.readText("blobRef"),
    };
    const provenance = row.readUvarint("provenance", 1);
    const value =
      provenance === 0
        ? source
        : {
            ...source,
            origin: row.readText("origin"),
            generationTier: row.readText("generationTier"),
          };
    row.finish();
    return value;
  });
  const assetCount = reader.readUvarint("asset count", STYLE_GRAPH_LIMITS.assetCount);
  const assets = Array.from({ length: assetCount }, (_, index) => {
    const row = new CanonicalReader(
      reader.readBytes(`assets[${index}]`),
      `project content acknowledgement.assets[${index}]`,
    );
    const asset = {
      path: row.readText("path"),
      contentId: row.readText("contentId"),
      byteLength: row.readUvarint("byteLength", PROJECT_ASSET_LIMITS_V2.fileBytes),
      mimeType: row.readText("mimeType"),
      blobRef: row.readText("blobRef"),
    };
    row.finish();
    return asset;
  });
  const proofReader = new CanonicalReader(
    reader.readBytes("observationProof"),
    "project content acknowledgement.observationProof",
  );
  const observationProof = {
    adapter: proofReader.readText("adapter"),
    cursor: proofReader.readText("cursor"),
  };
  proofReader.finish();
  reader.finish();
  const canonical = canonicalProjectContentAcknowledgement({
    revision,
    attachmentId,
    workspace,
    head,
    sources,
    assets,
    observationProof,
  });
  if (!sameBytes(encodeProjectContentAcknowledgement(canonical), bytes)) {
    throw new TypeError("project content acknowledgement is noncanonical");
  }
  return canonical;
}
