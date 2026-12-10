export interface ManagedWorkspaceRoot {
  readonly physicalPath: string;
  readonly projectPathPrefix: string;
}

export interface CanonicalManagedWorkspaceRoot {
  readonly realPath: string;
  readonly projectPathPrefix: string;
}

export interface WorkspaceLease {
  readonly attachmentId: string;
  readonly bindingIncarnation: number;
  readonly roots: readonly CanonicalManagedWorkspaceRoot[];
  readonly token: string;
  nextGeneration(): number;
  release(): Promise<void>;
}

export type WorkspaceLeaseFailureReason =
  | "invalid-attachment"
  | "missing-root"
  | "invalid-machine-output"
  | "duplicate-project-prefix"
  | "overlapping-root"
  | "project-path-collision"
  | "machine-output-inside-managed-root";

export type WorkspaceLeaseResult =
  | { readonly kind: "acquired"; readonly lease: WorkspaceLease }
  | {
      readonly kind: "refused";
      readonly reason: WorkspaceLeaseFailureReason;
      readonly paths: readonly string[];
    };

export interface WorkspaceLeaseManager {
  acquire(input: {
    readonly attachmentId: string;
    readonly roots: readonly ManagedWorkspaceRoot[];
    readonly machineOwnedPaths: readonly string[];
  }): Promise<WorkspaceLeaseResult>;
}

export declare function createProcessWorkspaceLeaseManager(input: {
  readonly metadata: AttachmentMetadataStore;
  readonly pathFs: Pick<WorkspaceReadFs, "realpath" | "lstat">;
  readonly mintToken: () => string;
}): WorkspaceLeaseManager;

export interface AttachmentMetadata {
  readonly revision: 1;
  readonly attachmentId: string;
  readonly bindingIncarnation: number;
  readonly roots: readonly CanonicalManagedWorkspaceRoot[];
}

export interface AttachmentMetadataStore {
  load(attachmentId: string): Promise<AttachmentMetadata | null>;
  beginIncarnation(
    attachmentId: string,
    roots: readonly CanonicalManagedWorkspaceRoot[],
  ): Promise<AttachmentMetadata>;
}

export interface StoredSourceBlob {
  readonly contentHash: string;
  readonly blobRef: string;
}

/**
 * Content-addressed source bytes. A blob's ref is `sourceBlobRefOf` its source content hash.
 * `read` is the storage-read boundary: it returns bytes checked against `blobRef` once per process
 * (when written or first read), so a caller that checks `blobRef === sourceBlobRefOf(contentHash)`
 * needs no second hash. A durable file changed after that check is caught by the next process.
 */
export interface SourceBlobStore {
  put(bytes: Uint8Array): Promise<StoredSourceBlob>;
  read(blobRef: string): Promise<Uint8Array | undefined>;
}

export interface WorkspaceFileStat {
  readonly kind: "directory" | "regular" | "symlink" | "other";
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  readonly mode: bigint;
}

export interface WorkspaceReadFs {
  realpath(path: string): Promise<string>;
  readDirectory(path: string): Promise<readonly string[]>;
  lstat(path: string): Promise<WorkspaceFileStat>;
  readFile(path: string): Promise<Uint8Array>;
}

export interface PortableWorkspaceSnapshotterOptions {
  readonly lease: WorkspaceLease;
  readonly maxAttempts?: number;
}

export interface PortableWorkspaceSnapshotterWithFsOptions extends PortableWorkspaceSnapshotterOptions {
  readonly fs: WorkspaceReadFs;
}
