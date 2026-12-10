import {
  canonicalBytewiseCompare,
  isCanonicalId,
  hashContentBytes,
  uvarintByteLength,
  writeUvarint,
} from "@karst/crypto";

/** The authored source formats selected by the project schema. */
export type AuthoredProjectSourceKind = "module" | "stylesheet";

/**
 * Every accepted file kind. `dependency` holds the exact bytes of root `package.json`, the
 * lockfile (`package-lock.json` or `pnpm-lock.yaml`) and every file under `.karst/vendor/`.
 * They share the source tree and its manifest, never the authored views.
 */
export type ProjectSourceKind = AuthoredProjectSourceKind | "dependency";

export type ProjectSourceContentId = `src1_b3:${string}`;
export type ProjectSourceLeafId = `sml1_b3:${string}`;
export type ProjectSourceBranchId = `smb1_b3:${string}`;
export type ProjectSourceRootId = `smr1_b3:${string}`;
export type ProjectSourceManifestId = `sm1_b3:${string}`;

/** One shared Stage-A source admission table. NF re-exports these values. */
export const ACCEPTED_PROJECT_SOURCE_LIMITS_V1 = Object.freeze({
  maxFiles: 512,
  maxDeltaRows: 512,
  maxPathUtf8Bytes: 512,
  maxPathSegments: 128,
  maxSourceBlobBytes: 16 * 1024 * 1024,
  maxAggregateSourceBytes: 16 * 1024 * 1024,
  maxManifestBytes: 16 * 1024 * 1024,
} as const);

/** Accepted dependency-file admission table, beside the authored source limits. */
export const ACCEPTED_DEPENDENCY_FILE_LIMITS_V1 = Object.freeze({
  maxFiles: 1024,
  maxFileBytes: 32 * 1024 * 1024,
  maxAggregateBytes: 64 * 1024 * 1024,
} as const);

const LIMITS = ACCEPTED_PROJECT_SOURCE_LIMITS_V1;
const DEPENDENCY_LIMITS = ACCEPTED_DEPENDENCY_FILE_LIMITS_V1;
/** Structural bounds of one tree holding both populations; each population keeps its own limits. */
const TREE_LIMITS = Object.freeze({
  maxFiles: LIMITS.maxFiles + DEPENDENCY_LIMITS.maxFiles,
  maxDeltaRows: LIMITS.maxDeltaRows + DEPENDENCY_LIMITS.maxFiles,
  maxBlobBytes: Math.max(LIMITS.maxSourceBlobBytes, DEPENDENCY_LIMITS.maxFileBytes),
  maxAggregateBytes: LIMITS.maxAggregateSourceBytes + DEPENDENCY_LIMITS.maxAggregateBytes,
});
const DEPENDENCY_ROOT_FILES: ReadonlySet<string> = new Set([
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
]);
const DEPENDENCY_DIRECTORY = ".karst";
const DEPENDENCY_VENDOR_PREFIX = ".karst/vendor/";

/** Whether `path` is an accepted dependency file path. */
export function isProjectDependencyPath(path: string): boolean {
  return DEPENDENCY_ROOT_FILES.has(path) || path.startsWith(DEPENDENCY_VENDOR_PREFIX);
}

/** Root segments that hold only dependency files; the population of a path is fixed by its first segment. */
function dependencyRootSegment(segment: string): boolean {
  return segment === DEPENDENCY_DIRECTORY || DEPENDENCY_ROOT_FILES.has(segment);
}

function maxBytesOf(kind: ProjectSourceKind): number {
  return kind === "dependency" ? DEPENDENCY_LIMITS.maxFileBytes : LIMITS.maxSourceBlobBytes;
}
const COMPLETE_SOURCE_DOMAIN = "project-source-complete-v1";
const SOURCE_BLOB_DOMAIN = "project-source-blob-v1";
const LEAF_DOMAIN = "project-source-tree-leaf-v1";
const BRANCH_DOMAIN = "project-source-tree-branch-v1";
const ROOT_DOMAIN = "project-source-tree-root-v1";
const MANIFEST_DOMAIN = "project-source-manifest-v1";
const DELTA_DOMAIN = "project-source-delta-v1";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const MAX_SAFE = Number.MAX_SAFE_INTEGER;

export type ProjectSourceErrorReason =
  | "malformed-input"
  | "invalid-path"
  | "invalid-kind"
  | "invalid-utf8"
  | "resource-limit"
  | "noncanonical"
  | "invalid-id"
  | "stale"
  | "before-mismatch"
  | "integrity";

/** Coded refusal for a malformed, stale, or unverifiable source value. */
export class ProjectSourceError extends Error {
  readonly code = "KST_AUTHORING_COORDINATION_FAILED" as const;
  readonly fault = "system" as const;

  constructor(
    readonly reason: ProjectSourceErrorReason,
    message: string,
  ) {
    super(`accepted project source ${reason}: ${message}`);
    this.name = "ProjectSourceError";
  }
}

export interface CompleteCanonicalProjectSourceV1 {
  readonly revision: 1;
  /** Authored modules and stylesheets. */
  readonly files: readonly {
    readonly path: string;
    readonly kind: AuthoredProjectSourceKind;
    readonly bytes: Uint8Array;
  }[];
  /**
   * Accepted dependency files, exact bytes, in canonical path order. An input may omit them
   * (none); every admitted value and tree view carries the array.
   */
  readonly dependencies?: readonly ProjectDependencyFileV1[];
}

export interface ProjectDependencyFileV1 {
  readonly path: string;
  readonly kind: "dependency";
  readonly bytes: Uint8Array;
}

export interface ProjectSourceFileRefV1 {
  readonly path: string;
  readonly kind: ProjectSourceKind;
  readonly contentId: ProjectSourceContentId;
  readonly byteLength: number;
}

export interface ProjectSourceManifestV1 {
  readonly revision: 1;
  readonly manifestId: ProjectSourceManifestId;
  readonly fileCount: number;
  readonly totalByteLength: number;
  readonly root: ProjectSourceRootId | null;
}

export interface CanonicalProjectSourceMutationV1 {
  readonly path: string;
  readonly before: Omit<ProjectSourceFileRefV1, "path"> | null;
  readonly after: {
    readonly kind: ProjectSourceKind;
    readonly bytes: Uint8Array;
  } | null;
}

export interface CanonicalProjectSourceDeltaV1 {
  readonly revision: 1;
  readonly fromSourceManifestId: ProjectSourceManifestId;
  readonly mutations: readonly CanonicalProjectSourceMutationV1[];
}

export interface ProjectSourceTreeChildV1 {
  readonly segment: string;
  readonly nodeKind: "leaf" | "branch";
  readonly childId: ProjectSourceLeafId | ProjectSourceBranchId;
  readonly subtreeFileCount: number;
  readonly subtreeByteLength: number;
}

export interface ProjectSourceTreeLeafV1 extends ProjectSourceFileRefV1 {
  readonly nodeKind: "leaf";
  readonly id: ProjectSourceLeafId;
  readonly fileCount: 1;
  readonly subtreeByteLength: number;
}

export interface ProjectSourceTreeBranchV1 {
  readonly nodeKind: "branch";
  readonly id: ProjectSourceBranchId | ProjectSourceRootId;
  readonly isRoot: boolean;
  readonly children: readonly ProjectSourceTreeChildV1[];
  readonly fileCount: number;
  readonly byteLength: number;
}

export type ProjectSourceTreeNodeV1 = ProjectSourceTreeLeafV1 | ProjectSourceTreeBranchV1;

/** Complete source plus the reachable persistent source-tree closure. */
export interface ProjectSourceTreeV1 {
  readonly revision: 1;
  readonly source: CompleteCanonicalProjectSourceV1;
  readonly manifest: ProjectSourceManifestV1;
  readonly root: ProjectSourceRootId | null;
  readonly nodes: readonly ProjectSourceTreeNodeV1[];
}

export interface ProjectSourceProofV1 {
  readonly path: string;
  readonly found: ProjectSourceFileRefV1 | null;
  readonly nodeIds: readonly (ProjectSourceLeafId | ProjectSourceBranchId | ProjectSourceRootId)[];
}

export interface ProjectSourceUpdateEvidenceV1 {
  readonly changedPaths: readonly string[];
  readonly sourceBlobsRead: readonly ProjectSourceContentId[];
  readonly sourceBlobsHashed: readonly ProjectSourceContentId[];
  readonly sourceBlobsReused: readonly ProjectSourceContentId[];
  readonly sourceBlobsWritten: readonly ProjectSourceContentId[];
  readonly nodesRead: readonly (
    | ProjectSourceLeafId
    | ProjectSourceBranchId
    | ProjectSourceRootId
  )[];
  readonly nodesHashed: readonly (
    | ProjectSourceLeafId
    | ProjectSourceBranchId
    | ProjectSourceRootId
  )[];
  readonly nodesReused: readonly (
    | ProjectSourceLeafId
    | ProjectSourceBranchId
    | ProjectSourceRootId
  )[];
  readonly nodesWritten: readonly (
    | ProjectSourceLeafId
    | ProjectSourceBranchId
    | ProjectSourceRootId
  )[];
  readonly bytesRead: number;
  readonly bytesWritten: number;
  readonly nodeBytesRead: number;
  readonly nodeBytesWritten: number;
  readonly sourceBlobsReadCount: number;
  readonly sourceBlobsHashedCount: number;
  readonly sourceBlobsWrittenCount: number;
  readonly sourceManifestNodesReadCount: number;
  readonly sourceManifestNodesWrittenCount: number;
  readonly nodesReadCount: number;
  readonly nodesReusedCount: number;
  readonly nodesWrittenCount: number;
}

export interface ProjectSourceUpdateV1 {
  readonly tree: ProjectSourceTreeV1;
  readonly source: CompleteCanonicalProjectSourceV1;
  readonly manifest: ProjectSourceManifestV1;
  readonly changedSourceFiles: readonly (ProjectSourceFileRefV1 & { readonly bytes: Uint8Array })[];
  readonly changedNodes: readonly ProjectSourceTreeNodeV1[];
  readonly evidence: ProjectSourceUpdateEvidenceV1;
}

/**
 * Attempt-local work, including repeated accesses and unsuccessful node lookups.
 * A directory's child vector is read as one manifest node.
 */
export type ProjectSourceOperationV1 =
  | { readonly kind: "source-blob-hash"; readonly byteLength: number }
  | {
      readonly kind: "source-blob-read";
      readonly contentId: ProjectSourceContentId;
      readonly byteLength: number;
    }
  | { readonly kind: "source-manifest-node-read"; readonly nodeId: string | undefined }
  | ProjectSourceViewOperationV1;

/**
 * View reads are `source.files` getter calls. Row reads are backing file-store
 * Map.get calls, including misses. Path comparisons include ordering and proof
 * lookup equality; sort comparisons are the subset invoked by Array.sort.
 * Index reads are rank-cache lookups, rank-entry reads, and node-store Map.get
 * calls. Repeated reads are recorded separately, with no retained observer.
 */
export type ProjectSourceViewOperationV1 =
  | { readonly kind: "source-view-read" }
  | { readonly kind: "source-view-row-read"; readonly path: string }
  | { readonly kind: "source-view-path-compare" }
  | { readonly kind: "source-view-sort-compare" }
  | { readonly kind: "source-view-index-read"; readonly nodeId: string };

export type ProjectSourceOperationObserverV1 = (operation: ProjectSourceOperationV1) => void;

type SourceViewObserver = (operation: ProjectSourceViewOperationV1) => void;
let sourceViewObserver: SourceViewObserver | undefined;

/** Observe synchronous consumption only; returned views never retain this callback. */
export function observeProjectSourceViewV1<T>(
  observe: SourceViewObserver | undefined,
  operation: () => T,
): T {
  const previous = sourceViewObserver;
  sourceViewObserver = observe ?? previous;
  try {
    return operation();
  } finally {
    sourceViewObserver = previous;
  }
}

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(
  value: RecordValue,
  required: readonly string[],
  optional: readonly string[],
  at: string,
): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail("malformed-input", `${at} has unknown field ${key}`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fail("malformed-input", `${at}.${key} is missing`);
  }
}

function fail(reason: ProjectSourceErrorReason, message: string): never {
  throw new ProjectSourceError(reason, message);
}

function ownBytes(value: unknown, at: string, max: number = TREE_LIMITS.maxBlobBytes): Uint8Array {
  if (!(value instanceof Uint8Array)) fail("malformed-input", `${at} must be Uint8Array`);
  if (value.byteLength > max) fail("resource-limit", `${at} exceeds ${max} bytes`);
  return new Uint8Array(value);
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function ownString(value: unknown, at: string): string {
  if (typeof value !== "string") fail("malformed-input", `${at} must be a string`);
  if (hasUnpairedSurrogate(value)) fail("invalid-utf8", `${at} contains an unpaired surrogate`);
  return value;
}

function safeInteger(value: unknown, at: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    fail("malformed-input", `${at} must be a non-negative safe integer`);
  }
  return value as number;
}

function uvarint(value: number): Uint8Array {
  safeInteger(value, "uvarint");
  const bytes = new Uint8Array(uvarintByteLength(value));
  writeUvarint(bytes, 0, value);
  return bytes;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.byteLength;
  }
  return result;
}

function encodeString(value: string, max = Number.MAX_SAFE_INTEGER): Uint8Array {
  ownString(value, "string");
  const bytes = encoder.encode(value);
  if (bytes.byteLength > max) fail("resource-limit", `string exceeds ${max} UTF-8 bytes`);
  return concat([uvarint(bytes.byteLength), bytes]);
}

/** `encodeString(value).byteLength`, without encoding ASCII text. */
function textByteLength(value: string): number {
  for (let index = 0; index < value.length; index += 1)
    if (value.charCodeAt(index) > 0x7f) {
      const length = encoder.encode(value).byteLength;
      return uvarintByteLength(length) + length;
    }
  return uvarintByteLength(value.length) + value.length;
}

/** Writes `encodeString(value)` at `offset`; returns the offset after it. */
function writeText(target: Uint8Array, offset: number, value: string): number {
  for (let index = 0; index < value.length; index += 1)
    if (value.charCodeAt(index) > 0x7f) {
      const bytes = encoder.encode(value);
      target.set(bytes, writeUvarint(target, offset, bytes.byteLength));
      return offset + uvarintByteLength(bytes.byteLength) + bytes.byteLength;
    }
  let at = writeUvarint(target, offset, value.length);
  for (let index = 0; index < value.length; index += 1) target[at++] = value.charCodeAt(index);
  return at;
}

function encodeBytes(value: Uint8Array, max: number = TREE_LIMITS.maxBlobBytes): Uint8Array {
  const bytes = ownBytes(value, "bytes", max);
  return concat([uvarint(bytes.byteLength), bytes]);
}

function byteCompare(left: string, right: string): number {
  sourceViewObserver?.({ kind: "source-view-path-compare" });
  return canonicalBytewiseCompare(left, right);
}

function sortPathCompare(left: string, right: string): number {
  sourceViewObserver?.({ kind: "source-view-sort-compare" });
  return byteCompare(left, right);
}

function samePath(left: string, right: string): boolean {
  sourceViewObserver?.({ kind: "source-view-path-compare" });
  return left === right;
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function freezeArray<T>(items: readonly T[]): readonly T[] {
  return Object.freeze([...items]);
}

function freezeBytesField<T extends { readonly bytes: Uint8Array }>(value: T): T {
  const owned = new Uint8Array(value.bytes);
  const result = { ...value } as T;
  Object.defineProperty(result, "bytes", {
    configurable: false,
    enumerable: true,
    get: () => new Uint8Array(owned),
  });
  return Object.freeze(result);
}

function strictUtf8(bytes: Uint8Array, at: string): string {
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch {
    fail("invalid-utf8", `${at} is not strict UTF-8`);
  }
  // A fatal decode that keeps a BOM (`ignoreBOM`) re-encodes to exactly its input: no round trip.
  return text;
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function validatePath(value: unknown, kind?: ProjectSourceKind): string {
  const path = ownString(value, "path");
  const pathBytes = encoder.encode(path);
  if (pathBytes.byteLength === 0 || pathBytes.byteLength > LIMITS.maxPathUtf8Bytes) {
    fail("resource-limit", `path exceeds ${LIMITS.maxPathUtf8Bytes} UTF-8 bytes`);
  }
  if (
    path.startsWith("/") ||
    path.endsWith("/") ||
    path.includes("\\") ||
    path.includes("\u0000")
  ) {
    fail("invalid-path", `path ${JSON.stringify(path)} is not project-relative POSIX`);
  }
  const segments = path.split("/");
  if (segments.length > LIMITS.maxPathSegments) {
    fail("resource-limit", `path exceeds ${LIMITS.maxPathSegments} segments`);
  }
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      fail("invalid-path", `path ${JSON.stringify(path)} has an invalid segment`);
    }
  }
  const dependencyPath = isProjectDependencyPath(path);
  if (kind === "dependency") {
    if (!dependencyPath)
      fail(
        "invalid-kind",
        `dependency path ${JSON.stringify(path)} is not package.json, a lockfile or under .karst/vendor/`,
      );
    return path;
  }
  if (kind === undefined && dependencyPath) return path;
  if (dependencyRootSegment(segments[0]!)) {
    fail(
      kind === undefined ? "invalid-path" : "invalid-kind",
      `path ${JSON.stringify(path)} is reserved for dependency files`,
    );
  }
  if (
    kind === "module" &&
    ((!path.endsWith(".ts") && !path.endsWith(".tsx")) || path.endsWith(".d.ts"))
  ) {
    fail("invalid-kind", `module path ${JSON.stringify(path)} is not .ts/.tsx`);
  }
  if (kind === "stylesheet" && (!path.endsWith(".css") || path.endsWith(".module.css"))) {
    fail("invalid-kind", `stylesheet path ${JSON.stringify(path)} is not global .css`);
  }
  if (
    kind === undefined &&
    !path.endsWith(".ts") &&
    !path.endsWith(".tsx") &&
    !path.endsWith(".css")
  ) {
    fail("invalid-path", `path ${JSON.stringify(path)} has no selected source extension`);
  }
  if (kind === undefined && (path.endsWith(".d.ts") || path.endsWith(".module.css"))) {
    fail("invalid-kind", `path ${JSON.stringify(path)} is unsupported`);
  }
  return path;
}

function validateKind(value: unknown, at = "kind"): ProjectSourceKind {
  if (value !== "module" && value !== "stylesheet" && value !== "dependency")
    fail("invalid-kind", `${at} is unsupported`);
  return value;
}

function validateAuthoredKind(value: unknown, at: string): AuthoredProjectSourceKind {
  if (value !== "module" && value !== "stylesheet") fail("invalid-kind", `${at} is unsupported`);
  return value;
}

/** Exact bytes: never normalized, and strict UTF-8 for every kind. */
function validateSourceBytes(bytes: Uint8Array, at: string, kind?: ProjectSourceKind): Uint8Array {
  const owned = ownBytes(
    bytes,
    at,
    kind === undefined ? TREE_LIMITS.maxBlobBytes : maxBytesOf(kind),
  );
  strictUtf8(owned, at);
  return owned;
}

function validateContentId(value: unknown, at = "contentId"): ProjectSourceContentId {
  if (!isCanonicalId("src1_b3:", value)) fail("invalid-id", `${at} is not src1_b3`);
  return value as ProjectSourceContentId;
}

function validateLeafId(value: unknown, at = "leafId"): ProjectSourceLeafId {
  if (!isCanonicalId("sml1_b3:", value)) fail("invalid-id", `${at} is not sml1_b3`);
  return value as ProjectSourceLeafId;
}

function validateBranchId(value: unknown, at = "branchId"): ProjectSourceBranchId {
  if (!isCanonicalId("smb1_b3:", value)) fail("invalid-id", `${at} is not smb1_b3`);
  return value as ProjectSourceBranchId;
}

function validateRootId(value: unknown, at = "rootId"): ProjectSourceRootId {
  if (!isCanonicalId("smr1_b3:", value)) fail("invalid-id", `${at} is not smr1_b3`);
  return value as ProjectSourceRootId;
}

function validateManifestId(value: unknown, at = "manifestId"): ProjectSourceManifestId {
  if (!isCanonicalId("sm1_b3:", value)) fail("invalid-id", `${at} is not sm1_b3`);
  return value as ProjectSourceManifestId;
}

function sourceKindTag(kind: ProjectSourceKind): number {
  return kind === "module" ? 0 : kind === "stylesheet" ? 1 : 2;
}

function nodeKindTag(kind: unknown): number {
  if (kind === "leaf") return 0;
  if (kind === "branch") return 1;
  fail("malformed-input", "unknown node kind");
}

function sourceKindFromTag(tag: number, at: string): ProjectSourceKind {
  if (tag === 0) return "module";
  if (tag === 1) return "stylesheet";
  if (tag === 2) return "dependency";
  fail("malformed-input", `${at} has unknown source-kind tag ${tag}`);
}

function nodeKindFromTag(tag: number, at: string): "leaf" | "branch" {
  if (tag === 0) return "leaf";
  if (tag === 1) return "branch";
  fail("malformed-input", `${at} has unknown node-kind tag ${tag}`);
}

function domainRevision(domain: string): Uint8Array {
  return concat([encodeString(domain), uvarint(1)]);
}

class Reader {
  private offset = 0;

  constructor(private readonly bytes: Uint8Array) {}

  remaining(): number {
    return this.bytes.byteLength - this.offset;
  }

  readByte(at: string): number {
    if (this.offset >= this.bytes.byteLength) fail("malformed-input", `${at} is truncated`);
    return this.bytes[this.offset++]!;
  }

  readUvarint(at: string, max = MAX_SAFE): number {
    const start = this.offset;
    let value = 0;
    let multiplier = 1;
    for (let index = 0; index < 10; index += 1) {
      const byte = this.readByte(at);
      const low = byte & 0x7f;
      if (multiplier > MAX_SAFE || low * multiplier > MAX_SAFE - value) {
        fail("malformed-input", `${at} overflows a safe integer`);
      }
      value += low * multiplier;
      if ((byte & 0x80) === 0) {
        if (uvarintByteLength(value) !== this.offset - start) {
          fail("noncanonical", `${at} is an overlong uvarint`);
        }
        if (value > max) fail("resource-limit", `${at} exceeds ${max}`);
        return value;
      }
      multiplier *= 128;
    }
    fail("malformed-input", `${at} uvarint is too long`);
  }

  readString(at: string, max = Number.MAX_SAFE_INTEGER): string {
    const length = this.readUvarint(`${at}.length`, Math.min(max, this.remaining()));
    if (length > this.remaining()) fail("malformed-input", `${at} is truncated`);
    const bytes = this.readBytes(length, at);
    return strictUtf8(bytes, at);
  }

  readBytes(max: number, at: string): Uint8Array {
    if (max < 0 || max > this.remaining()) fail("malformed-input", `${at} is truncated`);
    const end = this.offset + max;
    const result = this.bytes.slice(this.offset, end);
    this.offset = end;
    return result;
  }

  finish(at: string): void {
    if (this.remaining() !== 0) fail("noncanonical", `${at} has trailing bytes`);
  }
}

function requireDomain(reader: Reader, domain: string): void {
  if (reader.readString("domain") !== domain || reader.readUvarint("revision") !== 1) {
    fail("malformed-input", `unsupported ${domain} codec revision`);
  }
}

function requireCanonicalOrder<T>(rows: readonly T[], key: (row: T) => string, at: string): void {
  let previous: string | undefined;
  for (const row of rows) {
    const current = key(row);
    if (previous !== undefined) {
      const order = byteCompare(previous, current);
      if (order === 0) fail("noncanonical", `${at} contains duplicate ${JSON.stringify(current)}`);
      if (order > 0) fail("noncanonical", `${at} is not UTF-8 byte sorted`);
    }
    previous = current;
  }
}

function manifestPayload(
  value: ProjectSourceManifestPayloadV1 | ProjectSourceManifestV1,
): ProjectSourceManifestPayloadV1 {
  if (!isRecord(value)) fail("malformed-input", "manifest must be an object");
  if (value.revision !== 1) fail("malformed-input", "manifest revision must be 1");
  const fileCount = safeInteger(value.fileCount, "manifest.fileCount");
  const totalByteLength = safeInteger(value.totalByteLength, "manifest.totalByteLength");
  if (fileCount > TREE_LIMITS.maxFiles) fail("resource-limit", "manifest file count exceeds limit");
  if (totalByteLength > TREE_LIMITS.maxAggregateBytes)
    fail("resource-limit", "manifest bytes exceed limit");
  if (fileCount === 0 && totalByteLength !== 0)
    fail("integrity", "empty manifest must have zero bytes");
  const root = value.root === null ? null : validateRootId(value.root, "manifest.root");
  if (fileCount === 0 && root !== null) {
    fail("integrity", "empty manifest must have no root");
  }
  if (fileCount > 0 && root === null) fail("integrity", "non-empty manifest must have a root");
  return Object.freeze({ revision: 1, fileCount, totalByteLength, root });
}

/** Binary source-blob preimage, including its domain and length. */
export function encodeProjectSourceBlob(bytes: Uint8Array): Uint8Array {
  const owned = validateSourceBytes(bytes, "source blob");
  return concat([encodeString(SOURCE_BLOB_DOMAIN), uvarint(owned.byteLength), owned]);
}

export function decodeProjectSourceBlob(encoded: Uint8Array): Uint8Array {
  const reader = new Reader(
    ownBytes(encoded, "encoded source blob", TREE_LIMITS.maxBlobBytes + 128),
  );
  if (reader.readString("domain") !== SOURCE_BLOB_DOMAIN) {
    fail("malformed-input", "unsupported source blob domain");
  }
  const length = reader.readUvarint("source blob.byteLength", TREE_LIMITS.maxBlobBytes);
  const bytes = reader.readBytes(length, "source blob");
  validateSourceBytes(bytes, "source blob");
  reader.finish("source blob");
  const result = new Uint8Array(bytes);
  if (!equalBytes(encodeProjectSourceBlob(result), encoded))
    fail("noncanonical", "source blob does not re-encode");
  return result;
}

export async function projectSourceContentId(bytes: Uint8Array): Promise<ProjectSourceContentId> {
  return `src1_${await hashContentBytes(encodeProjectSourceBlob(bytes))}` as ProjectSourceContentId;
}

function leafPayload(value: unknown): Omit<ProjectSourceFileRefV1, "path"> & { path: string } {
  if (!isRecord(value)) fail("malformed-input", "leaf must be an object");
  const path = validatePath(value.path, validateKind(value.kind));
  const kind = validateKind(value.kind);
  const contentId = validateContentId(value.contentId);
  const byteLength = safeInteger(value.byteLength, "leaf.byteLength");
  if (byteLength > maxBytesOf(kind)) fail("resource-limit", "leaf bytes exceed limit");
  if (Object.hasOwn(value, "nodeKind") && value.nodeKind !== "leaf") {
    fail("integrity", "leaf node kind is invalid");
  }
  if (Object.hasOwn(value, "fileCount") && value.fileCount !== 1) {
    fail("integrity", "leaf file count must be one");
  }
  if (Object.hasOwn(value, "subtreeByteLength") && value.subtreeByteLength !== byteLength) {
    fail("integrity", "leaf byte total does not match its byte length");
  }
  return Object.freeze({ path, kind, contentId, byteLength });
}

function encodeLeafPayload(value: ProjectSourceFileRefV1): Uint8Array {
  const leaf = leafPayload(value);
  return concat([
    domainRevision(LEAF_DOMAIN),
    encodeString(leaf.path, LIMITS.maxPathUtf8Bytes),
    uvarint(sourceKindTag(leaf.kind)),
    encodeString(leaf.contentId),
    uvarint(leaf.byteLength),
  ]);
}

/** Binary preimage of one authenticated source-tree leaf. */
export function encodeProjectSourceTreeLeaf(
  value: ProjectSourceTreeLeafV1 | ProjectSourceFileRefV1,
): Uint8Array {
  return encodeLeafPayload(value);
}

export interface ProjectSourceTreeLeafPayloadV1 extends ProjectSourceFileRefV1 {
  readonly revision: 1;
}

export function decodeProjectSourceTreeLeaf(encoded: Uint8Array): ProjectSourceTreeLeafPayloadV1 {
  const reader = new Reader(ownBytes(encoded, "encoded source-tree leaf", LIMITS.maxManifestBytes));
  requireDomain(reader, LEAF_DOMAIN);
  const path = reader.readString("leaf.path", LIMITS.maxPathUtf8Bytes);
  const kind = sourceKindFromTag(reader.readUvarint("leaf.kind", 2), "leaf.kind");
  validatePath(path, kind);
  const contentId = validateContentId(reader.readString("leaf.contentId"));
  const byteLength = reader.readUvarint("leaf.byteLength", maxBytesOf(kind));
  reader.finish("source-tree leaf");
  const result = Object.freeze({ revision: 1 as const, path, kind, contentId, byteLength });
  if (!equalBytes(encodeLeafPayload(result), encoded))
    fail("noncanonical", "source-tree leaf does not re-encode");
  return result;
}

export async function projectSourceLeafId(
  value: ProjectSourceTreeLeafV1 | ProjectSourceFileRefV1,
): Promise<ProjectSourceLeafId> {
  return `sml1_${await hashContentBytes(encodeLeafPayload(value))}` as ProjectSourceLeafId;
}

function childPayload(value: unknown): ProjectSourceTreeChildV1 {
  if (!isRecord(value)) fail("malformed-input", "tree child must be an object");
  exactKeys(
    value,
    ["segment", "nodeKind", "childId", "subtreeFileCount", "subtreeByteLength"],
    [],
    "tree child",
  );
  const segment = ownString(value.segment, "child.segment");
  if (
    segment.length === 0 ||
    segment === "." ||
    segment === ".." ||
    segment.includes("/") ||
    segment.includes("\\") ||
    segment.includes("\u0000")
  ) {
    fail("invalid-path", `invalid child segment ${JSON.stringify(segment)}`);
  }
  const segmentBytes = encoder.encode(segment);
  if (segmentBytes.byteLength > LIMITS.maxPathUtf8Bytes)
    fail("resource-limit", "child segment exceeds path limit");
  const nodeKind = nodeKindFromTag(nodeKindTag(value.nodeKind), "child.nodeKind");
  const childId =
    nodeKind === "leaf"
      ? validateLeafId(value.childId, "child.childId")
      : validateBranchId(value.childId, "child.childId");
  const subtreeFileCount = safeInteger(value.subtreeFileCount, "child.subtreeFileCount");
  const subtreeByteLength = safeInteger(value.subtreeByteLength, "child.subtreeByteLength");
  if (subtreeFileCount === 0 || subtreeFileCount > TREE_LIMITS.maxFiles)
    fail("resource-limit", "child file count is outside limit");
  if (subtreeByteLength > TREE_LIMITS.maxAggregateBytes)
    fail("resource-limit", "child bytes exceed limit");
  if (nodeKind === "leaf" && subtreeFileCount !== 1)
    fail("integrity", "leaf child must have file count one");
  return Object.freeze({ segment, nodeKind, childId, subtreeFileCount, subtreeByteLength });
}

/**
 * Child lists this module validated, with their branch and root encodings once computed. Each is a
 * frozen array of frozen rows with primitive fields, so neither it nor its encoding can change.
 */
const CANONICAL_CHILDREN = new WeakMap<
  readonly ProjectSourceTreeChildV1[],
  Map<string, Uint8Array>
>();

function childrenPayload(value: unknown): readonly ProjectSourceTreeChildV1[] {
  if (Array.isArray(value) && CANONICAL_CHILDREN.has(value)) return value;
  if (!Array.isArray(value)) fail("malformed-input", "tree children must be an array");
  const children: ProjectSourceTreeChildV1[] = [];
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) fail("malformed-input", `tree child ${index} is missing`);
    children.push(childPayload(value[index]));
  }
  if (children.length === 0) fail("noncanonical", "empty branch is not canonical");
  requireCanonicalOrder(children, (child) => child.segment, "tree children");
  let fileCount = 0;
  let byteLength = 0;
  for (const child of children) {
    fileCount += child.subtreeFileCount;
    byteLength += child.subtreeByteLength;
    if (fileCount > TREE_LIMITS.maxFiles || byteLength > TREE_LIMITS.maxAggregateBytes) {
      fail("resource-limit", "tree branch totals exceed source limits");
    }
  }
  const canonical = freezeArray(children);
  CANONICAL_CHILDREN.set(canonical, new Map());
  return canonical;
}

function treeBranchPayload(value: unknown): readonly ProjectSourceTreeChildV1[] {
  if (!isRecord(value)) fail("malformed-input", "tree branch must be an object");
  const children = childrenPayload(value.children);
  let fileCount = 0;
  let byteLength = 0;
  for (const child of children) {
    fileCount += child.subtreeFileCount;
    byteLength += child.subtreeByteLength;
  }
  if (Object.hasOwn(value, "isRoot") && typeof value.isRoot !== "boolean") {
    fail("malformed-input", "branch.isRoot must be boolean");
  }
  if (
    Object.hasOwn(value, "fileCount") &&
    safeInteger(value.fileCount, "branch.fileCount") !== fileCount
  ) {
    fail("integrity", "branch file count does not match its children");
  }
  if (
    Object.hasOwn(value, "byteLength") &&
    safeInteger(value.byteLength, "branch.byteLength") !== byteLength
  ) {
    fail("integrity", "branch byte total does not match its children");
  }
  return children;
}

function branchChildren(value: unknown): readonly ProjectSourceTreeChildV1[] {
  if (Array.isArray(value)) return value;
  return treeBranchPayload(value);
}

function encodeBranchPayload(
  children: readonly ProjectSourceTreeChildV1[],
  domain: string,
): Uint8Array {
  const canonical = childrenPayload(children);
  const encodings = CANONICAL_CHILDREN.get(canonical)!;
  let bytes = encodings.get(domain);
  if (bytes === undefined) {
    // One buffer, a row per child: segment and id as length-prefixed UTF-8, the node kind tag and
    // both counts as uvarints. The rows are canonical (validated segments, ids and counts).
    const head = domainRevision(domain);
    let size = head.byteLength + uvarintByteLength(canonical.length);
    for (const child of canonical)
      size +=
        textByteLength(child.segment) +
        uvarintByteLength(nodeKindTag(child.nodeKind)) +
        textByteLength(child.childId) +
        uvarintByteLength(child.subtreeFileCount) +
        uvarintByteLength(child.subtreeByteLength);
    bytes = new Uint8Array(size);
    bytes.set(head);
    let offset = writeUvarint(bytes, head.byteLength, canonical.length);
    for (const child of canonical) {
      offset = writeText(bytes, offset, child.segment);
      offset = writeUvarint(bytes, offset, nodeKindTag(child.nodeKind));
      offset = writeText(bytes, offset, child.childId);
      offset = writeUvarint(bytes, offset, child.subtreeFileCount);
      offset = writeUvarint(bytes, offset, child.subtreeByteLength);
    }
    encodings.set(domain, bytes);
  }
  // Shared: internal callers only read it; the exported encoders copy it.
  return bytes;
}

function decodeChildren(reader: Reader, at: string): readonly ProjectSourceTreeChildV1[] {
  const count = reader.readUvarint(`${at}.count`, TREE_LIMITS.maxFiles);
  if (count === 0) fail("noncanonical", `${at} cannot be empty`);
  const children: ProjectSourceTreeChildV1[] = [];
  for (let index = 0; index < count; index += 1) {
    const segment = reader.readString(`${at}[${index}].segment`, LIMITS.maxPathUtf8Bytes);
    const nodeKind = nodeKindFromTag(
      reader.readUvarint(`${at}[${index}].nodeKind`, 1),
      `${at}[${index}].nodeKind`,
    );
    const childId =
      nodeKind === "leaf"
        ? validateLeafId(reader.readString(`${at}[${index}].childId`), `${at}[${index}].childId`)
        : validateBranchId(reader.readString(`${at}[${index}].childId`), `${at}[${index}].childId`);
    const subtreeFileCount = reader.readUvarint(
      `${at}[${index}].subtreeFileCount`,
      TREE_LIMITS.maxFiles,
    );
    const subtreeByteLength = reader.readUvarint(
      `${at}[${index}].subtreeByteLength`,
      TREE_LIMITS.maxAggregateBytes,
    );
    children.push(
      childPayload({ segment, nodeKind, childId, subtreeFileCount, subtreeByteLength }),
    );
  }
  return childrenPayload(children);
}

/** Binary preimage of a non-root source-tree branch. */
export function encodeProjectSourceTreeBranch(
  value: ProjectSourceTreeBranchV1 | readonly ProjectSourceTreeChildV1[],
): Uint8Array {
  const children = branchChildren(value);
  return encodeBranchPayload(children, BRANCH_DOMAIN).slice();
}

/** Binary preimage of the authenticated source-tree root branch. */
export function encodeProjectSourceTreeRoot(
  value: ProjectSourceTreeBranchV1 | readonly ProjectSourceTreeChildV1[],
): Uint8Array {
  const children = branchChildren(value);
  return encodeBranchPayload(children, ROOT_DOMAIN).slice();
}

export interface ProjectSourceTreeBranchPayloadV1 {
  readonly revision: 1;
  readonly children: readonly ProjectSourceTreeChildV1[];
}

export function decodeProjectSourceTreeBranch(
  encoded: Uint8Array,
): ProjectSourceTreeBranchPayloadV1 {
  const reader = new Reader(
    ownBytes(encoded, "encoded source-tree branch", LIMITS.maxManifestBytes),
  );
  requireDomain(reader, BRANCH_DOMAIN);
  const children = decodeChildren(reader, "branch.children");
  reader.finish("source-tree branch");
  const result = Object.freeze({ revision: 1 as const, children });
  if (!equalBytes(encodeBranchPayload(children, BRANCH_DOMAIN), encoded))
    fail("noncanonical", "source-tree branch does not re-encode");
  return result;
}

export function decodeProjectSourceTreeRoot(encoded: Uint8Array): ProjectSourceTreeBranchPayloadV1 {
  const reader = new Reader(ownBytes(encoded, "encoded source-tree root", LIMITS.maxManifestBytes));
  requireDomain(reader, ROOT_DOMAIN);
  const children = decodeChildren(reader, "root.children");
  reader.finish("source-tree root");
  const result = Object.freeze({ revision: 1 as const, children });
  if (!equalBytes(encodeBranchPayload(children, ROOT_DOMAIN), encoded))
    fail("noncanonical", "source-tree root does not re-encode");
  return result;
}

export async function projectSourceBranchId(
  children: readonly ProjectSourceTreeChildV1[],
): Promise<ProjectSourceBranchId> {
  return `smb1_${await hashContentBytes(encodeBranchPayload(children, BRANCH_DOMAIN))}` as ProjectSourceBranchId;
}

export async function projectSourceRootId(
  children: readonly ProjectSourceTreeChildV1[],
): Promise<ProjectSourceRootId> {
  return `smr1_${await hashContentBytes(encodeBranchPayload(children, ROOT_DOMAIN))}` as ProjectSourceRootId;
}

/** Binary manifest preimage; the manifest id itself is intentionally excluded. */
export function encodeProjectSourceManifest(
  value: ProjectSourceManifestPayloadV1 | ProjectSourceManifestV1,
): Uint8Array {
  const manifest = manifestPayload(value);
  const encoded = concat([
    encodeString(MANIFEST_DOMAIN),
    uvarint(manifest.revision),
    uvarint(manifest.fileCount),
    uvarint(manifest.totalByteLength),
    encodeString(manifest.root ?? ""),
  ]);
  if (encoded.byteLength > LIMITS.maxManifestBytes)
    fail("resource-limit", "manifest encoding exceeds limit");
  return encoded;
}

export interface ProjectSourceManifestPayloadV1 {
  readonly revision: 1;
  readonly fileCount: number;
  readonly totalByteLength: number;
  readonly root: ProjectSourceRootId | null;
}

export function decodeProjectSourceManifest(encoded: Uint8Array): ProjectSourceManifestPayloadV1 {
  const reader = new Reader(ownBytes(encoded, "encoded source manifest", LIMITS.maxManifestBytes));
  if (reader.readString("domain") !== MANIFEST_DOMAIN)
    fail("malformed-input", "unsupported source manifest domain");
  const revision = reader.readUvarint("manifest.revision", 1);
  if (revision !== 1) fail("malformed-input", "manifest revision must be 1");
  const fileCount = reader.readUvarint("manifest.fileCount", TREE_LIMITS.maxFiles);
  const totalByteLength = reader.readUvarint(
    "manifest.totalByteLength",
    TREE_LIMITS.maxAggregateBytes,
  );
  const rootText = reader.readString("manifest.root", 128);
  const root = rootText === "" ? null : validateRootId(rootText, "manifest.root");
  reader.finish("source manifest");
  const result = manifestPayload({ revision: 1, fileCount, totalByteLength, root });
  if (!equalBytes(encodeProjectSourceManifest(result), encoded))
    fail("noncanonical", "source manifest does not re-encode");
  return result;
}

export async function projectSourceManifestId(
  value: ProjectSourceManifestPayloadV1 | ProjectSourceManifestV1,
): Promise<ProjectSourceManifestId> {
  return `sm1_${await hashContentBytes(encodeProjectSourceManifest(value))}` as ProjectSourceManifestId;
}

function completeSourceFile(
  value: unknown,
  index: number,
): CompleteCanonicalProjectSourceV1["files"][number] {
  const at = `source.files[${index}]`;
  if (!isRecord(value)) fail("malformed-input", `${at} must be an object`);
  exactKeys(value, ["path", "kind", "bytes"], [], at);
  const kind = validateAuthoredKind(value.kind, `${at}.kind`);
  const path = validatePath(value.path, kind);
  const bytes = validateSourceBytes(
    ownBytes(value.bytes, `${at}.bytes`, maxBytesOf(kind)),
    `${at}.bytes`,
    kind,
  );
  return Object.freeze({ path, kind, bytes });
}

function completeDependencyFile(value: unknown, index: number): ProjectDependencyFileV1 {
  const at = `source.dependencies[${index}]`;
  if (!isRecord(value)) fail("malformed-input", `${at} must be an object`);
  exactKeys(value, ["path", "kind", "bytes"], [], at);
  if (value.kind !== "dependency") fail("invalid-kind", `${at}.kind must be dependency`);
  const path = validatePath(value.path, "dependency");
  const bytes = validateSourceBytes(
    ownBytes(value.bytes, `${at}.bytes`, DEPENDENCY_LIMITS.maxFileBytes),
    `${at}.bytes`,
    "dependency",
  );
  return Object.freeze({ path, kind: "dependency" as const, bytes });
}

function admitPopulation<T extends { readonly path: string; readonly bytes: Uint8Array }>(
  rows: readonly T[],
  at: string,
  maxAggregate: number,
): readonly T[] {
  const sorted = [...rows].sort((left, right) => sortPathCompare(left.path, right.path));
  requireCanonicalOrder(sorted, (file) => file.path, at);
  let total = 0;
  for (const file of sorted) {
    total += file.bytes.byteLength;
    if (total > maxAggregate) fail("resource-limit", `${at} aggregate bytes exceed limit`);
  }
  return freezeArray(sorted.map((file) => freezeBytesField(file)));
}

/** Own and canonicalize the complete opening input. */
export function admitCompleteCanonicalProjectSource(
  value: unknown,
): CompleteCanonicalProjectSourceV1 {
  if (!isRecord(value)) fail("malformed-input", "complete source must be an object");
  exactKeys(value, ["revision", "files"], ["dependencies"], "source");
  if (value.revision !== 1) fail("malformed-input", "source revision must be 1");
  if (!Array.isArray(value.files)) fail("malformed-input", "source.files must be an array");
  if (value.files.length > LIMITS.maxFiles)
    fail("resource-limit", "source file count exceeds limit");
  const dependencyRows = value.dependencies ?? [];
  if (!Array.isArray(dependencyRows))
    fail("malformed-input", "source.dependencies must be an array");
  if (dependencyRows.length > DEPENDENCY_LIMITS.maxFiles)
    fail("resource-limit", "dependency file count exceeds limit");
  const files = admitPopulation(
    value.files.map((file, index) => completeSourceFile(file, index)),
    "source.files",
    LIMITS.maxAggregateSourceBytes,
  );
  const dependencies = admitPopulation(
    dependencyRows.map((file, index) => completeDependencyFile(file, index)),
    "source.dependencies",
    DEPENDENCY_LIMITS.maxAggregateBytes,
  );
  return Object.freeze({ revision: 1 as const, files, dependencies });
}

/** Optional complete-input codec used by fixtures; ids are never carried in this value. */
export function encodeCompleteCanonicalProjectSource(
  value: CompleteCanonicalProjectSourceV1,
): Uint8Array {
  const source = admitCompleteCanonicalProjectSource(value);
  const dependencies = source.dependencies ?? [];
  // The dependency section is present only when non-empty, so a source without dependency
  // files keeps one encoding.
  return concat([
    encodeString(COMPLETE_SOURCE_DOMAIN),
    uvarint(source.revision),
    uvarint(source.files.length),
    ...source.files.flatMap((file) => [
      encodeString(file.path, LIMITS.maxPathUtf8Bytes),
      uvarint(sourceKindTag(file.kind)),
      encodeBytes(file.bytes),
    ]),
    ...(dependencies.length === 0
      ? []
      : [
          uvarint(dependencies.length),
          ...dependencies.flatMap((file) => [
            encodeString(file.path, LIMITS.maxPathUtf8Bytes),
            encodeBytes(file.bytes),
          ]),
        ]),
  ]);
}

export function decodeCompleteCanonicalProjectSource(
  encoded: Uint8Array,
): CompleteCanonicalProjectSourceV1 {
  const reader = new Reader(ownBytes(encoded, "encoded complete source", Number.MAX_SAFE_INTEGER));
  if (reader.readString("domain") !== COMPLETE_SOURCE_DOMAIN) {
    fail("malformed-input", "unsupported complete source domain");
  }
  const revision = reader.readUvarint("source.revision", 1);
  if (revision !== 1) fail("malformed-input", "source revision must be 1");
  const count = reader.readUvarint("source.files.count", LIMITS.maxFiles);
  const files: Array<{ path: string; kind: AuthoredProjectSourceKind; bytes: Uint8Array }> = [];
  for (let index = 0; index < count; index += 1) {
    const path = reader.readString(`source.files[${index}].path`, LIMITS.maxPathUtf8Bytes);
    const kind = validateAuthoredKind(
      sourceKindFromTag(
        reader.readUvarint(`source.files[${index}].kind`, 1),
        `source.files[${index}].kind`,
      ),
      `source.files[${index}].kind`,
    );
    validatePath(path, kind);
    const bytes = validateSourceBytes(
      reader.readBytes(
        reader.readUvarint(`source.files[${index}].bytes.length`, LIMITS.maxSourceBlobBytes),
        `source.files[${index}].bytes`,
      ),
      `source.files[${index}].bytes`,
      kind,
    );
    files.push({ path, kind, bytes });
  }
  const dependencies: ProjectDependencyFileV1[] = [];
  if (reader.remaining() > 0) {
    const dependencyCount = reader.readUvarint(
      "source.dependencies.count",
      DEPENDENCY_LIMITS.maxFiles,
    );
    if (dependencyCount === 0) fail("noncanonical", "an empty dependency section is not canonical");
    for (let index = 0; index < dependencyCount; index += 1) {
      const path = validatePath(
        reader.readString(`source.dependencies[${index}].path`, LIMITS.maxPathUtf8Bytes),
        "dependency",
      );
      const length = reader.readUvarint(
        `source.dependencies[${index}].bytes.length`,
        DEPENDENCY_LIMITS.maxFileBytes,
      );
      const bytes = validateSourceBytes(
        reader.readBytes(length, `source.dependencies[${index}].bytes`),
        `source.dependencies[${index}].bytes`,
        "dependency",
      );
      dependencies.push({ path, kind: "dependency", bytes });
    }
  }
  reader.finish("complete source");
  const result = admitCompleteCanonicalProjectSource({ revision: 1, files, dependencies });
  if (!equalBytes(encodeCompleteCanonicalProjectSource(result), encoded))
    fail("noncanonical", "complete source does not re-encode");
  return result;
}

function deltaBefore(value: unknown, at: string): Omit<ProjectSourceFileRefV1, "path"> | null {
  if (value === null) return null;
  if (!isRecord(value)) fail("malformed-input", `${at} must be null or an object`);
  exactKeys(value, ["kind", "contentId", "byteLength"], [], at);
  const kind = validateKind(value.kind, `${at}.kind`);
  const contentId = validateContentId(value.contentId, `${at}.contentId`);
  const byteLength = safeInteger(value.byteLength, `${at}.byteLength`);
  if (byteLength > maxBytesOf(kind)) fail("resource-limit", `${at}.byteLength exceeds limit`);
  return Object.freeze({ kind, contentId, byteLength });
}

function deltaAfter(
  value: unknown,
  path: string,
  at: string,
): CanonicalProjectSourceMutationV1["after"] {
  if (value === null) return null;
  if (!isRecord(value)) fail("malformed-input", `${at} must be null or an object`);
  exactKeys(value, ["kind", "bytes"], [], at);
  const kind = validateKind(value.kind, `${at}.kind`);
  validatePath(path, kind);
  const bytes = validateSourceBytes(
    ownBytes(value.bytes, `${at}.bytes`, maxBytesOf(kind)),
    `${at}.bytes`,
    kind,
  );
  return freezeBytesField({ kind, bytes });
}

/** Own a canonical, path-sorted source delta; rows are never silently reordered. */
/** Deltas this module admitted; each is deeply immutable, so admission and encoding are reused. */
const ownedSourceDeltas = new WeakSet<object>();
const ownedSourceDeltaBytes = new WeakMap<object, Uint8Array>();

export function admitCanonicalProjectSourceDelta(value: unknown): CanonicalProjectSourceDeltaV1 {
  if (isRecord(value) && ownedSourceDeltas.has(value))
    return value as unknown as CanonicalProjectSourceDeltaV1;
  if (!isRecord(value)) fail("malformed-input", "source delta must be an object");
  exactKeys(value, ["revision", "fromSourceManifestId", "mutations"], [], "source delta");
  if (value.revision !== 1) fail("malformed-input", "source delta revision must be 1");
  const fromSourceManifestId = validateManifestId(
    value.fromSourceManifestId,
    "source delta.fromSourceManifestId",
  );
  if (!Array.isArray(value.mutations))
    fail("malformed-input", "source delta.mutations must be an array");
  if (value.mutations.length > TREE_LIMITS.maxDeltaRows)
    fail("resource-limit", "source delta row count exceeds limit");
  const mutations = value.mutations.map((raw, index) => {
    const at = `source delta.mutations[${index}]`;
    if (!isRecord(raw)) fail("malformed-input", `${at} must be an object`);
    exactKeys(raw, ["path", "before", "after"], [], at);
    const path = validatePath(raw.path);
    return Object.freeze({
      path,
      before: deltaBefore(raw.before, `${at}.before`),
      after: deltaAfter(raw.after, path, `${at}.after`),
    });
  });
  requireCanonicalOrder(mutations, (mutation) => mutation.path, "source delta.mutations");
  const delta = Object.freeze({
    revision: 1 as const,
    fromSourceManifestId,
    mutations: freezeArray(mutations),
  });
  ownedSourceDeltas.add(delta);
  return delta;
}

function encodeDeltaBefore(value: Omit<ProjectSourceFileRefV1, "path"> | null): Uint8Array {
  if (value === null) return Uint8Array.of(0);
  const kind = validateKind(value.kind);
  return concat([
    Uint8Array.of(1),
    uvarint(sourceKindTag(kind)),
    encodeString(validateContentId(value.contentId)),
    uvarint(safeInteger(value.byteLength, "before.byteLength")),
  ]);
}

function encodeDeltaAfter(
  value: CanonicalProjectSourceMutationV1["after"],
  path: string,
): Uint8Array {
  if (value === null) return Uint8Array.of(0);
  const kind = validateKind(value.kind);
  validatePath(path, kind);
  return concat([Uint8Array.of(1), uvarint(sourceKindTag(kind)), encodeBytes(value.bytes)]);
}

/** Binary preimage of the non-durable successor source delta. */
export function encodeCanonicalProjectSourceDelta(
  value: CanonicalProjectSourceDeltaV1,
): Uint8Array {
  const delta = admitCanonicalProjectSourceDelta(value);
  let bytes = ownedSourceDeltaBytes.get(delta);
  if (bytes === undefined) {
    bytes = concat([
      domainRevision(DELTA_DOMAIN),
      encodeString(delta.fromSourceManifestId),
      uvarint(delta.mutations.length),
      ...delta.mutations.flatMap((mutation) => [
        encodeString(mutation.path, LIMITS.maxPathUtf8Bytes),
        encodeDeltaBefore(mutation.before),
        encodeDeltaAfter(mutation.after, mutation.path),
      ]),
    ]);
    ownedSourceDeltaBytes.set(delta, bytes);
  }
  return new Uint8Array(bytes);
}

export function decodeCanonicalProjectSourceDelta(
  encoded: Uint8Array,
): CanonicalProjectSourceDeltaV1 {
  const reader = new Reader(ownBytes(encoded, "encoded source delta", Number.MAX_SAFE_INTEGER));
  requireDomain(reader, DELTA_DOMAIN);
  const fromSourceManifestId = validateManifestId(reader.readString("delta.fromSourceManifestId"));
  const count = reader.readUvarint("delta.mutations.count", TREE_LIMITS.maxDeltaRows);
  const mutations: CanonicalProjectSourceMutationV1[] = [];
  for (let index = 0; index < count; index += 1) {
    const path = validatePath(
      reader.readString(`delta.mutations[${index}].path`, LIMITS.maxPathUtf8Bytes),
    );
    const beforeTag = reader.readByte(`delta.mutations[${index}].before.tag`);
    let before: Omit<ProjectSourceFileRefV1, "path"> | null;
    if (beforeTag === 0) before = null;
    else if (beforeTag === 1) {
      const kind = sourceKindFromTag(
        reader.readUvarint(`delta.mutations[${index}].before.kind`, 2),
        "delta.before.kind",
      );
      const contentId = validateContentId(
        reader.readString(`delta.mutations[${index}].before.contentId`),
      );
      const byteLength = reader.readUvarint(
        `delta.mutations[${index}].before.byteLength`,
        maxBytesOf(kind),
      );
      before = Object.freeze({ kind, contentId, byteLength });
    } else fail("malformed-input", `delta before tag ${beforeTag} is invalid`);
    const afterTag = reader.readByte(`delta.mutations[${index}].after.tag`);
    let after: CanonicalProjectSourceMutationV1["after"];
    if (afterTag === 0) after = null;
    else if (afterTag === 1) {
      const kind = sourceKindFromTag(
        reader.readUvarint(`delta.mutations[${index}].after.kind`, 2),
        "delta.after.kind",
      );
      const length = reader.readUvarint(
        `delta.mutations[${index}].after.bytes.length`,
        maxBytesOf(kind),
      );
      const bytes = validateSourceBytes(
        reader.readBytes(length, `delta.mutations[${index}].after.bytes`),
        `delta.mutations[${index}].after.bytes`,
        kind,
      );
      validatePath(path, kind);
      after = freezeBytesField({ kind, bytes });
    } else fail("malformed-input", `delta after tag ${afterTag} is invalid`);
    mutations.push(Object.freeze({ path, before, after }));
  }
  reader.finish("source delta");
  const result = admitCanonicalProjectSourceDelta({ revision: 1, fromSourceManifestId, mutations });
  if (!equalBytes(encodeCanonicalProjectSourceDelta(result), encoded))
    fail("noncanonical", "source delta does not re-encode");
  return result;
}

function refOfLeaf(leaf: InternalLeaf): ProjectSourceFileRefV1 {
  return Object.freeze({
    path: leaf.path,
    kind: leaf.kind,
    contentId: leaf.contentId,
    byteLength: leaf.byteLength,
  });
}

interface InternalLeaf {
  readonly nodeKind: "leaf";
  readonly id: ProjectSourceLeafId;
  readonly path: string;
  readonly kind: ProjectSourceKind;
  readonly contentId: ProjectSourceContentId;
  readonly byteLength: number;
}

interface InternalBranch {
  readonly nodeKind: "branch";
  readonly id: ProjectSourceBranchId | ProjectSourceRootId;
  readonly isRoot: boolean;
  readonly children: readonly ProjectSourceTreeChildV1[];
  readonly fileCount: number;
  readonly byteLength: number;
}

type InternalNode = InternalLeaf | InternalBranch;

/** One row of either population: an authored source file or a dependency file. */
type SourceRow = CompleteCanonicalProjectSourceV1["files"][number] | ProjectDependencyFileV1;

interface InternalSourceFile {
  readonly ref: ProjectSourceFileRefV1;
  readonly source: SourceRow;
}

/** Rows by key; `local` answers before `parent`, and a `null` row is removed. */
interface PersistentStore<V> {
  readonly parent: PersistentStore<V> | null;
  readonly local: ReadonlyMap<string, V | null>;
}
type PersistentNodeStore = PersistentStore<InternalNode>;
type PersistentFileStore = PersistentStore<InternalSourceFile>;

interface PersistentSourceBlobIndex {
  readonly parent: PersistentSourceBlobIndex | null;
  readonly local: ReadonlySet<ProjectSourceContentId>;
}

interface SourceState {
  readonly root: InternalBranch | null;
  readonly nodes: PersistentNodeStore;
  readonly files: PersistentFileStore;
  readonly source: CompleteCanonicalProjectSourceV1;
  readonly blobs: PersistentSourceBlobIndex;
}

const stateByTree = new WeakMap<object, SourceState>();

const SOURCE_STORE_LAYER_LIMIT = 16;
/** How many layers a store or blob index stacks over its root. */
const sourceStoreLayers = new WeakMap<object, number>();

/**
 * `local` over `parent`. A lookup of an untouched row asks every layer above the row's own, so a
 * lineage of successors is copied into one root store every `SOURCE_STORE_LAYER_LIMIT` layers. The
 * copy drops removed rows: a root store answers a missing row as it answers a removed one.
 */
function layeredSourceStore<V>(
  parent: PersistentStore<V>,
  local: ReadonlyMap<string, V | null>,
): PersistentStore<V> {
  const layers = (sourceStoreLayers.get(parent) ?? 0) + 1;
  if (layers < SOURCE_STORE_LAYER_LIMIT) {
    const store = { parent, local };
    sourceStoreLayers.set(store, layers);
    return store;
  }
  const lineage: ReadonlyMap<string, V | null>[] = [local];
  for (let store: PersistentStore<V> | null = parent; store !== null; store = store.parent)
    lineage.push(store.local);
  const rows = new Map<string, V | null>();
  for (const layer of lineage.reverse()) for (const [key, row] of layer) rows.set(key, row);
  for (const [key, row] of rows) if (row === null) rows.delete(key);
  return { parent: null, local: rows };
}

/** `local` over `parent`, copied into one root index on the same interval as the stores. */
function layeredSourceBlobIndex(
  parent: PersistentSourceBlobIndex,
  local: ReadonlySet<ProjectSourceContentId>,
): PersistentSourceBlobIndex {
  const layers = (sourceStoreLayers.get(parent) ?? 0) + 1;
  if (layers < SOURCE_STORE_LAYER_LIMIT) {
    const index = { parent, local };
    sourceStoreLayers.set(index, layers);
    return index;
  }
  const ids = new Set(local);
  for (let index: PersistentSourceBlobIndex | null = parent; index !== null; index = index.parent) {
    for (const id of index.local) ids.add(id);
  }
  return { parent: null, local: ids };
}

function nodeStoreGet(
  store: PersistentNodeStore,
  id: string,
  observe?: ProjectSourceOperationObserverV1,
): InternalNode | undefined {
  observe?.({ kind: "source-manifest-node-read", nodeId: id });
  if (store.local.has(id)) return store.local.get(id) ?? undefined;
  return store.parent === null ? undefined : nodeStoreGet(store.parent, id);
}

function fileStoreGet(store: PersistentFileStore, path: string): InternalSourceFile | undefined {
  sourceViewObserver?.({ kind: "source-view-row-read", path });
  const local = store.local.get(path);
  if (local !== undefined) return local ?? undefined;
  return store.parent === null ? undefined : fileStoreGet(store.parent, path);
}

function blobIndexHas(store: PersistentSourceBlobIndex, id: ProjectSourceContentId): boolean {
  return store.local.has(id) || (store.parent !== null && blobIndexHas(store.parent, id));
}

interface MutableBranch {
  readonly children: Map<string, MutableBranch | MutableLeaf>;
}

interface MutableLeaf {
  readonly file: InternalSourceFile;
}

function mutableBranch(): MutableBranch {
  return { children: new Map() };
}

/**
 * Frozen nodes whose id this process computed from their content or verified against it. Nodes
 * of a tree that came from elsewhere enter unverified, and a proof read verifies them once.
 */
const VERIFIED_NODES = new WeakSet<InternalNode>();

function verifiedNode<T extends InternalNode>(node: T): T {
  VERIFIED_NODES.add(node);
  return node;
}

async function makeLeaf(file: InternalSourceFile, generated: Set<string>): Promise<InternalLeaf> {
  const id = await projectSourceLeafId(file.ref);
  generated.add(id);
  return verifiedNode(
    Object.freeze({
      nodeKind: "leaf" as const,
      id,
      path: file.ref.path,
      kind: file.ref.kind,
      contentId: file.ref.contentId,
      byteLength: file.ref.byteLength,
    }),
  );
}

async function materializeMutable(
  branch: MutableBranch,
  isRoot: boolean,
  nodes: Map<string, InternalNode>,
  generated: Set<string>,
  observe?: ProjectSourceOperationObserverV1,
): Promise<InternalBranch> {
  if (branch.children.size === 0) fail("integrity", "empty branch is not canonical");
  const rows: ProjectSourceTreeChildV1[] = [];
  let fileCount = 0;
  let byteLength = 0;
  const segments = observeProjectSourceViewV1(observe, () =>
    [...branch.children.keys()].sort(sortPathCompare),
  );
  for (const segment of segments) {
    const child = branch.children.get(segment)!;
    const node: InternalNode =
      "file" in child
        ? await makeLeaf(child.file, generated)
        : await materializeMutable(child, false, nodes, generated, observe);
    nodes.set(node.id, node);
    const count = node.nodeKind === "leaf" ? 1 : node.fileCount;
    const bytes = node.nodeKind === "leaf" ? node.byteLength : node.byteLength;
    rows.push(
      Object.freeze({
        segment,
        nodeKind: node.nodeKind,
        childId: node.id as ProjectSourceLeafId | ProjectSourceBranchId,
        subtreeFileCount: count,
        subtreeByteLength: bytes,
      }),
    );
    fileCount += count;
    byteLength += bytes;
  }
  if (fileCount > TREE_LIMITS.maxFiles || byteLength > TREE_LIMITS.maxAggregateBytes)
    fail("resource-limit", "tree aggregate exceeds limit");
  const children = observeProjectSourceViewV1(observe, () => childrenPayload(rows));
  const id = await observeProjectSourceViewV1(observe, () =>
    isRoot ? projectSourceRootId(children) : projectSourceBranchId(children),
  );
  generated.add(id);
  const result: InternalBranch = verifiedNode(
    Object.freeze({
      nodeKind: "branch" as const,
      id,
      isRoot,
      children,
      fileCount,
      byteLength,
    }),
  );
  nodes.set(id, result);
  observeProjectSourceViewV1(observe, () => sourceChildRanks(result));
  return result;
}

function sourceRows(source: CompleteCanonicalProjectSourceV1): readonly SourceRow[] {
  const dependencies = source.dependencies ?? [];
  return dependencies.length === 0 ? source.files : [...source.files, ...dependencies];
}

function sourceFilesMap(source: CompleteCanonicalProjectSourceV1): Map<string, InternalSourceFile> {
  const files = new Map<string, InternalSourceFile>();
  for (const file of sourceRows(source)) {
    const ref = Object.freeze({
      path: file.path,
      kind: file.kind,
      contentId: "" as ProjectSourceContentId,
      byteLength: file.bytes.byteLength,
    });
    files.set(file.path, { ref, source: file });
  }
  return files;
}

async function buildState(
  source: CompleteCanonicalProjectSourceV1,
  observe?: ProjectSourceOperationObserverV1,
): Promise<{ tree: ProjectSourceTreeV1; state: SourceState }> {
  const files = sourceFilesMap(source);
  const blobIds = new Set<ProjectSourceContentId>();
  for (const [path, file] of files) {
    observe?.({ kind: "source-blob-hash", byteLength: file.ref.byteLength });
    const contentId = await projectSourceContentId(file.source.bytes);
    const ref = Object.freeze({
      path,
      kind: file.ref.kind,
      contentId,
      byteLength: file.ref.byteLength,
    });
    files.set(path, { ref, source: file.source });
    blobIds.add(contentId);
  }
  const mutable = mutableBranch();
  for (const file of files.values()) {
    const segments = file.ref.path.split("/");
    let branch = mutable;
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]!;
      const final = index === segments.length - 1;
      const existing = branch.children.get(segment);
      if (final) {
        if (existing !== undefined)
          fail("invalid-path", `file/directory prefix collision at ${file.ref.path}`);
        branch.children.set(segment, { file });
      } else {
        if (existing !== undefined && "file" in existing)
          fail("invalid-path", `file/directory prefix collision at ${file.ref.path}`);
        if (existing === undefined) {
          const next = mutableBranch();
          branch.children.set(segment, next);
          branch = next;
        } else branch = existing;
      }
    }
  }
  const nodes = new Map<string, InternalNode>();
  const generated = new Set<string>();
  const root =
    files.size === 0 ? null : await materializeMutable(mutable, true, nodes, generated, observe);
  const manifestPayloadValue = {
    revision: 1 as const,
    fileCount: files.size,
    totalByteLength: [...files.values()].reduce((sum, file) => sum + file.ref.byteLength, 0),
    root: root === null ? null : (root.id as ProjectSourceRootId),
  };
  const manifestId = await projectSourceManifestId(manifestPayloadValue);
  const manifest = Object.freeze({ ...manifestPayloadValue, manifestId });
  const publicNodes = freezeArray(
    [...nodes.values()].sort((left, right) => compareIds(left.id, right.id)).map(publicNode),
  );
  const nodeStore: PersistentNodeStore = { parent: null, local: nodes };
  const fileStore: PersistentFileStore = { parent: null, local: files };
  const canonicalSource = sourceFromTree(root, nodeStore, fileStore);
  const tree: ProjectSourceTreeV1 = Object.freeze({
    revision: 1,
    source: canonicalSource,
    manifest,
    root: root === null ? null : (root.id as ProjectSourceRootId),
    nodes: publicNodes,
  });
  const state: SourceState = {
    root,
    nodes: nodeStore,
    files: fileStore,
    source: canonicalSource,
    blobs: { parent: null, local: blobIds },
  };
  stateByTree.set(tree, state);
  return { tree, state };
}

function publicNode(node: InternalNode): ProjectSourceTreeNodeV1 {
  if (node.nodeKind === "leaf") {
    return Object.freeze({
      nodeKind: "leaf" as const,
      id: node.id,
      path: node.path,
      kind: node.kind,
      contentId: node.contentId,
      byteLength: node.byteLength,
      fileCount: 1 as const,
      subtreeByteLength: node.byteLength,
    });
  }
  return Object.freeze({
    nodeKind: "branch" as const,
    id: node.id,
    isRoot: node.isRoot,
    children: node.children,
    fileCount: node.fileCount,
    byteLength: node.byteLength,
  });
}

/** Build the canonical persistent source tree from a complete source input. */
export async function buildCanonicalProjectSource(
  value: CompleteCanonicalProjectSourceV1,
  observe?: ProjectSourceOperationObserverV1,
): Promise<ProjectSourceTreeV1> {
  const source = observeProjectSourceViewV1(observe, () =>
    admitCompleteCanonicalProjectSource(value),
  );
  return (await buildState(source, observe)).tree;
}

function stateForTree(
  tree: ProjectSourceTreeV1,
  observe?: ProjectSourceOperationObserverV1,
): SourceState {
  if (!isRecord(tree)) fail("malformed-input", "source tree is malformed");
  const known = stateByTree.get(tree);
  if (known !== undefined) return known;
  if (
    tree.revision !== 1 ||
    !isRecord(tree.manifest) ||
    !isRecord(tree.source) ||
    !Array.isArray(tree.nodes)
  ) {
    fail("malformed-input", "source tree is malformed");
  }
  const source = admitCompleteCanonicalProjectSource(tree.source);
  const manifest = manifestPayload(tree.manifest);
  const rows = sourceRows(source);
  if (manifest.root !== tree.root || manifest.fileCount !== rows.length) {
    fail("integrity", "source tree manifest does not match its source/root");
  }
  const nodes = new Map<string, InternalNode>();
  const leavesByPath = new Map<string, InternalLeaf>();
  for (const raw of tree.nodes) {
    observe?.({
      kind: "source-manifest-node-read",
      nodeId: isRecord(raw) && typeof raw.id === "string" ? raw.id : undefined,
    });
    if (!isRecord(raw)) fail("malformed-input", "source tree node must be an object");
    if (raw.nodeKind === "leaf") {
      const id = validateLeafId(raw.id);
      const leaf = leafPayload(raw);
      if (nodes.has(id) || leavesByPath.has(leaf.path))
        fail("integrity", "source tree contains a duplicate node or path");
      const internalLeaf = Object.freeze({ nodeKind: "leaf" as const, id, ...leaf });
      nodes.set(id, internalLeaf);
      leavesByPath.set(internalLeaf.path, internalLeaf);
    } else if (raw.nodeKind === "branch") {
      if (typeof raw.isRoot !== "boolean") fail("malformed-input", "branch.isRoot must be boolean");
      const id = raw.isRoot ? validateRootId(raw.id) : validateBranchId(raw.id);
      const children = treeBranchPayload(raw);
      if (nodes.has(id)) fail("integrity", "source tree contains a duplicate node id");
      nodes.set(
        id,
        Object.freeze({
          nodeKind: "branch",
          id,
          isRoot: raw.isRoot,
          children,
          fileCount: safeInteger(raw.fileCount, "branch.fileCount"),
          byteLength: safeInteger(raw.byteLength, "branch.byteLength"),
        }),
      );
    } else fail("malformed-input", "source tree node kind is invalid");
  }
  const files = new Map<string, InternalSourceFile>();
  for (const file of rows) {
    const leaf = leavesByPath.get(file.path);
    if (leaf === undefined) fail("integrity", `source leaf ${file.path} is missing`);
    observe?.({ kind: "source-blob-read", contentId: leaf.contentId, byteLength: leaf.byteLength });
    if (leaf.kind !== file.kind || leaf.byteLength !== file.bytes.byteLength) {
      fail("integrity", `source leaf ${file.path} does not match its source row`);
    }
    const ref = Object.freeze({
      path: file.path,
      kind: file.kind,
      contentId: leaf.contentId,
      byteLength: leaf.byteLength,
    });
    files.set(file.path, { ref, source: file });
  }
  const root = tree.root === null ? null : nodes.get(tree.root);
  if (root !== null && (root === undefined || root.nodeKind !== "branch" || !root.isRoot))
    fail("integrity", "source tree root is missing");
  if (root === null) {
    if (manifest.totalByteLength !== 0 || rows.length !== 0) {
      fail("integrity", "non-empty source tree is missing its root");
    }
  } else if (
    root.fileCount !== manifest.fileCount ||
    root.byteLength !== manifest.totalByteLength
  ) {
    fail("integrity", "source tree root totals do not match its manifest");
  }
  return {
    root: root as InternalBranch | null,
    nodes: { parent: null, local: nodes },
    files: { parent: null, local: files },
    source,
    blobs: {
      parent: null,
      local: new Set([...leavesByPath.values()].map((leaf) => leaf.contentId)),
    },
  };
}

function lookupInternal(
  state: SourceState,
  path: string,
  observe?: ProjectSourceOperationObserverV1,
): InternalLeaf | null {
  validatePath(path);
  if (state.root === null) return null;
  let node: InternalNode = state.root;
  observe?.({ kind: "source-manifest-node-read", nodeId: node.id });
  for (const segment of path.split("/")) {
    if (node.nodeKind !== "branch") return null;
    const child = observeProjectSourceViewV1(observe, () =>
      node.nodeKind === "branch"
        ? node.children.find((row) => samePath(row.segment, segment))
        : undefined,
    );
    if (child === undefined) return null;
    const next = nodeStoreGet(state.nodes, child.childId, observe);
    if (next === undefined) fail("integrity", `tree child ${child.childId} is missing`);
    node = next;
  }
  return node.nodeKind === "leaf" &&
    observeProjectSourceViewV1(observe, () => samePath(node.path, path))
    ? node
    : null;
}

export function lookupProjectSource(
  tree: ProjectSourceTreeV1,
  path: string,
  observe?: ProjectSourceOperationObserverV1,
): ProjectSourceFileRefV1 | null {
  const state = observeProjectSourceViewV1(observe, () => stateForTree(tree, observe));
  const leaf = lookupInternal(state, path, observe);
  return leaf === null ? null : refOfLeaf(leaf);
}

export function readProjectSourceBytes(
  tree: ProjectSourceTreeV1,
  path: string,
  observe?: ProjectSourceOperationObserverV1,
): Uint8Array | null {
  return observeProjectSourceViewV1(observe, () => {
    const state = stateForTree(tree, observe);
    validatePath(path);
    const file = fileStoreGet(state.files, path);
    if (file === undefined) return null;
    observe?.({
      kind: "source-blob-read",
      contentId: file.ref.contentId,
      byteLength: file.ref.byteLength,
    });
    return new Uint8Array(file.source.bytes);
  });
}

export function enumerateProjectSource(
  tree: ProjectSourceTreeV1,
): readonly ProjectSourceFileRefV1[] {
  const state = stateForTree(tree);
  const rows = state.source.files
    .map((file) => fileStoreGet(state.files, file.path)?.ref)
    .filter((file): file is ProjectSourceFileRefV1 => file !== undefined);
  return freezeArray(rows);
}

/**
 * Module paths whose file has the same content in both trees, sorted by UTF-8 bytes: the modules a
 * direct transition carries (`AuthoredSiteCorrespondenceInput.carriedModulePaths`). A path a change
 * rewrote to identical bytes is carried.
 */
export function carriedProjectSourcePathsV1(
  previous: ProjectSourceTreeV1,
  next: ProjectSourceTreeV1,
): readonly string[] {
  const before = new Map(enumerateProjectSource(previous).map((file) => [file.path, file]));
  return freezeArray(
    enumerateProjectSource(next)
      .filter((file) => {
        const prior = before.get(file.path);
        return (
          file.kind === "module" && prior?.kind === "module" && prior.contentId === file.contentId
        );
      })
      .map((file) => file.path)
      .sort(canonicalBytewiseCompare),
  );
}

export function proveProjectSourcePath(
  tree: ProjectSourceTreeV1,
  path: string,
): ProjectSourceProofV1 {
  const state = stateForTree(tree);
  validatePath(path);
  const nodeIds: Array<ProjectSourceLeafId | ProjectSourceBranchId | ProjectSourceRootId> = [];
  if (state.root === null)
    return Object.freeze({ path, found: null, nodeIds: freezeArray(nodeIds) });
  let node: InternalNode = state.root;
  nodeIds.push(node.id);
  for (const segment of path.split("/")) {
    if (node.nodeKind !== "branch")
      return Object.freeze({ path, found: null, nodeIds: freezeArray(nodeIds) });
    const row = node.children.find((child) => samePath(child.segment, segment));
    if (row === undefined)
      return Object.freeze({ path, found: null, nodeIds: freezeArray(nodeIds) });
    const next = nodeStoreGet(state.nodes, row.childId);
    if (next === undefined) fail("integrity", `tree child ${row.childId} is missing`);
    node = next;
    nodeIds.push(node.id);
  }
  return Object.freeze({
    path,
    found: node.nodeKind === "leaf" ? refOfLeaf(node) : null,
    nodeIds: freezeArray(nodeIds),
  });
}

function sameRef(
  left: ProjectSourceFileRefV1 | null,
  right: ProjectSourceFileRefV1 | null,
): boolean {
  return left === null || right === null
    ? left === right
    : left.kind === right.kind &&
        left.contentId === right.contentId &&
        left.byteLength === right.byteLength;
}

/** Verify source bytes, ids, authenticated trie closure, totals, and manifest identity. */
export async function verifyProjectSourceClosure(tree: ProjectSourceTreeV1): Promise<true> {
  if (!isRecord(tree) || tree.revision !== 1)
    fail("malformed-input", "source tree revision is unsupported");
  if (!isRecord(tree.source) || !Array.isArray(tree.nodes)) {
    fail("malformed-input", "source tree closure is malformed");
  }
  const admitted = admitCompleteCanonicalProjectSource(tree.source);
  const expected = await buildCanonicalProjectSource(admitted);
  const expectedRows = sourceRows(expected.source);
  const actualRows = [...tree.source.files, ...(tree.source.dependencies ?? [])];
  if (expectedRows.length !== actualRows.length) {
    fail("integrity", "source file roster is not canonical");
  }
  for (let index = 0; index < expectedRows.length; index += 1) {
    const expectedFile = expectedRows[index]!;
    const actualFile = actualRows[index]!;
    if (!isRecord(actualFile)) fail("malformed-input", `source file ${index} is malformed`);
    if (
      expectedFile.path !== actualFile.path ||
      expectedFile.kind !== actualFile.kind ||
      !equalBytes(expectedFile.bytes, actualFile.bytes)
    ) {
      fail("integrity", `source file ${index} is not canonical`);
    }
  }
  if (
    !equalBytes(
      encodeProjectSourceManifest(expected.manifest),
      encodeProjectSourceManifest(tree.manifest),
    ) ||
    expected.manifest.manifestId !== tree.manifest.manifestId ||
    expected.root !== tree.root
  ) {
    fail("integrity", "source manifest closure does not verify");
  }
  if (expected.nodes.length !== tree.nodes.length)
    fail("integrity", "source tree node closure has extra or missing nodes");
  for (let index = 0; index < expected.nodes.length; index += 1) {
    const expectedNode = expected.nodes[index]!;
    const actualNode = tree.nodes[index]!;
    if (!isRecord(actualNode)) fail("malformed-input", `source tree node ${index} is malformed`);
    const actual = actualNode as unknown as ProjectSourceTreeNodeV1;
    if (
      expectedNode.id !== actual.id ||
      !equalBytes(encodeNode(expectedNode), encodeNode(actual))
    ) {
      fail("integrity", `source tree node ${index} does not verify`);
    }
  }
  return true;
}

/** Length of `encodeNode(publicNode(node))`, from the remembered branch encoding. */
function nodeByteLength(node: InternalNode): number {
  return node.nodeKind === "leaf"
    ? encodeProjectSourceTreeLeaf(refOfLeaf(node)).byteLength
    : encodeBranchPayload(node.children, node.isRoot ? ROOT_DOMAIN : BRANCH_DOMAIN).byteLength;
}

function encodeNode(node: ProjectSourceTreeNodeV1): Uint8Array {
  return node.nodeKind === "leaf"
    ? encodeProjectSourceTreeLeaf(node)
    : node.isRoot
      ? encodeProjectSourceTreeRoot(node)
      : encodeProjectSourceTreeBranch(node);
}

interface Change {
  readonly path: string;
  readonly before: ProjectSourceFileRefV1 | null;
  readonly after: InternalSourceFile | null;
  readonly segments: readonly string[];
}

interface ExistingChild {
  readonly row?: ProjectSourceTreeChildV1;
  readonly node?: InternalNode;
}

function childNodeKind(child: ExistingChild): "leaf" | "branch" {
  if (child.node !== undefined) return child.node.nodeKind;
  if (child.row !== undefined) return child.row.nodeKind;
  fail("integrity", "source tree child has no authenticated row or node");
}

function resolveExistingChild(
  child: ExistingChild,
  state: SourceState,
  observe?: ProjectSourceOperationObserverV1,
): InternalNode {
  if (child.node !== undefined) return child.node;
  if (child.row === undefined) fail("integrity", "source tree child has no authenticated row");
  const node = nodeStoreGet(state.nodes, child.row.childId, observe);
  if (node === undefined) fail("integrity", `tree child ${child.row.childId} is missing`);
  if (node.nodeKind !== child.row.nodeKind)
    fail("integrity", `tree child ${child.row.childId} kind does not match its row`);
  return node;
}

async function rewriteBranch(
  oldBranch: InternalBranch | null,
  changes: readonly Change[],
  isRoot: boolean,
  state: SourceState,
  readNodes: Set<string>,
  generated: Set<string>,
  generatedNodes: Map<string, InternalNode>,
  observe?: ProjectSourceOperationObserverV1,
): Promise<InternalBranch | null> {
  if (oldBranch !== null) {
    observe?.({ kind: "source-manifest-node-read", nodeId: oldBranch.id });
    readNodes.add(oldBranch.id);
  }
  const grouped = new Map<string, Change[]>();
  for (const change of changes) {
    const segment = change.segments[0]!;
    const rest = change.segments.slice(1);
    const copy = { ...change, segments: rest };
    const rows = grouped.get(segment);
    if (rows === undefined) grouped.set(segment, [copy]);
    else rows.push(copy);
  }
  const childBySegment = new Map<string, ExistingChild>();
  if (oldBranch !== null) {
    for (const row of oldBranch.children) {
      childBySegment.set(row.segment, { row });
    }
  }
  for (const [segment, segmentChanges] of grouped) {
    const existing = childBySegment.get(segment);
    const leafChange = segmentChanges.find((change) => change.segments.length === 0);
    const deeper = segmentChanges.filter((change) => change.segments.length > 0);
    if (leafChange !== undefined) {
      if (deeper.length > 0) {
        if (leafChange.after !== null) {
          if (deeper.some((change) => change.after !== null)) {
            fail("invalid-path", `file/directory prefix collision at ${leafChange.path}`);
          }
          if (existing !== undefined && childNodeKind(existing) === "branch") {
            const existingFileCount =
              existing.row?.subtreeFileCount ??
              (existing.node?.nodeKind === "branch" ? existing.node.fileCount : undefined);
            if (existingFileCount !== deeper.length) {
              fail("invalid-path", `file/directory prefix collision at ${leafChange.path}`);
            }
          }
          const leaf = await makeLeaf(leafChange.after, generated);
          generatedNodes.set(leaf.id, leaf);
          childBySegment.set(segment, { node: leaf });
          continue;
        }
        const childBranch =
          existing !== undefined && childNodeKind(existing) === "branch"
            ? (resolveExistingChild(existing, state, observe) as InternalBranch)
            : null;
        const rewritten = await rewriteBranch(
          childBranch,
          deeper.map((change) => ({ ...change, segments: change.segments })),
          false,
          state,
          readNodes,
          generated,
          generatedNodes,
          observe,
        );
        if (rewritten === null) childBySegment.delete(segment);
        else childBySegment.set(segment, { node: rewritten });
      } else if (leafChange.after === null) childBySegment.delete(segment);
      else {
        if (existing !== undefined && childNodeKind(existing) === "branch") {
          fail("invalid-path", `file/directory prefix collision at ${leafChange.path}`);
        }
        const leaf = await makeLeaf(leafChange.after, generated);
        generatedNodes.set(leaf.id, leaf);
        childBySegment.set(segment, { node: leaf });
      }
      continue;
    }
    if (existing !== undefined && childNodeKind(existing) === "leaf") {
      fail("invalid-path", `file/directory prefix collision at ${deeper[0]!.path}`);
    }
    const childBranch =
      existing !== undefined && childNodeKind(existing) === "branch"
        ? (resolveExistingChild(existing, state, observe) as InternalBranch)
        : null;
    const rewritten = await rewriteBranch(
      childBranch,
      deeper.map((change) => ({ ...change, segments: change.segments })),
      false,
      state,
      readNodes,
      generated,
      generatedNodes,
      observe,
    );
    if (rewritten === null) childBySegment.delete(segment);
    else childBySegment.set(segment, { node: rewritten });
  }
  if (childBySegment.size === 0) return null;
  const children: ProjectSourceTreeChildV1[] = [];
  let fileCount = 0;
  let byteLength = 0;
  const sortedSegments = observeProjectSourceViewV1(observe, () =>
    [...childBySegment.keys()].sort(sortPathCompare),
  );
  for (const segment of sortedSegments) {
    const child = childBySegment.get(segment)!;
    if (child.node === undefined) {
      const row = child.row;
      if (row === undefined) fail("integrity", "source tree child has no authenticated row");
      children.push(row);
      fileCount += row.subtreeFileCount;
      byteLength += row.subtreeByteLength;
      continue;
    }
    const node = child.node;
    const count = node.nodeKind === "leaf" ? 1 : node.fileCount;
    const bytes = node.byteLength;
    children.push(
      Object.freeze({
        segment,
        nodeKind: node.nodeKind,
        childId: node.id as ProjectSourceLeafId | ProjectSourceBranchId,
        subtreeFileCount: count,
        subtreeByteLength: bytes,
      }),
    );
    fileCount += count;
    byteLength += bytes;
  }
  const canonicalChildren = observeProjectSourceViewV1(observe, () => childrenPayload(children));
  if (fileCount > TREE_LIMITS.maxFiles || byteLength > TREE_LIMITS.maxAggregateBytes)
    fail("resource-limit", "updated source tree exceeds limit");
  const id = await observeProjectSourceViewV1(observe, () =>
    isRoot ? projectSourceRootId(canonicalChildren) : projectSourceBranchId(canonicalChildren),
  );
  generated.add(id);
  const result: InternalBranch = verifiedNode(
    Object.freeze({
      nodeKind: "branch",
      id,
      isRoot,
      children: canonicalChildren,
      fileCount,
      byteLength,
    }),
  );
  generatedNodes.set(result.id, result);
  observeProjectSourceViewV1(observe, () => sourceChildRanks(result));
  return result;
}

async function verifyNodeIdentity(node: InternalNode): Promise<void> {
  if (VERIFIED_NODES.has(node)) return;
  const expected =
    node.nodeKind === "leaf"
      ? await projectSourceLeafId(refOfLeaf(node))
      : node.isRoot
        ? await projectSourceRootId(node.children)
        : await projectSourceBranchId(node.children);
  if (expected !== node.id)
    fail("integrity", `source tree node ${node.id} does not match its content`);
  VERIFIED_NODES.add(node);
}

async function proofReadNodes(
  state: SourceState,
  path: string,
  readNodes: Set<string>,
  observe?: ProjectSourceOperationObserverV1,
): Promise<void> {
  if (state.root === null) return;
  let node: InternalNode = state.root;
  observe?.({ kind: "source-manifest-node-read", nodeId: node.id });
  await observeProjectSourceViewV1(observe, () => verifyNodeIdentity(node));
  readNodes.add(node.id);
  for (const segment of path.split("/")) {
    if (node.nodeKind !== "branch") return;
    const row = observeProjectSourceViewV1(observe, () =>
      node.nodeKind === "branch"
        ? node.children.find((child) => samePath(child.segment, segment))
        : undefined,
    );
    if (row === undefined) return;
    const next = nodeStoreGet(state.nodes, row.childId, observe);
    if (next === undefined) fail("integrity", `tree child ${row.childId} is missing`);
    await observeProjectSourceViewV1(observe, () => verifyNodeIdentity(next));
    node = next;
    readNodes.add(node.id);
  }
}

function evidenceArray<T extends string>(values: Iterable<T>): readonly T[] {
  return freezeArray([...new Set(values)].sort(compareIds));
}

interface SourceChildRank {
  readonly child: ProjectSourceTreeChildV1;
  readonly start: number;
  readonly end: number;
}

// Only authenticated child rows are indexed. Unchanged branch objects retain
// their index; no predecessor source roster or source bytes are consulted.
const sourceRanksByBranch = new WeakMap<InternalBranch, readonly SourceChildRank[]>();

function sourceChildRanks(branch: InternalBranch): readonly SourceChildRank[] {
  sourceViewObserver?.({ kind: "source-view-index-read", nodeId: branch.id });
  const retained = sourceRanksByBranch.get(branch);
  if (retained !== undefined) return retained;
  const pathPrefix = (child: ProjectSourceTreeChildV1) =>
    child.segment + (child.nodeKind === "branch" ? "/" : "");
  const children = [...branch.children].sort((left, right) =>
    sortPathCompare(pathPrefix(left), pathPrefix(right)),
  );
  let start = 0;
  const ranks = Object.freeze(
    children.map((child) => {
      const end = start + child.subtreeFileCount;
      const rank = Object.freeze({ child, start, end });
      start = end;
      return rank;
    }),
  );
  sourceRanksByBranch.set(branch, ranks);
  return ranks;
}

function sourceViewNode(store: PersistentNodeStore, id: string): InternalNode {
  sourceViewObserver?.({ kind: "source-view-index-read", nodeId: id });
  const local = store.local.get(id);
  if (local !== undefined) {
    if (local === null) fail("integrity", `tree child ${id} is missing`);
    return local;
  }
  if (store.parent === null) fail("integrity", `tree child ${id} is missing`);
  return sourceViewNode(store.parent, id);
}

type SourcePopulation = "authored" | "dependency";

// The root's children split into the two populations by segment; every deeper branch holds one.
const populationRanksByRanks = new WeakMap<
  readonly SourceChildRank[],
  Readonly<Record<SourcePopulation, readonly SourceChildRank[]>>
>();

function rootPopulationRanks(
  ranks: readonly SourceChildRank[],
  population: SourcePopulation,
): readonly SourceChildRank[] {
  let retained = populationRanksByRanks.get(ranks);
  if (retained === undefined) {
    const split = (dependency: boolean): readonly SourceChildRank[] => {
      let start = 0;
      return Object.freeze(
        ranks
          .filter((rank) => dependencyRootSegment(rank.child.segment) === dependency)
          .map((rank) => {
            const end = start + rank.child.subtreeFileCount;
            const row = Object.freeze({ child: rank.child, start, end });
            start = end;
            return row;
          }),
      );
    };
    retained = Object.freeze({ authored: split(false), dependency: split(true) });
    populationRanksByRanks.set(ranks, retained);
  }
  return retained[population];
}

/** Dependency file count and bytes, read from the root's dependency child rows. */
function dependencyTotals(root: InternalBranch | null): {
  readonly files: number;
  readonly bytes: number;
} {
  let files = 0;
  let bytes = 0;
  for (const child of root?.children ?? []) {
    if (!dependencyRootSegment(child.segment)) continue;
    files += child.subtreeFileCount;
    bytes += child.subtreeByteLength;
  }
  return { files, bytes };
}

function populationLength(root: InternalBranch | null, population: SourcePopulation): number {
  if (root === null) return 0;
  const dependencies = dependencyTotals(root).files;
  return population === "dependency" ? dependencies : root.fileCount - dependencies;
}

function sourceFileAt(
  root: InternalBranch | null,
  nodes: PersistentNodeStore,
  files: PersistentFileStore,
  index: number,
  population: SourcePopulation,
): SourceRow | undefined {
  if (root === null || index < 0 || index >= populationLength(root, population)) return undefined;
  let node: InternalNode = root;
  let rank = index;
  while (node.nodeKind === "branch") {
    const children =
      node === root
        ? rootPopulationRanks(sourceChildRanks(root), population)
        : sourceChildRanks(node);
    let low = 0;
    let high = children.length;
    let selected: SourceChildRank | undefined;
    while (low < high) {
      const middle = (low + high) >>> 1;
      sourceViewObserver?.({ kind: "source-view-index-read", nodeId: node.id });
      const child = children[middle]!;
      if (rank >= child.end) low = middle + 1;
      else {
        selected = child;
        high = middle;
      }
    }
    if (selected === undefined) fail("integrity", "source rank exceeds branch totals");
    rank -= selected.start;
    node = sourceViewNode(nodes, selected.child.childId);
  }
  const file = fileStoreGet(files, node.path);
  if (
    file === undefined ||
    file.ref.contentId !== node.contentId ||
    file.ref.kind !== node.kind ||
    file.ref.byteLength !== node.byteLength
  ) {
    fail("integrity", `source leaf ${node.path} does not match its backing row`);
  }
  return file.source;
}

function populationView<T extends SourceRow>(
  root: InternalBranch | null,
  nodes: PersistentNodeStore,
  backingFiles: PersistentFileStore,
  population: SourcePopulation,
): readonly T[] {
  const length = populationLength(root, population);
  const numeric = (property: PropertyKey): number | null => {
    if (typeof property !== "string" || !/^(?:0|[1-9]\d*)$/u.test(property)) return null;
    const index = Number(property);
    return Number.isSafeInteger(index) && index < length ? index : null;
  };
  const at = (index: number) =>
    sourceFileAt(root, nodes, backingFiles, index, population) as T | undefined;
  return new Proxy(new Array<T>(length), {
    get(target, property, receiver) {
      const index = numeric(property);
      return index === null ? Reflect.get(target, property, receiver) : at(index);
    },
    has(target, property) {
      return numeric(property) !== null || Reflect.has(target, property);
    },
    ownKeys: () => [...Array.from({ length }, (_, index) => String(index)), "length"],
    getOwnPropertyDescriptor(target, property) {
      const index = numeric(property);
      return index === null
        ? Reflect.getOwnPropertyDescriptor(target, property)
        : { configurable: true, enumerable: true, writable: false, value: at(index) };
    },
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
    setPrototypeOf: () => false,
    preventExtensions: () => false,
  });
}

/** The authored files and the dependency files of one tree, as two rank-indexed views. */
function sourceFromTree(
  root: InternalBranch | null,
  nodes: PersistentNodeStore,
  backingFiles: PersistentFileStore,
): CompleteCanonicalProjectSourceV1 {
  const files = populationView<CompleteCanonicalProjectSourceV1["files"][number]>(
    root,
    nodes,
    backingFiles,
    "authored",
  );
  const dependencies = populationView<ProjectDependencyFileV1>(
    root,
    nodes,
    backingFiles,
    "dependency",
  );
  return Object.freeze({
    revision: 1 as const,
    get files() {
      sourceViewObserver?.({ kind: "source-view-read" });
      return files;
    },
    // Not a `source.files` read: view-work observers count authored-source consumption only.
    get dependencies() {
      return dependencies;
    },
  });
}

/** How many trees with unread `nodes` a lazy tree stacks over its predecessor, itself included. */
const unreadTreeDepth = new WeakMap<ProjectSourceTreeV1, number>();

/**
 * A successor tree whose `nodes` are derived from its predecessor's on first read. Until then the
 * tree holds its predecessor, and with it the predecessor's source state; reading `nodes` drops
 * both. A lineage whose `nodes` nobody reads is resolved every `SOURCE_STORE_LAYER_LIMIT` trees,
 * so a tree never holds more than that many predecessors.
 */
function lazyUpdatedTree(
  predecessor: ProjectSourceTreeV1,
  source: CompleteCanonicalProjectSourceV1,
  manifest: ProjectSourceManifestV1,
  root: ProjectSourceRootId | null,
  removedIds: ReadonlySet<string>,
  generatedNodes: readonly ProjectSourceTreeNodeV1[],
): ProjectSourceTreeV1 {
  let depth = (unreadTreeDepth.get(predecessor) ?? 0) + 1;
  if (depth >= SOURCE_STORE_LAYER_LIMIT) {
    void predecessor.nodes;
    depth = 1;
  }
  let pending:
    | {
        readonly predecessor: ProjectSourceTreeV1;
        readonly removedIds: ReadonlySet<string>;
        readonly generatedNodes: readonly ProjectSourceTreeNodeV1[];
      }
    | undefined = { predecessor, removedIds, generatedNodes };
  let nodes: readonly ProjectSourceTreeNodeV1[] | undefined;
  const tree = { revision: 1 as const, source, manifest, root } as {
    revision: 1;
    source: CompleteCanonicalProjectSourceV1;
    manifest: ProjectSourceManifestV1;
    root: ProjectSourceRootId | null;
    nodes: readonly ProjectSourceTreeNodeV1[];
  };
  Object.defineProperty(tree, "nodes", {
    configurable: false,
    enumerable: true,
    get: () => {
      if (nodes === undefined) {
        const from = pending!;
        nodes = freezeArray(
          [
            ...from.predecessor.nodes.filter((node) => !from.removedIds.has(node.id)),
            ...from.generatedNodes,
          ].sort((left, right) => compareIds(left.id, right.id)),
        );
        pending = undefined;
        unreadTreeDepth.delete(tree);
      }
      return nodes;
    },
  });
  unreadTreeDepth.set(tree, depth);
  return Object.freeze(tree);
}

/** Apply an exact source delta by rewriting only its proof paths. */
export async function applyCanonicalProjectSourceDelta(
  tree: ProjectSourceTreeV1,
  value: CanonicalProjectSourceDeltaV1,
  observe?: ProjectSourceOperationObserverV1,
): Promise<ProjectSourceUpdateV1> {
  const state = observeProjectSourceViewV1(observe, () => stateForTree(tree, observe));
  const delta = observeProjectSourceViewV1(observe, () => admitCanonicalProjectSourceDelta(value));
  const currentManifestPayload = manifestPayload(tree.manifest);
  if ((await projectSourceManifestId(currentManifestPayload)) !== tree.manifest.manifestId) {
    fail("integrity", "source manifest id does not match its payload");
  }
  if (delta.fromSourceManifestId !== tree.manifest.manifestId)
    fail("stale", "source delta names a stale manifest");
  if (delta.mutations.length === 0) {
    const evidence: ProjectSourceUpdateEvidenceV1 = Object.freeze({
      changedPaths: freezeArray([]),
      sourceBlobsRead: freezeArray([]),
      sourceBlobsHashed: freezeArray([]),
      sourceBlobsReused: freezeArray([]),
      sourceBlobsWritten: freezeArray([]),
      nodesRead: freezeArray([]),
      nodesHashed: freezeArray([]),
      nodesReused: freezeArray([]),
      nodesWritten: freezeArray([]),
      bytesRead: 0,
      bytesWritten: 0,
      nodeBytesRead: 0,
      nodeBytesWritten: 0,
      sourceBlobsReadCount: 0,
      sourceBlobsHashedCount: 0,
      sourceBlobsWrittenCount: 0,
      sourceManifestNodesReadCount: 0,
      sourceManifestNodesWrittenCount: 0,
      nodesReadCount: 0,
      nodesReusedCount: 0,
      nodesWrittenCount: 0,
    });
    return Object.freeze({
      tree,
      source: tree.source,
      manifest: tree.manifest,
      changedSourceFiles: Object.freeze([]),
      changedNodes: Object.freeze([]),
      evidence,
    });
  }
  const changes: Change[] = [];
  for (const mutation of delta.mutations) {
    const currentLeaf = lookupInternal(state, mutation.path, observe);
    const current = currentLeaf === null ? null : refOfLeaf(currentLeaf);
    if (
      !sameRef(
        current,
        mutation.before === null ? null : { path: mutation.path, ...mutation.before },
      )
    ) {
      fail("before-mismatch", `before row does not match current leaf at ${mutation.path}`);
    }
    let after: InternalSourceFile | null = null;
    if (mutation.after !== null) {
      const afterBytes = mutation.after.bytes;
      observe?.({ kind: "source-blob-hash", byteLength: afterBytes.byteLength });
      const contentId = await projectSourceContentId(afterBytes);
      const ref = Object.freeze({
        path: mutation.path,
        kind: mutation.after.kind,
        contentId,
        byteLength: afterBytes.byteLength,
      });
      if (
        current !== null &&
        current.kind === ref.kind &&
        current.contentId === ref.contentId &&
        current.byteLength === ref.byteLength
      ) {
        fail("noncanonical", `delta leaves the same leaf at ${mutation.path}; use an empty delta`);
      }
      after = {
        ref,
        source: freezeBytesField({
          path: mutation.path,
          kind: mutation.after.kind,
          bytes: afterBytes,
        }),
      };
    }
    if (after === null && current === null)
      fail("before-mismatch", `delete names absent path ${mutation.path}`);
    changes.push({
      path: mutation.path,
      before: current,
      after,
      segments: mutation.path.split("/"),
    });
  }
  let nextFileCount = tree.manifest.fileCount;
  let totalBytes = tree.manifest.totalByteLength;
  const priorDependencies = dependencyTotals(state.root);
  let dependencyFileCount = priorDependencies.files;
  let dependencyBytes = priorDependencies.bytes;
  const localFiles = new Map<string, InternalSourceFile | null>();
  for (const change of changes) {
    // A path's population is fixed by its first segment, so before and after agree.
    const dependency = isProjectDependencyPath(change.path);
    const fileDelta = change.after === null ? -1 : change.before === null ? 1 : 0;
    const byteDelta = (change.after?.ref.byteLength ?? 0) - (change.before?.byteLength ?? 0);
    nextFileCount += fileDelta;
    totalBytes += byteDelta;
    if (dependency) {
      dependencyFileCount += fileDelta;
      dependencyBytes += byteDelta;
    }
    localFiles.set(change.path, change.after);
  }
  if (nextFileCount - dependencyFileCount > LIMITS.maxFiles)
    fail("resource-limit", "updated source file count exceeds limit");
  if (totalBytes - dependencyBytes > LIMITS.maxAggregateSourceBytes)
    fail("resource-limit", "updated source aggregate exceeds limit");
  if (dependencyFileCount > DEPENDENCY_LIMITS.maxFiles)
    fail("resource-limit", "updated dependency file count exceeds limit");
  if (dependencyBytes > DEPENDENCY_LIMITS.maxAggregateBytes)
    fail("resource-limit", "updated dependency aggregate exceeds limit");
  const readNodes = new Set<string>();
  for (const change of changes) await proofReadNodes(state, change.path, readNodes, observe);
  const generated = new Set<string>();
  const generatedNodes = new Map<string, InternalNode>();
  const rewrittenRoot = await rewriteBranch(
    state.root,
    changes,
    true,
    state,
    readNodes,
    generated,
    generatedNodes,
    observe,
  );
  const nextRoot = rewrittenRoot;
  if (nextRoot === null) {
    if (nextFileCount !== 0 || totalBytes !== 0)
      fail("integrity", "updated source root is empty but its manifest is not");
  } else if (nextRoot.fileCount !== nextFileCount || nextRoot.byteLength !== totalBytes) {
    fail("integrity", "updated source root totals do not match its manifest");
  }
  const removedIds = new Set([...readNodes].filter((id) => !generated.has(id)));
  const generatedPublicNodes = [...generatedNodes.values()]
    .map(publicNode)
    .filter((node) => nodeStoreGet(state.nodes, node.id, observe) === undefined);
  // A historical node must be republished when it reenters the active closure.
  const localNodes = new Map<string, InternalNode | null>([...removedIds].map((id) => [id, null]));
  for (const [id, node] of generatedNodes) localNodes.set(id, node);
  const nextNodeStore = layeredSourceStore(state.nodes, localNodes);
  const manifestPayloadValue = {
    revision: 1 as const,
    fileCount: nextFileCount,
    totalByteLength: totalBytes,
    root: nextRoot === null ? null : (nextRoot.id as ProjectSourceRootId),
  };
  const manifestId = await projectSourceManifestId(manifestPayloadValue);
  const manifest = Object.freeze({ ...manifestPayloadValue, manifestId });
  const nextFiles = layeredSourceStore(state.files, localFiles);
  const source = sourceFromTree(nextRoot, nextNodeStore, nextFiles);
  const nextTree = lazyUpdatedTree(
    tree,
    source,
    manifest,
    nextRoot === null ? null : (nextRoot.id as ProjectSourceRootId),
    removedIds,
    generatedPublicNodes,
  );
  const sourceBlobsHashed = new Set<ProjectSourceContentId>();
  const sourceBlobsWritten = new Set<ProjectSourceContentId>();
  const sourceBlobsReused = new Set<ProjectSourceContentId>();
  const sourceBlobLengths = new Map<ProjectSourceContentId, number>();
  for (const change of changes) {
    if (change.after === null) continue;
    sourceBlobsHashed.add(change.after.ref.contentId);
    sourceBlobLengths.set(change.after.ref.contentId, change.after.ref.byteLength);
    if (blobIndexHas(state.blobs, change.after.ref.contentId))
      sourceBlobsReused.add(change.after.ref.contentId);
    else {
      sourceBlobsWritten.add(change.after.ref.contentId);
    }
  }
  const nextState: SourceState = {
    root: nextRoot,
    nodes: nextNodeStore,
    files: nextFiles,
    source,
    blobs: layeredSourceBlobIndex(state.blobs, sourceBlobsWritten),
  };
  stateByTree.set(nextTree, nextState);
  const nodesWritten = generatedPublicNodes.map((node) => node.id);
  const nodesReusedSet = new Set<string>();
  for (const id of generated) {
    if (nodeStoreGet(state.nodes, id, observe) !== undefined) nodesReusedSet.add(id);
  }
  for (const node of generatedNodes.values()) {
    if (node.nodeKind !== "branch") continue;
    for (const child of node.children) {
      if (!generated.has(child.childId)) nodesReusedSet.add(child.childId);
    }
  }
  const nodesReused = [...nodesReusedSet];
  const nodesHashed = [...new Set([...readNodes, ...generated])];
  const nodeBytesRead = observeProjectSourceViewV1(observe, () =>
    [...readNodes].reduce((sum, id) => {
      const node = nodeStoreGet(state.nodes, id, observe);
      return sum + (node === undefined ? 0 : nodeByteLength(node));
    }, 0),
  );
  const nodeBytesWritten = observeProjectSourceViewV1(observe, () =>
    nodesWritten.reduce((sum, id) => {
      const node = nodeStoreGet(nextNodeStore, id, observe);
      return sum + (node === undefined ? 0 : nodeByteLength(node));
    }, 0),
  );
  const evidence: ProjectSourceUpdateEvidenceV1 = Object.freeze({
    changedPaths: freezeArray(changes.map((change) => change.path)),
    sourceBlobsRead: freezeArray([]),
    sourceBlobsHashed: evidenceArray(sourceBlobsHashed),
    sourceBlobsReused: evidenceArray(sourceBlobsReused),
    sourceBlobsWritten: evidenceArray(sourceBlobsWritten),
    nodesRead: evidenceArray(
      readNodes as Set<ProjectSourceLeafId | ProjectSourceBranchId | ProjectSourceRootId>,
    ),
    nodesHashed: evidenceArray(
      nodesHashed as (ProjectSourceLeafId | ProjectSourceBranchId | ProjectSourceRootId)[],
    ),
    nodesReused: evidenceArray(
      nodesReused as (ProjectSourceLeafId | ProjectSourceBranchId | ProjectSourceRootId)[],
    ),
    nodesWritten: evidenceArray(
      nodesWritten as (ProjectSourceLeafId | ProjectSourceBranchId | ProjectSourceRootId)[],
    ),
    bytesRead: 0,
    bytesWritten: [...sourceBlobsWritten].reduce((sum, id) => sum + sourceBlobLengths.get(id)!, 0),
    nodeBytesRead,
    nodeBytesWritten,
    sourceBlobsReadCount: 0,
    sourceBlobsHashedCount: sourceBlobsHashed.size,
    sourceBlobsWrittenCount: sourceBlobsWritten.size,
    sourceManifestNodesReadCount: readNodes.size,
    sourceManifestNodesWrittenCount: nodesWritten.length,
    nodesReadCount: readNodes.size,
    nodesReusedCount: nodesReused.length,
    nodesWrittenCount: nodesWritten.length,
  });
  const changedSourceFiles = freezeArray(
    changes.flatMap((change) =>
      change.after === null
        ? []
        : [freezeBytesField({ ...change.after.ref, bytes: change.after.source.bytes })],
    ),
  );
  return Object.freeze({
    tree: nextTree,
    source,
    manifest,
    changedSourceFiles,
    changedNodes: freezeArray(generatedPublicNodes),
    evidence,
  });
}
