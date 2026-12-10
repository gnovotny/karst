import {
  mkdir as nodeMkdir,
  open as nodeOpen,
  readFile as nodeReadFile,
  realpath as nodeRealpath,
  rename as nodeRename,
  unlink as nodeUnlink,
} from "node:fs/promises";
import { join } from "node:path";

import { sourceContentHash } from "@karst/nf-transform/project-correspondence";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";

import type { SourceBlobStore, StoredSourceBlob } from "./workspace-environment-contracts.js";
import { sourceBlobRefOf } from "./source-blob-ref.js";

const CONTENT_HASH_PATTERN = new RegExp(`^b3:([0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}})$`);
const SOURCE_REF_PATTERN = new RegExp(`^source-v1:([0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}})$`);
const CONTENT_HASH_LENGTH = "b3:".length + CANONICAL_DIGEST_HEX_LENGTH;
const SOURCE_REF_LENGTH = "source-v1:".length + CANONICAL_DIGEST_HEX_LENGTH;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isNotFound = (error: unknown): boolean => isRecord(error) && error.code === "ENOENT";

const storedBlob = (contentHash: string): StoredSourceBlob =>
  Object.freeze({ contentHash, blobRef: sourceBlobRefOf(contentHash)! });

const addressBytes = async (
  bytes: Uint8Array,
): Promise<{ readonly contentHash: string; readonly digest: string }> => {
  const contentHash = await sourceContentHash(bytes);
  const match =
    contentHash.length === CONTENT_HASH_LENGTH ? CONTENT_HASH_PATTERN.exec(contentHash) : null;
  if (match === null) {
    throw new Error("sourceContentHash returned a non-canonical hash");
  }
  return { contentHash, digest: match[1]! };
};

const parseBlobRef = (blobRef: string): string => {
  const match = blobRef.length === SOURCE_REF_LENGTH ? SOURCE_REF_PATTERN.exec(blobRef) : null;
  if (match === null) {
    throw new TypeError("Invalid source blob reference");
  }
  return match[1]!;
};

export class SourceBlobCorruptionError extends Error {
  readonly code = "SOURCE_BLOB_CORRUPTION" as const;

  constructor(readonly blobRef: string) {
    super(`Source blob does not reproduce its address: ${blobRef}`);
    this.name = "SourceBlobCorruptionError";
  }
}

const validateBlobBytes = async (blobRef: string, bytes: Uint8Array): Promise<void> => {
  const expectedDigest = parseBlobRef(blobRef);
  const actual = await addressBytes(bytes);
  if (actual.digest !== expectedDigest) {
    throw new SourceBlobCorruptionError(blobRef);
  }
};

/** Holds private snapshots hashed when put; they never escape, so reads do not hash again. */
export class MemorySourceBlobStore implements SourceBlobStore {
  private readonly blobs = new Map<string, Uint8Array>();

  async put(bytes: Uint8Array): Promise<StoredSourceBlob> {
    const snapshot = new Uint8Array(bytes);
    const address = await addressBytes(snapshot);
    const result = storedBlob(address.contentHash);
    if (!this.blobs.has(result.blobRef)) this.blobs.set(result.blobRef, snapshot);
    return result;
  }

  async read(blobRef: string): Promise<Uint8Array | undefined> {
    parseBlobRef(blobRef);
    const bytes = this.blobs.get(blobRef);
    return bytes === undefined ? undefined : new Uint8Array(bytes);
  }
}

export interface SourceBlobFileHandle {
  writeFile(data: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

/** The complete filesystem authority used by the durable source-blob adapter. */
export interface SourceBlobFileSystem {
  mkdir(path: string): Promise<void>;
  realpath(path: string): Promise<string>;
  readFile(path: string): Promise<Uint8Array>;
  open(path: string, flags: "r" | "wx"): Promise<SourceBlobFileHandle>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export const nodeSourceBlobFileSystem: SourceBlobFileSystem = {
  async mkdir(path) {
    await nodeMkdir(path, { recursive: true });
  },
  realpath(path) {
    return nodeRealpath(path);
  },
  async readFile(path) {
    return new Uint8Array(await nodeReadFile(path));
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

const publicationTails = new Map<string, Promise<void>>();

const serializePublication = <T>(finalPath: string, operation: () => Promise<T>): Promise<T> => {
  const previous = publicationTails.get(finalPath) ?? Promise.resolve();
  const result = previous.then(operation, operation);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  publicationTails.set(finalPath, tail);
  return result.finally(() => {
    if (publicationTails.get(finalPath) === tail) {
      publicationTails.delete(finalPath);
    }
  });
};

/**
 * Durable blobs are checked against their address once per store instance (one per opened project
 * in a process): when this instance writes the file, or on its first read of an existing file.
 * Later reads trust the checked file, so an on-disk change after that check is caught by the next
 * process's first read. A first read that mismatches is refused with `SourceBlobCorruptionError`.
 */
export class FsSourceBlobStore implements SourceBlobStore {
  private readonly blobsDir: string;
  /** Digests whose file this instance wrote or read and hashed to its address. */
  private readonly checked = new Set<string>();

  constructor(
    stateDir: string,
    private readonly fileSystem: SourceBlobFileSystem = nodeSourceBlobFileSystem,
    private readonly mintTemporaryToken: () => string = () => globalThis.crypto.randomUUID(),
  ) {
    this.blobsDir = join(stateDir, "source-blobs");
  }

  async put(bytes: Uint8Array): Promise<StoredSourceBlob> {
    const snapshot = new Uint8Array(bytes);
    const address = await addressBytes(snapshot);
    const result = storedBlob(address.contentHash);
    const { canonicalDir, finalPath } = await this.resolveFinalPath(address.digest);

    return serializePublication(finalPath, async () => {
      // An existing file is still read, so a lost blob is published again.
      const existing = await this.readFileIfPresent(finalPath);
      if (existing !== undefined) {
        if (!this.checked.has(address.digest)) {
          await validateBlobBytes(result.blobRef, existing);
          this.checked.add(address.digest);
        }
        return result;
      }

      await this.publish(canonicalDir, finalPath, snapshot);
      this.checked.add(address.digest);
      return result;
    });
  }

  async read(blobRef: string): Promise<Uint8Array | undefined> {
    const digest = parseBlobRef(blobRef);
    // Only publication is serialized on the canonical path; a read of the configured path reaches
    // the same final file, and an absent store directory is an absent blob.
    const bytes = await this.readFileIfPresent(join(this.blobsDir, `${digest}.bin`));
    if (bytes === undefined) return undefined;
    if (!this.checked.has(digest)) {
      await validateBlobBytes(blobRef, bytes);
      this.checked.add(digest);
    }
    return bytes;
  }

  private async resolveFinalPath(
    digest: string,
  ): Promise<{ readonly canonicalDir: string; readonly finalPath: string }> {
    await this.fileSystem.mkdir(this.blobsDir);
    const canonicalDir = await this.fileSystem.realpath(this.blobsDir);
    return { canonicalDir, finalPath: join(canonicalDir, `${digest}.bin`) };
  }

  private async readFileIfPresent(path: string): Promise<Uint8Array | undefined> {
    try {
      return new Uint8Array(await this.fileSystem.readFile(path));
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  }

  private async publish(canonicalDir: string, finalPath: string, bytes: Uint8Array): Promise<void> {
    const token = encodeURIComponent(this.mintTemporaryToken());
    if (token.length === 0) throw new Error("Temporary source-blob token must not be empty");
    const temporaryPath = `${finalPath}.${token}.tmp`;
    let ownsTemporary = false;

    try {
      const file = await this.fileSystem.open(temporaryPath, "wx");
      ownsTemporary = true;
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }

      await this.fileSystem.rename(temporaryPath, finalPath);
      ownsTemporary = false;

      const directory = await this.fileSystem.open(canonicalDir, "r");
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
              "Source blob publication and temporary cleanup both failed",
            );
          }
        }
      }
      throw error;
    }
  }
}

export type { SourceBlobStore, StoredSourceBlob } from "./workspace-environment-contracts.js";
/** Final source-and-asset path reuses the same content-addressed byte store. */
export type ProjectContentBlobStore = SourceBlobStore;
export {
  FsSourceBlobStore as FsProjectContentBlobStore,
  MemorySourceBlobStore as MemoryProjectContentBlobStore,
};
