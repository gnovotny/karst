export const LOCK_WAIT_MS: number;

export class FolderError extends Error {
  constructor(code: string, message: string, options?: { storage?: boolean; cause?: unknown });
  readonly code: string;
  readonly storage: boolean;
}

export function storageFailure(error: unknown, action: string): FolderError;
export function volumePath(value: unknown): string;

/** An entry's kind, size and modification time in ms. */
export interface FolderStat {
  readonly kind: "file" | "directory";
  readonly size: number;
  readonly mtime: number;
}

/** A change `FolderIndex.apply` takes: the entry's stat, or null when it is gone. */
export type FolderChange = readonly [name: string, stat: FolderStat | null];

/** A folder's namespace; `lookup`, `stat` and `readdir` refuse with a `FolderError`. */
export class FolderIndex {
  constructor(options?: { track?: boolean });
  stat(name: string): FolderStat;
  readdir(
    name: string,
    opts?: { recursive?: boolean; depth?: number },
  ): (FolderStat & { readonly name: string })[];
  entries(): FolderChange[];
  takeChanges(): FolderChange[];
  apply(changes: readonly FolderChange[]): void;
}

/** Whole-path operations; paths are mount-relative, "" is the root. */
export class FolderVolume {
  static open(directory: FileSystemDirectoryHandle): Promise<FolderVolume>;
  stat(path: string): Promise<FolderStat>;
  readdir(
    path: string,
    opts?: { recursive?: boolean; depth?: number },
  ): Promise<(FolderStat & { readonly name: string })[]>;
  readFile(path: string, at?: number, length?: number): Promise<Uint8Array>;
  writeFile(path: string, bytes: Uint8Array): Promise<null>;
  append(path: string, bytes: Uint8Array): Promise<null>;
  mkdir(path: string, opts?: { recursive?: boolean }): Promise<string | undefined>;
  rm(path: string, opts?: { recursive?: boolean; force?: boolean }): Promise<null>;
  rename(from: string, to: string): Promise<null>;
  utimes(path: string, mtimeMs: number): Promise<null>;
  /** Every entry, as changes that set it. */
  snapshot(): FolderChange[];
  /** The entries changed since the last call. */
  takeChanges(): FolderChange[];
  readonly broken: boolean;
  removeAllExcept(keep?: readonly string[]): Promise<number>;
  list(): string[];
  close(): Promise<void>;
}

export function holdFolderLock(
  locks: LockManager,
  name: string,
  options?: { waitMs?: number },
): Promise<() => Promise<void>>;

export function folderLockName(root: string, name: string): string;
export function folderPacksDirectory(
  storage: FileSystemDirectoryHandle,
  root: string,
  name: string,
): Promise<FileSystemDirectoryHandle>;

/** `storage` is `navigator.storage.getDirectory()`; `locks` is `navigator.locks`. */
export interface FolderStore<M> {
  readonly storage: FileSystemDirectoryHandle;
  readonly locks: LockManager;
  readonly root: string;
  readonly mounts: readonly M[];
  readonly waitMs?: number;
}

export interface OpenedFolder {
  readonly mountId: number;
  readonly volume: FolderVolume;
  release(): Promise<void>;
}

export function openFolders(
  store: FolderStore<{ mountId: number; name: string }>,
): Promise<OpenedFolder[]>;
export function closeFolders(entries: readonly OpenedFolder[]): Promise<void>;
export function resetFolders(
  store: FolderStore<{ mountId: number; name: string; keep?: readonly string[] }>,
): Promise<Record<string, { removed: number } | { removed: "all"; keepLost: boolean }>>;
export function listFolders(
  store: FolderStore<{ mountId: number; name: string }>,
): Promise<Record<string, string[]>>;
/**
 * One folder of a backup: its files in path order, or, when it cannot be opened, its storage raw,
 * or nothing (`withheld`) for a folder with skipped paths.
 */
export type FolderBackup =
  | {
      readonly files: readonly (readonly [string, Uint8Array])[];
      readonly raw?: undefined;
      readonly withheld?: undefined;
      readonly error?: undefined;
    }
  | {
      readonly files?: undefined;
      readonly raw: readonly (readonly [string, Uint8Array])[];
      readonly withheld?: undefined;
      readonly error: string;
    }
  | {
      readonly files?: undefined;
      readonly raw?: undefined;
      readonly withheld: true;
      readonly error: string;
    };
export function backupFolders(
  store: FolderStore<{ mountId: number; name: string; skip?: readonly string[] }>,
): Promise<Record<string, FolderBackup>>;
