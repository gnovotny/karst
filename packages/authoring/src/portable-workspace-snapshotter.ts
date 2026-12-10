import { projectAssetMimeForSuffixV2 } from "@karst/nf-transform/project-asset-roster";
import {
  lstat as nodeLstat,
  open as nodeOpen,
  readdir as nodeReadDirectory,
  realpath as nodeRealpath,
} from "node:fs/promises";
import { sep } from "node:path";

import { canonicalBytewiseCompare } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import { sourceContentHash } from "@karst/nf-transform/project-correspondence";

import type {
  NativeWorkspaceCaptureAttemptV2,
  NativeWorkspaceFilesystemCaptureWorkV2,
  NativeWorkspaceSnapshotterV2,
  NativeWorkspaceVerificationAttemptV2,
} from "./native-workspace-binding-contracts.js";
import {
  canonicalSavedWorkspaceRevisionV2,
  immutableScriptSnapshot,
  isSelectedSavedProjectAssetPathV2,
  isSelectedSavedProjectSourcePathV2,
  observeProjectAssetHashing,
  savedProjectAssetV1,
  savedWorkspaceContentIdV2,
  type SavedProjectAssetV1,
  type SavedProjectSourceV2,
  type SavedWorkspaceCaptureV2,
  type SavedWorkspaceRevisionV2,
} from "./project-preparation-foundation.js";
import { emptyStableCaptureWork, observeStableCapture } from "./project-revision-preparer.js";
import type {
  CanonicalManagedWorkspaceRoot,
  PortableWorkspaceSnapshotterOptions,
  PortableWorkspaceSnapshotterWithFsOptions,
  WorkspaceFileStat,
  WorkspaceReadFs,
} from "./workspace-environment-contracts.js";
import { WorkspaceLeaseRevokedError } from "./workspace-lease.js";

const ADAPTER = "portable-stat-scan-v2";
// Cover coarse filesystem timestamps and the millisecond wall clock. A file is read on every
// scan until a pass reads it while its mtime and ctime are this much older than the pass start;
// a write after that read cannot keep the stat, so later scans reuse those bytes.
const STAT_CLOCK_WINDOW_NS = 2_000_000_000n;
const DEFAULT_MAX_ATTEMPTS = 3;
const MAX_OBSERVED_ENTRIES = 100_000;
const typedArrayTagGetter = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype) as object,
  Symbol.toStringTag,
)?.get;

const frozenCancelled = Object.freeze({ kind: "cancelled" as const });
const frozenFileIo = Object.freeze({
  kind: "transient-failure" as const,
  reason: "file-io" as const,
});
const frozenUnstable = Object.freeze({
  kind: "transient-failure" as const,
  reason: "unstable-snapshot" as const,
});

class CaptureCancelled extends Error {}

class WorkspaceFsError extends Error {
  constructor(
    readonly original: unknown,
    readonly unstable: boolean,
  ) {
    super("Workspace filesystem operation failed");
  }
}

class WorkspaceStructureError extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isRaceError = (error: unknown): boolean =>
  isRecord(error) &&
  (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "EISDIR");

const checkCancelled = (signal: AbortSignal): void => {
  if (signal.aborted) throw new CaptureCancelled();
};

const observedFileByteLength = (size: bigint): number => {
  if (size < 0n || size > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new WorkspaceStructureError("Workspace file size is not representable");
  }
  return Number(size);
};

const awaitFs = async <T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> => {
  checkCancelled(signal);
  let result: T;
  try {
    result = await operation();
  } catch (error) {
    throw new WorkspaceFsError(error, isRaceError(error));
  }
  checkCancelled(signal);
  return result;
};

/** Filesystem work of one pass, reported to the work sink when the pass ends. */
interface PassWork {
  lstat: number;
  readdir: number;
  fileReads: number;
}

/**
 * `lstat` of every path, issued together in bounded batches instead of one round trip each. Each
 * result settles in the caller's order, so a failure is the one the sequential scan would see.
 */
const STAT_BATCH = 64;
const lstatAll = async (
  signal: AbortSignal,
  fs: WorkspaceReadFs,
  paths: readonly string[],
  work: PassWork,
): Promise<PromiseSettledResult<WorkspaceFileStat>[]> => {
  work.lstat += paths.length;
  const settled: PromiseSettledResult<WorkspaceFileStat>[] = [];
  for (let start = 0; start < paths.length; start += STAT_BATCH) {
    settled.push(
      ...(await Promise.allSettled(
        paths.slice(start, start + STAT_BATCH).map((path) => awaitFs(signal, () => fs.lstat(path))),
      )),
    );
  }
  return settled;
};

const settledValue = <T>(result: PromiseSettledResult<T>): T => {
  if (result.status === "rejected") throw result.reason;
  return result.value;
};

const bytesEqual = (left: Uint8Array, right: Uint8Array): boolean => {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
};

/** Equal stat fingerprints: device, inode, size, mtime, ctime and mode. Kind is compared apart. */
const sameFingerprint = (
  left: WorkspaceFileStat | undefined,
  right: WorkspaceFileStat | undefined,
): boolean =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    left.ino === right.ino &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs &&
    left.size === right.size &&
    left.mode === right.mode &&
    left.dev === right.dev);

const validateEntryName: (name: unknown) => asserts name is string = (name) => {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\0")
  ) {
    throw new WorkspaceStructureError("Invalid workspace directory entry");
  }
};

const invalidPortCarrier = (): WorkspaceStructureError =>
  new WorkspaceStructureError("Invalid workspace filesystem carrier");

const captureDirectoryEntries = (value: unknown, remainingBudget: number): string[] => {
  try {
    if (!Array.isArray(value)) throw invalidPortCarrier();
    const length = value.length;
    if (!Number.isSafeInteger(length) || length < 0) throw invalidPortCarrier();
    if (length > remainingBudget) {
      throw new WorkspaceStructureError("Workspace entry bound exceeded");
    }
    const entries = new Array<string>(length);
    for (let index = 0; index < length; index += 1) {
      const entry: unknown = value[index];
      validateEntryName(entry);
      entries[index] = entry;
    }
    return entries;
  } catch (error) {
    if (error instanceof WorkspaceStructureError) throw error;
    throw invalidPortCarrier();
  }
};

const captureFileStat = (value: unknown): WorkspaceFileStat => {
  try {
    if (!isRecord(value)) throw invalidPortCarrier();
    const { kind, dev, ino, size, mtimeNs, ctimeNs, mode } = value;
    if (
      (kind !== "directory" && kind !== "regular" && kind !== "symlink" && kind !== "other") ||
      typeof dev !== "bigint" ||
      typeof ino !== "bigint" ||
      typeof size !== "bigint" ||
      typeof mtimeNs !== "bigint" ||
      typeof ctimeNs !== "bigint" ||
      typeof mode !== "bigint"
    ) {
      throw invalidPortCarrier();
    }
    return Object.freeze({ kind, dev, ino, size, mtimeNs, ctimeNs, mode });
  } catch (error) {
    if (error instanceof WorkspaceStructureError) throw error;
    throw invalidPortCarrier();
  }
};

const captureFileBytes = (value: unknown): Uint8Array => {
  try {
    if (!ArrayBuffer.isView(value) || typedArrayTagGetter?.call(value) !== "Uint8Array") {
      throw invalidPortCarrier();
    }
    return new Uint8Array(value as Uint8Array);
  } catch (error) {
    if (error instanceof WorkspaceStructureError) throw error;
    throw invalidPortCarrier();
  }
};

const validateProjectPrefix = (prefix: string): void => {
  if (prefix === "") return;
  const segments = prefix.split("/");
  if (
    prefix.startsWith("/") ||
    prefix.endsWith("/") ||
    prefix.includes("\\") ||
    prefix.includes("\0") ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    throw new WorkspaceStructureError("Invalid canonical project prefix");
  }
};

interface ManifestRow {
  readonly key: string;
  readonly kind: WorkspaceFileStat["kind"];
  /** The stat of a directory or a selected regular file; other rows compare by kind. */
  readonly fingerprint?: WorkspaceFileStat;
  readonly invalid: boolean;
}

interface CapturedFile {
  readonly kind: "source" | "asset";
  readonly canonicalPath: string;
  readonly contentHash: string;
  readonly bytes: Uint8Array;
  readonly asset?: Pick<SavedProjectAssetV1, "contentId" | "byteLength" | "mimeType">;
}

/**
 * One pass: every directory listed and every entry `lstat`ed once, each in its own moment. A pass
 * alone is no instant; a capture takes the instant from two equal passes, and a verification from
 * one pass equal to a capture.
 */
interface ScanResult {
  readonly manifest: readonly ManifestRow[];
  readonly files: readonly CapturedFile[];
  /**
   * Files whose bytes a later scan may reuse: those read while their mtime and ctime were two
   * seconds older than the start of the reading pass. A write after the read then moves the stat.
   */
  readonly capturedByPath: ReadonlyMap<
    string,
    { readonly fingerprint: WorkspaceFileStat; readonly file: CapturedFile }
  >;
  readonly hasInvalidEntry: boolean;
}

interface PendingDirectory {
  readonly rootIndex: number;
  readonly physicalPath: string;
  readonly relativeSegments: readonly string[];
  readonly projectPathPrefix: string;
}

type MutableNativeWorkspaceFilesystemCaptureWorkV2 = {
  -readonly [Key in keyof NativeWorkspaceFilesystemCaptureWorkV2]: number;
};

const emptyNativeFilesystemWork = (): MutableNativeWorkspaceFilesystemCaptureWorkV2 => ({
  attemptsStarted: 0,
  directoriesRead: 0,
  entriesEnumerated: 0,
  sourceFilesEnumerated: 0,
  sourceBytesEnumerated: 0,
  sourceFilesRead: 0,
  sourceBytesRead: 0,
  sourceFilesHashed: 0,
  sourceBytesHashed: 0,
  assetFilesEnumerated: 0,
  assetBytesEnumerated: 0,
  assetFilesRead: 0,
  assetBytesRead: 0,
  assetFilesHashed: 0,
  assetBytesHashed: 0,
});

const manifestKey = (rootIndex: number, relativeSegments: readonly string[]): string =>
  `${rootIndex}:${relativeSegments.join("/")}`;

const canonicalPathFor = (prefix: string, relativeSegments: readonly string[]): string => {
  const relativePath = relativeSegments.join("/");
  return prefix === "" ? relativePath : `${prefix}/${relativePath}`;
};

const scanWorkspace = async (
  roots: readonly CanonicalManagedWorkspaceRoot[],
  fs: WorkspaceReadFs,
  signal: AbortSignal,
  nativeWork?: MutableNativeWorkspaceFilesystemCaptureWorkV2,
  previous?: ScanResult,
): Promise<ScanResult> => {
  const work: PassWork = { lstat: 0, readdir: 0, fileReads: 0 };
  try {
    return await scanPass(roots, fs, signal, work, nativeWork, previous);
  } finally {
    workCount("authoring.workspace-scan.passes");
    workCount("authoring.workspace-scan.lstat", work.lstat);
    workCount("authoring.workspace-scan.readdir", work.readdir);
    workCount("authoring.workspace-scan.file-reads", work.fileReads);
  }
};

const scanPass = async (
  roots: readonly CanonicalManagedWorkspaceRoot[],
  fs: WorkspaceReadFs,
  signal: AbortSignal,
  work: PassWork,
  nativeWork?: MutableNativeWorkspaceFilesystemCaptureWorkV2,
  previous?: ScanResult,
): Promise<ScanResult> => {
  const reuseBefore = BigInt(Date.now()) * 1_000_000n - STAT_CLOCK_WINDOW_NS;
  const capturedByPath = new Map<
    string,
    { readonly fingerprint: WorkspaceFileStat; readonly file: CapturedFile }
  >();
  const manifest: ManifestRow[] = [];
  const files: CapturedFile[] = [];
  const canonicalPaths = new Set<string>();
  const pending: PendingDirectory[] = [];
  let hasInvalidEntry = false;

  if (roots.length > MAX_OBSERVED_ENTRIES) {
    throw new WorkspaceStructureError("Workspace entry bound exceeded");
  }

  for (let rootIndex = 0; rootIndex < roots.length; rootIndex += 1) {
    const root = roots[rootIndex]!;
    validateProjectPrefix(root.projectPathPrefix);
    work.lstat += 1;
    const stat = captureFileStat(await awaitFs(signal, () => fs.lstat(root.realPath)));
    const invalid = stat.kind !== "directory";
    manifest.push({
      key: manifestKey(rootIndex, []),
      kind: stat.kind,
      ...(stat.kind === "directory" ? { fingerprint: stat } : {}),
      invalid,
    });
    if (invalid) {
      hasInvalidEntry = true;
      continue;
    }
    pending.push({
      rootIndex,
      physicalPath: root.realPath,
      relativeSegments: Object.freeze([]),
      projectPathPrefix: root.projectPathPrefix,
    });
  }

  while (pending.length > 0) {
    const directory = pending.pop()!;
    work.readdir += 1;
    const rawEntries = await awaitFs(signal, () => fs.readDirectory(directory.physicalPath));
    if (nativeWork !== undefined) nativeWork.directoriesRead += 1;
    const entries = captureDirectoryEntries(rawEntries, MAX_OBSERVED_ENTRIES - manifest.length);
    const unique = new Set<string>();
    for (const entry of entries) {
      if (unique.has(entry)) {
        throw new WorkspaceStructureError("Duplicate workspace directory entry");
      }
      unique.add(entry);
    }
    entries.sort(canonicalBytewiseCompare);

    // Entry names are validated single segments, so the child path needs no normalization.
    const childPrefix = directory.physicalPath.endsWith(sep)
      ? directory.physicalPath
      : directory.physicalPath + sep;
    const physicalPaths = entries.map((entry) => childPrefix + entry);
    const childDirectories: PendingDirectory[] = [];
    const entryStats = await lstatAll(signal, fs, physicalPaths, work);
    for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
      const entry = entries[entryIndex]!;
      if (nativeWork !== undefined) nativeWork.entriesEnumerated += 1;
      const relativeSegments = [...directory.relativeSegments, entry];
      const physicalPath = physicalPaths[entryIndex]!;
      const stat = captureFileStat(settledValue(entryStats[entryIndex]!));
      const sourceSelected = isSelectedSavedProjectSourcePathV2(entry);
      // Only `public/` admits every asset type, so a roster suffix is decided by its project path.
      const assetSelected =
        !sourceSelected &&
        projectAssetMimeForSuffixV2(entry) !== undefined &&
        isSelectedSavedProjectAssetPathV2(
          canonicalPathFor(directory.projectPathPrefix, relativeSegments),
        );
      const selected = sourceSelected || assetSelected;
      const invalid =
        stat.kind === "symlink" || stat.kind === "other" || (selected && stat.kind !== "regular");
      const row: ManifestRow = {
        key: manifestKey(directory.rootIndex, relativeSegments),
        kind: stat.kind,
        ...(stat.kind === "directory" || (selected && stat.kind === "regular")
          ? { fingerprint: stat }
          : {}),
        invalid,
      };
      manifest.push(row);
      if (invalid) {
        hasInvalidEntry = true;
        continue;
      }

      if (stat.kind === "directory") {
        childDirectories.push({
          rootIndex: directory.rootIndex,
          physicalPath,
          relativeSegments: Object.freeze(relativeSegments),
          projectPathPrefix: directory.projectPathPrefix,
        });
      } else if (stat.kind === "regular" && selected) {
        const enumeratedBytes = observedFileByteLength(stat.size);
        if (sourceSelected) {
          if (nativeWork !== undefined) {
            nativeWork.sourceFilesEnumerated += 1;
            nativeWork.sourceBytesEnumerated += enumeratedBytes;
          }
        } else if (nativeWork !== undefined) {
          nativeWork.assetFilesEnumerated += 1;
          nativeWork.assetBytesEnumerated += enumeratedBytes;
        }
        const canonicalPath = canonicalPathFor(directory.projectPathPrefix, relativeSegments);
        if (canonicalPaths.has(canonicalPath)) {
          throw new WorkspaceStructureError("Duplicate canonical workspace path");
        }
        canonicalPaths.add(canonicalPath);
        // Bytes are reused only from a scan the caller proved: a capture's accepted pass, the
        // capture a verification matched, or this capture's first pass.
        const previousFile = previous?.capturedByPath.get(physicalPath);
        if (
          previousFile !== undefined &&
          sameFingerprint(previousFile.fingerprint, stat) &&
          previousFile.file.canonicalPath === canonicalPath
        ) {
          files.push(previousFile.file);
          capturedByPath.set(physicalPath, previousFile);
          continue;
        }
        work.fileReads += 1;
        const ingressBytes = await awaitFs(signal, () => fs.readFile(physicalPath));
        const bytes = captureFileBytes(ingressBytes);
        if (sourceSelected) {
          if (nativeWork !== undefined) {
            nativeWork.sourceFilesRead += 1;
            nativeWork.sourceBytesRead += bytes.byteLength;
          }
        } else if (nativeWork !== undefined) {
          nativeWork.assetFilesRead += 1;
          nativeWork.assetBytesRead += bytes.byteLength;
        }
        checkCancelled(signal);
        const asset = sourceSelected
          ? undefined
          : observeProjectAssetHashing(
              () => {
                if (nativeWork !== undefined) {
                  nativeWork.assetFilesHashed += 1;
                  nativeWork.assetBytesHashed += bytes.byteLength;
                }
              },
              () => savedProjectAssetV1(canonicalPath, bytes),
            );
        const contentHash = sourceSelected ? await sourceContentHash(bytes) : asset!.contentId;
        if (sourceSelected) {
          if (nativeWork !== undefined) {
            nativeWork.sourceFilesHashed += 1;
            nativeWork.sourceBytesHashed += bytes.byteLength;
          }
        }
        checkCancelled(signal);
        const captured: CapturedFile = {
          kind: sourceSelected ? "source" : "asset",
          canonicalPath,
          contentHash,
          bytes,
          ...(asset === undefined
            ? {}
            : {
                asset: Object.freeze({
                  contentId: asset.contentId,
                  byteLength: asset.byteLength,
                  mimeType: asset.mimeType,
                }),
              }),
        };
        files.push(captured);
        if (stat.mtimeNs < reuseBefore && stat.ctimeNs < reuseBefore) {
          capturedByPath.set(physicalPath, { fingerprint: stat, file: captured });
        }
      }
    }

    childDirectories.sort((left, right) =>
      canonicalBytewiseCompare(
        left.relativeSegments[left.relativeSegments.length - 1]!,
        right.relativeSegments[right.relativeSegments.length - 1]!,
      ),
    );
    for (let index = childDirectories.length - 1; index >= 0; index -= 1) {
      pending.push(childDirectories[index]!);
    }
  }

  manifest.sort((left, right) => canonicalBytewiseCompare(left.key, right.key));
  files.sort((left, right) => canonicalBytewiseCompare(left.canonicalPath, right.canonicalPath));
  return {
    manifest: Object.freeze(manifest),
    files: Object.freeze(files),
    capturedByPath,
    hasInvalidEntry,
  };
};

const manifestsEqual = (left: readonly ManifestRow[], right: readonly ManifestRow[]): boolean => {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const leftRow = left[index]!;
    const rightRow = right[index]!;
    if (
      leftRow.key !== rightRow.key ||
      leftRow.kind !== rightRow.kind ||
      !sameFingerprint(leftRow.fingerprint, rightRow.fingerprint) ||
      leftRow.invalid !== rightRow.invalid
    ) {
      return false;
    }
  }
  return true;
};

/**
 * Equal file lists. A file the later scan reused is the same `CapturedFile`, so only files read
 * again compare their bytes.
 */
const capturedFilesEqual = (
  left: readonly CapturedFile[],
  right: readonly CapturedFile[],
): boolean => {
  if (left.length !== right.length) return false;
  let bytesCompared = 0;
  try {
    for (let index = 0; index < left.length; index += 1) {
      const leftFile = left[index]!;
      const rightFile = right[index]!;
      if (leftFile === rightFile) continue;
      if (
        leftFile.canonicalPath !== rightFile.canonicalPath ||
        leftFile.kind !== rightFile.kind ||
        leftFile.contentHash !== rightFile.contentHash
      ) {
        return false;
      }
      if (leftFile.bytes === rightFile.bytes) continue;
      bytesCompared += leftFile.bytes.byteLength;
      if (!bytesEqual(leftFile.bytes, rightFile.bytes)) return false;
    }
    return true;
  } finally {
    if (bytesCompared > 0) workCount("authoring.workspace-scan.bytes-compared", bytesCompared);
  }
};

const scansEqual = (left: ScanResult, right: ScanResult): boolean =>
  manifestsEqual(left.manifest, right.manifest) && capturedFilesEqual(left.files, right.files);

type StableScanOutcome =
  | { readonly kind: "stable"; readonly scan: ScanResult }
  | typeof frozenCancelled
  | typeof frozenFileIo
  | typeof frozenUnstable;

/**
 * A capture: two passes with equal manifests and bytes. Every row's first `lstat` precedes the
 * boundary between the passes and its second follows it, with equal fingerprints, and a recent
 * file is read again and compared, so every row held the captured value at that boundary. A write
 * after a row's second `lstat` is a later save, which the next scan sees.
 */
const captureStableScan = async (input: {
  readonly roots: readonly CanonicalManagedWorkspaceRoot[];
  readonly fs: WorkspaceReadFs;
  readonly signal: AbortSignal;
  readonly maxAttempts: number;
  readonly nativeWork?: MutableNativeWorkspaceFilesystemCaptureWorkV2;
  /**
   * The capture a verification expects. One pass equal to it shows the folder equal to it when
   * the pass began: each row kept the captured fingerprint from the capture to its `lstat`, and a
   * recent file was read again and compared. A pass that differs may have met a write in progress
   * and takes the second pass as a capture does.
   */
  readonly expected?: ScanResult;
  readonly previous?: ScanResult;
}): Promise<StableScanOutcome> => {
  for (let attempt = 0; attempt < input.maxAttempts; attempt += 1) {
    if (input.nativeWork !== undefined) input.nativeWork.attemptsStarted += 1;
    let first: ScanResult;
    let second: ScanResult;
    try {
      first = await scanWorkspace(
        input.roots,
        input.fs,
        input.signal,
        input.nativeWork,
        input.previous ?? input.expected,
      );
      if (input.expected !== undefined && scansEqual(input.expected, first)) {
        return Object.freeze({ kind: "stable" as const, scan: input.expected });
      }
      second = await scanWorkspace(input.roots, input.fs, input.signal, input.nativeWork, first);
    } catch (error) {
      if (error instanceof CaptureCancelled) return frozenCancelled;
      if (error instanceof WorkspaceFsError) {
        if (error.unstable) continue;
        return frozenFileIo;
      }
      if (error instanceof WorkspaceStructureError) return frozenFileIo;
      throw error;
    }
    if (!scansEqual(first, second)) continue;
    if (second.hasInvalidEntry) return frozenFileIo;
    return Object.freeze({ kind: "stable" as const, scan: second });
  }
  return frozenUnstable;
};

export const nodeWorkspaceReadFs: WorkspaceReadFs = Object.freeze({
  realpath(path: string): Promise<string> {
    return nodeRealpath(path);
  },
  readDirectory(path: string): Promise<readonly string[]> {
    return nodeReadDirectory(path);
  },
  async lstat(path: string): Promise<WorkspaceFileStat> {
    const stat = await nodeLstat(path, { bigint: true });
    return {
      kind: stat.isDirectory()
        ? "directory"
        : stat.isFile()
          ? "regular"
          : stat.isSymbolicLink()
            ? "symlink"
            : "other",
      dev: stat.dev,
      ino: stat.ino,
      size: stat.size,
      mtimeNs: stat.mtimeNs,
      ctimeNs: stat.ctimeNs,
      mode: stat.mode,
    };
  },
  async readFile(path: string): Promise<Uint8Array> {
    return readToEnd(path);
  },
});

const READ_CHUNK_BYTES = 64 * 1024;

/**
 * Read buffers no read currently holds. Each read borrows one for its whole duration, so
 * concurrent reads never share bytes, and a scan allocates only the bytes its files contain.
 */
const idleReadBuffers: Uint8Array[] = [];

/**
 * Reads until end of file instead of stopping at the opened handle's size, so a file another
 * process rewrites while it is open still reads whole.
 */
async function readToEnd(path: string): Promise<Uint8Array> {
  const handle = await nodeOpen(path, "r");
  const buffer = idleReadBuffers.pop() ?? new Uint8Array(READ_CHUNK_BYTES);
  try {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, null);
      if (bytesRead === 0) break;
      chunks.push(buffer.slice(0, bytesRead));
      total += bytesRead;
    }
    if (chunks.length === 1) return chunks[0]!;
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    idleReadBuffers.push(buffer);
    await handle.close();
  }
}

const frozenNativeCaptureWork = (
  filesystem: MutableNativeWorkspaceFilesystemCaptureWorkV2,
  canonicalization: ReturnType<typeof emptyStableCaptureWork>,
) =>
  Object.freeze({
    filesystem: Object.freeze({ ...filesystem }),
    canonicalization: Object.freeze({ ...canonicalization }),
  });

const nativeAttempt = (
  outcome: NativeWorkspaceCaptureAttemptV2["outcome"],
  filesystem: MutableNativeWorkspaceFilesystemCaptureWorkV2,
  canonicalization: ReturnType<typeof emptyStableCaptureWork>,
): NativeWorkspaceCaptureAttemptV2 =>
  Object.freeze({
    outcome,
    work: frozenNativeCaptureWork(filesystem, canonicalization),
  });

const nativeVerificationAttempt = (
  outcome: NativeWorkspaceVerificationAttemptV2["outcome"],
  filesystem: MutableNativeWorkspaceFilesystemCaptureWorkV2,
  canonicalization: ReturnType<typeof emptyStableCaptureWork>,
): NativeWorkspaceVerificationAttemptV2 =>
  Object.freeze({
    outcome,
    work: frozenNativeCaptureWork(filesystem, canonicalization),
  });

/**
 * The canonical source record the last revision built from each captured file. A file a later scan
 * reused is the same `CapturedFile`, and its record passes back into the next revision as it is.
 */
const issuedSources = new WeakMap<CapturedFile, SavedProjectSourceV2>();

const finalSource = (captured: CapturedFile): SavedProjectSourceV2 => {
  const bytes = new Uint8Array(captured.bytes);
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  return Object.freeze({
    canonicalPath: captured.canonicalPath,
    contentHash: captured.contentHash as `b3:${string}`,
    bytes,
    scriptSnapshot: immutableScriptSnapshot(text),
  });
};

async function constructFinalRevision(
  lease: PortableWorkspaceSnapshotterOptions["lease"],
  scan: ScanResult,
  signal: AbortSignal,
  canonicalization: ReturnType<typeof emptyStableCaptureWork>,
): Promise<SavedWorkspaceRevisionV2> {
  checkCancelled(signal);
  const capturedSources = scan.files.filter((row) => row.kind === "source");
  const sources = Object.freeze(
    capturedSources.map((captured) => issuedSources.get(captured) ?? finalSource(captured)),
  );
  const assets = Object.freeze(
    scan.files
      .filter((row) => row.kind === "asset")
      .map((row) =>
        Object.freeze({
          path: row.canonicalPath,
          bytes: new Uint8Array(row.bytes),
          contentId: row.asset!.contentId,
          byteLength: row.asset!.byteLength,
          mimeType: row.asset!.mimeType,
        }),
      ),
  );
  const contentId = savedWorkspaceContentIdV2(
    sources.map(({ canonicalPath, contentHash }) => ({ canonicalPath, contentHash })),
    assets.map(({ path, contentId, byteLength, mimeType }) => ({
      path,
      contentId,
      byteLength,
      mimeType,
    })),
    (operation) => observeStableCapture(canonicalization, operation),
  );
  checkCancelled(signal);
  const generation = lease.nextGeneration();
  checkCancelled(signal);
  const revision = await canonicalSavedWorkspaceRevisionV2(
    {
      revision: 2,
      ref: {
        attachmentId: lease.attachmentId,
        bindingIncarnation: lease.bindingIncarnation,
        generation,
        contentId,
      },
      watchCursors: [
        {
          adapter: ADAPTER,
          cursor: `${ADAPTER}:${lease.bindingIncarnation}:${generation}`,
        },
      ],
      sources,
      assets,
    },
    (operation) => observeStableCapture(canonicalization, operation),
  );
  // Both lists are in canonical path order.
  for (let index = 0; index < capturedSources.length; index += 1) {
    const record = revision.sources[index];
    if (record?.canonicalPath === capturedSources[index]!.canonicalPath) {
      issuedSources.set(capturedSources[index]!, record);
    }
  }
  return revision;
}

export function createPortableSavedWorkspaceSnapshotterV2(
  options: PortableWorkspaceSnapshotterOptions,
): NativeWorkspaceSnapshotterV2 {
  return createPortableSavedWorkspaceSnapshotterV2WithFs({
    ...options,
    fs: nodeWorkspaceReadFs,
  });
}

export function createPortableSavedWorkspaceSnapshotterV2WithFs(
  options: PortableWorkspaceSnapshotterWithFsOptions,
): NativeWorkspaceSnapshotterV2 {
  const lease = options.lease;
  const fs = options.fs;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError("maxAttempts must be a positive safe integer");
  }
  let closed = false;
  let previousScan: ScanResult | undefined;
  const retainedScans = new WeakMap<SavedWorkspaceRevisionV2, ScanResult>();
  return Object.freeze<NativeWorkspaceSnapshotterV2>({
    async captureSavedRevision(signal: AbortSignal): Promise<NativeWorkspaceCaptureAttemptV2> {
      const filesystem = emptyNativeFilesystemWork();
      const canonicalization = emptyStableCaptureWork();
      if (closed) {
        return nativeAttempt(
          Object.freeze({
            kind: "held",
            diagnostics: Object.freeze([new TypeError("workspace snapshotter is closed")]),
          }),
          filesystem,
          canonicalization,
        );
      }
      try {
        const stable = await captureStableScan({
          roots: lease.roots,
          fs,
          signal,
          maxAttempts,
          nativeWork: filesystem,
          previous: previousScan,
        });
        if (stable.kind !== "stable") {
          return nativeAttempt(stable, filesystem, canonicalization);
        }
        let revision: SavedWorkspaceRevisionV2;
        try {
          revision = await constructFinalRevision(lease, stable.scan, signal, canonicalization);
        } catch (error) {
          if (error instanceof CaptureCancelled || error instanceof WorkspaceLeaseRevokedError) {
            return nativeAttempt(frozenCancelled, filesystem, canonicalization);
          }
          throw error;
        }
        const outcome: SavedWorkspaceCaptureV2 =
          lease.bindingIncarnation > 1 && revision.ref.generation === 1
            ? Object.freeze({
                kind: "observation-gap",
                reason: "cursor-lost",
                current: revision,
              })
            : Object.freeze({ kind: "captured", revision });
        retainedScans.set(revision, stable.scan);
        previousScan = stable.scan;
        return nativeAttempt(outcome, filesystem, canonicalization);
      } catch (error) {
        return nativeAttempt(
          Object.freeze({
            kind: "held",
            diagnostics: Object.freeze([error]),
          }),
          filesystem,
          canonicalization,
        );
      }
    },
    async verifyCurrent(
      expected: SavedWorkspaceRevisionV2,
      signal: AbortSignal,
    ): Promise<NativeWorkspaceVerificationAttemptV2> {
      const filesystem = emptyNativeFilesystemWork();
      const canonicalization = emptyStableCaptureWork();
      if (closed) {
        return nativeVerificationAttempt(
          Object.freeze({
            kind: "held",
            diagnostics: Object.freeze([new TypeError("workspace snapshotter is closed")]),
          }),
          filesystem,
          canonicalization,
        );
      }
      const retained = retainedScans.get(expected);
      if (retained === undefined) {
        return nativeVerificationAttempt(
          Object.freeze({
            kind: "held",
            diagnostics: Object.freeze([
              new TypeError("workspace verification lacks exact capture provenance"),
            ]),
          }),
          filesystem,
          canonicalization,
        );
      }
      try {
        const stable = await captureStableScan({
          roots: lease.roots,
          fs,
          signal,
          maxAttempts,
          nativeWork: filesystem,
          expected: retained,
          previous: previousScan,
        });
        if (stable.kind !== "stable") {
          return nativeVerificationAttempt(stable, filesystem, canonicalization);
        }
        previousScan = stable.scan;
        return nativeVerificationAttempt(
          Object.freeze({
            kind:
              stable.scan === retained || scansEqual(retained, stable.scan) ? "current" : "changed",
          }),
          filesystem,
          canonicalization,
        );
      } catch (error) {
        return nativeVerificationAttempt(
          Object.freeze({
            kind: "held",
            diagnostics: Object.freeze([error]),
          }),
          filesystem,
          canonicalization,
        );
      }
    },
    async close(): Promise<void> {
      closed = true;
      previousScan = undefined;
    },
  });
}

export type {
  PortableWorkspaceSnapshotterOptions,
  PortableWorkspaceSnapshotterWithFsOptions,
  WorkspaceFileStat,
  WorkspaceReadFs,
} from "./workspace-environment-contracts.js";
