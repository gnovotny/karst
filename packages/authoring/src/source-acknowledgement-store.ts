import {
  mkdir as nodeMkdir,
  open as nodeOpen,
  readFile as nodeReadFile,
  rename as nodeRename,
  unlink as nodeUnlink,
} from "node:fs/promises";
import { join } from "node:path";

import { sourceBlobRefOf } from "./source-blob-ref.js";
import type { SourceBlobStore } from "./source-blob-store.js";
import {
  canonicalProjectContentAcknowledgement,
  encodeProjectContentAcknowledgement,
  savedProjectAssetV1,
  type ProjectContentAcknowledgementAdvanceResultV2,
  type ProjectContentAcknowledgementStore,
  type ProjectContentAcknowledgementV2,
} from "./project-preparation-foundation.js";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNotFound = (error: unknown): boolean => isRecord(error) && error.code === "ENOENT";

const serializeAttachment = <T>(
  tails: Map<string, Promise<void>>,
  attachmentId: string,
  operation: () => Promise<T>,
): Promise<T> => {
  const previous = tails.get(attachmentId) ?? Promise.resolve();
  const result = previous.then(operation, operation);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  tails.set(attachmentId, tail);
  return result.finally(() => {
    if (tails.get(attachmentId) === tail) tails.delete(attachmentId);
  });
};

export interface SourceAcknowledgementFileHandle {
  writeFile(data: string): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

/** Complete filesystem authority used by the final project-content acknowledgement adapter. */
export interface SourceAcknowledgementFileSystem {
  mkdir(path: string): Promise<void>;
  readFile(path: string): Promise<string>;
  open(path: string, flags: "r" | "wx"): Promise<SourceAcknowledgementFileHandle>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export const nodeSourceAcknowledgementFileSystem: SourceAcknowledgementFileSystem = {
  async mkdir(path) {
    await nodeMkdir(path, { recursive: true });
  },
  readFile(path) {
    return nodeReadFile(path, "utf8");
  },
  open(path, flags) {
    return nodeOpen(path, flags);
  },
  async rename(from, to) {
    await nodeRename(from, to);
  },
  async unlink(path) {
    await nodeUnlink(path);
  },
};

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);

const sameProjectContentAcknowledgement = (
  left: ProjectContentAcknowledgementV2,
  right: ProjectContentAcknowledgementV2,
): boolean =>
  sameBytes(encodeProjectContentAcknowledgement(left), encodeProjectContentAcknowledgement(right));

type ProjectContentTransitionValidation =
  | { readonly kind: "valid"; readonly next: ProjectContentAcknowledgementV2 }
  | { readonly kind: "stale-expected" }
  | { readonly kind: "non-monotonic" };

function validateProjectContentAdvance(
  currentValue: ProjectContentAcknowledgementV2 | null,
  expectedValue: ProjectContentAcknowledgementV2 | null,
  nextValue: ProjectContentAcknowledgementV2,
): ProjectContentTransitionValidation {
  const current =
    currentValue === null ? null : canonicalProjectContentAcknowledgement(currentValue);
  const expected =
    expectedValue === null ? null : canonicalProjectContentAcknowledgement(expectedValue);
  const next = canonicalProjectContentAcknowledgement(nextValue);
  if (expected === null) {
    if (current !== null) return Object.freeze({ kind: "stale-expected" });
  } else if (current === null || !sameProjectContentAcknowledgement(current, expected)) {
    return Object.freeze({ kind: "stale-expected" });
  }
  if (current !== null) {
    if (current.attachmentId !== next.attachmentId) {
      return Object.freeze({ kind: "non-monotonic" });
    }
    const beforeWorkspace = current.workspace;
    const afterWorkspace = next.workspace;
    if (
      afterWorkspace.bindingIncarnation < beforeWorkspace.bindingIncarnation ||
      (afterWorkspace.bindingIncarnation === beforeWorkspace.bindingIncarnation &&
        afterWorkspace.generation < beforeWorkspace.generation) ||
      (afterWorkspace.bindingIncarnation === beforeWorkspace.bindingIncarnation &&
        afterWorkspace.generation === beforeWorkspace.generation &&
        afterWorkspace.contentId !== beforeWorkspace.contentId)
    ) {
      return Object.freeze({ kind: "non-monotonic" });
    }
    const beforeHead = current.head;
    const afterHead = next.head;
    if (
      beforeHead.sessionId !== afterHead.sessionId ||
      beforeHead.walEpoch !== afterHead.walEpoch ||
      afterHead.seq < beforeHead.seq ||
      (afterHead.seq === beforeHead.seq && afterHead.projectId !== beforeHead.projectId)
    ) {
      return Object.freeze({ kind: "non-monotonic" });
    }
  }
  return Object.freeze({ kind: "valid", next });
}

/**
 * Every blob an acknowledgement names is verified readable and well-formed (UTF-8 for sources)
 * once per store instance. `verified` holds what this instance has checked: a source by its blob
 * ref, an asset by its ref and row. A blob removed after its check is found by the next process's
 * first advance, or by the next load that reads it.
 */
async function validateProjectContentBlobs(
  blobs: SourceBlobStore,
  acknowledgement: ProjectContentAcknowledgementV2,
  verified: Set<string>,
): Promise<ProjectContentAcknowledgementAdvanceResultV2 | null> {
  for (const source of acknowledgement.sources) {
    // The ref names exactly this content hash; that check is per row and costs no read.
    if (verified.has(source.blobRef) && source.blobRef === sourceBlobRefOf(source.contentHash))
      continue;
    let bytes: Uint8Array | undefined;
    try {
      bytes = await blobs.read(source.blobRef);
    } catch {
      bytes = undefined;
    }
    // `read` verified the bytes against their ref; the ref names exactly this content hash.
    let sourceValid = bytes !== undefined && source.blobRef === sourceBlobRefOf(source.contentHash);
    if (sourceValid) {
      try {
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        sourceValid = false;
      }
    }
    if (!sourceValid) {
      return Object.freeze({
        kind: "unreadable-content",
        population: "source",
        path: source.canonicalPath,
        blobRef: source.blobRef,
      });
    }
    verified.add(source.blobRef);
  }
  for (const asset of acknowledgement.assets) {
    const key = JSON.stringify([
      asset.blobRef,
      asset.path,
      asset.contentId,
      asset.byteLength,
      asset.mimeType,
    ]);
    if (verified.has(key)) continue;
    let bytes: Uint8Array | undefined;
    try {
      bytes = await blobs.read(asset.blobRef);
    } catch {
      bytes = undefined;
    }
    let assetValid = false;
    if (bytes !== undefined) {
      try {
        const saved = savedProjectAssetV1(asset.path, bytes);
        assetValid =
          saved.contentId === asset.contentId &&
          saved.byteLength === asset.byteLength &&
          saved.mimeType === asset.mimeType;
      } catch {
        assetValid = false;
      }
    }
    if (!assetValid) {
      return Object.freeze({
        kind: "unreadable-content",
        population: "asset",
        path: asset.path,
        blobRef: asset.blobRef,
      });
    }
    verified.add(key);
  }
  return null;
}

function snapshotProjectContentAdvance(
  expected: ProjectContentAcknowledgementV2 | null,
  next: ProjectContentAcknowledgementV2,
) {
  return Object.freeze({
    expected: expected === null ? null : canonicalProjectContentAcknowledgement(expected),
    next: canonicalProjectContentAcknowledgement(next),
  });
}

/** Final source-and-asset acknowledgement store used by the native V2 binding. */
export class MemoryProjectContentAcknowledgementStore implements ProjectContentAcknowledgementStore {
  private readonly records = new Map<string, ProjectContentAcknowledgementV2>();
  private readonly operationTails = new Map<string, Promise<void>>();
  /** Blobs this instance verified (`validateProjectContentBlobs`). */
  private readonly verifiedBlobs = new Set<string>();

  constructor(private readonly blobs: SourceBlobStore) {}

  async load(attachmentId: string): Promise<ProjectContentAcknowledgementV2 | null> {
    const record = this.records.get(attachmentId);
    return record === undefined ? null : canonicalProjectContentAcknowledgement(record);
  }

  advance(
    expected: ProjectContentAcknowledgementV2 | null,
    next: ProjectContentAcknowledgementV2,
  ): Promise<ProjectContentAcknowledgementAdvanceResultV2> {
    let snapshot: ReturnType<typeof snapshotProjectContentAdvance>;
    try {
      snapshot = snapshotProjectContentAdvance(expected, next);
    } catch (error) {
      return Promise.reject(error);
    }
    const attachmentId = snapshot.expected?.attachmentId ?? snapshot.next.attachmentId;
    return serializeAttachment(this.operationTails, attachmentId, async () => {
      const current = this.records.get(attachmentId) ?? null;
      const transition = validateProjectContentAdvance(current, snapshot.expected, snapshot.next);
      if (transition.kind !== "valid") return transition;
      const unreadable = await validateProjectContentBlobs(
        this.blobs,
        transition.next,
        this.verifiedBlobs,
      );
      if (unreadable !== null) return unreadable;
      this.records.set(attachmentId, transition.next);
      return Object.freeze({ kind: "advanced" as const });
    });
  }
}

/** Durable final source-and-asset acknowledgement store. */
export class FsProjectContentAcknowledgementStore implements ProjectContentAcknowledgementStore {
  private readonly recordsDir: string;
  private readonly cache = new Map<string, ProjectContentAcknowledgementV2 | null>();
  private readonly cacheVersions = new Map<string, number>();
  private readonly operationTails = new Map<string, Promise<void>>();
  /** Blobs this instance verified (`validateProjectContentBlobs`). */
  private readonly verifiedBlobs = new Set<string>();

  constructor(
    stateDir: string,
    private readonly blobs: SourceBlobStore,
    private readonly fileSystem: SourceAcknowledgementFileSystem = nodeSourceAcknowledgementFileSystem,
    private readonly mintTemporaryToken: () => string = () => globalThis.crypto.randomUUID(),
  ) {
    this.recordsDir = join(stateDir, "project-content-acknowledgements");
  }

  async load(attachmentId: string): Promise<ProjectContentAcknowledgementV2 | null> {
    const record = await this.loadCanonical(attachmentId);
    return record === null ? null : canonicalProjectContentAcknowledgement(record);
  }

  advance(
    expected: ProjectContentAcknowledgementV2 | null,
    next: ProjectContentAcknowledgementV2,
  ): Promise<ProjectContentAcknowledgementAdvanceResultV2> {
    let snapshot: ReturnType<typeof snapshotProjectContentAdvance>;
    try {
      snapshot = snapshotProjectContentAdvance(expected, next);
    } catch (error) {
      return Promise.reject(error);
    }
    const attachmentId = snapshot.expected?.attachmentId ?? snapshot.next.attachmentId;
    return serializeAttachment(this.operationTails, attachmentId, async () => {
      const current = await this.loadCanonical(attachmentId);
      const transition = validateProjectContentAdvance(current, snapshot.expected, snapshot.next);
      if (transition.kind !== "valid") return transition;
      const unreadable = await validateProjectContentBlobs(
        this.blobs,
        transition.next,
        this.verifiedBlobs,
      );
      if (unreadable !== null) return unreadable;
      try {
        await this.publish(transition.next);
      } catch (error) {
        this.invalidateCache(attachmentId);
        throw error;
      }
      this.replaceCache(attachmentId, transition.next);
      return Object.freeze({ kind: "advanced" as const });
    });
  }

  private async loadCanonical(
    attachmentId: string,
  ): Promise<ProjectContentAcknowledgementV2 | null> {
    if (this.cache.has(attachmentId)) return this.cache.get(attachmentId)!;
    const observedCacheVersion = this.cacheVersions.get(attachmentId) ?? 0;
    await this.fileSystem.mkdir(this.recordsDir);
    let record: ProjectContentAcknowledgementV2 | null;
    try {
      const text = await this.fileSystem.readFile(this.recordPath(attachmentId));
      record = canonicalProjectContentAcknowledgement(JSON.parse(text) as unknown);
      if (record.attachmentId !== attachmentId) {
        throw new Error("Project content acknowledgement attachment does not match its filename");
      }
    } catch (error) {
      if (!isNotFound(error)) throw error;
      record = null;
    }
    if ((this.cacheVersions.get(attachmentId) ?? 0) !== observedCacheVersion) {
      if (this.cache.has(attachmentId)) return this.cache.get(attachmentId)!;
      return this.loadCanonical(attachmentId);
    }
    this.cache.set(attachmentId, record);
    return record;
  }

  private replaceCache(
    attachmentId: string,
    acknowledgement: ProjectContentAcknowledgementV2,
  ): void {
    this.cacheVersions.set(attachmentId, (this.cacheVersions.get(attachmentId) ?? 0) + 1);
    this.cache.set(attachmentId, acknowledgement);
  }

  private invalidateCache(attachmentId: string): void {
    this.cacheVersions.set(attachmentId, (this.cacheVersions.get(attachmentId) ?? 0) + 1);
    this.cache.delete(attachmentId);
  }

  private async publish(acknowledgement: ProjectContentAcknowledgementV2): Promise<void> {
    await this.fileSystem.mkdir(this.recordsDir);
    const finalPath = this.recordPath(acknowledgement.attachmentId);
    const token = encodeURIComponent(this.mintTemporaryToken());
    if (token.length === 0) {
      throw new Error("Temporary project content acknowledgement token must not be empty");
    }
    const temporaryPath = `${finalPath}.${token}.tmp`;
    let ownsTemporary = false;
    try {
      const file = await this.fileSystem.open(temporaryPath, "wx");
      ownsTemporary = true;
      try {
        await file.writeFile(`${JSON.stringify(acknowledgement)}\n`);
        await file.sync();
      } finally {
        await file.close();
      }
      await this.fileSystem.rename(temporaryPath, finalPath);
      ownsTemporary = false;
      const directory = await this.fileSystem.open(this.recordsDir, "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } catch (error) {
      if (ownsTemporary) {
        try {
          await this.fileSystem.unlink(temporaryPath);
        } catch (cleanupError) {
          if (!isNotFound(cleanupError)) {
            throw new AggregateError(
              [error, cleanupError],
              "Project content acknowledgement publication and cleanup both failed",
            );
          }
        }
      }
      throw error;
    }
  }

  private recordPath(attachmentId: string): string {
    return join(this.recordsDir, `${encodeURIComponent(attachmentId)}.json`);
  }
}
