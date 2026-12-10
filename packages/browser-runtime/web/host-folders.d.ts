export interface HostFolderMount {
  readonly path: string;
  readonly mountId: number;
  readonly name: string;
}

export interface StorageFolderDiagnostic {
  readonly code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED" | "KST_STORAGE_FOLDER_UNAVAILABLE";
  readonly fault: "user";
  readonly message: string;
  readonly repair: {
    readonly id: "free-browser-storage" | "restore-storage-folder";
    readonly params: Readonly<Record<string, string>>;
  };
  readonly detail?: string;
}

export const KARSTBOX_HOST_FOLDERS: readonly HostFolderMount[];
export const KARSTBOX_FOLDER_ROOT: string;
export const KARSTBOX_RESET_KEEP: Readonly<Record<string, readonly string[]>>;

export function folderDiagnostic(input: {
  code: string;
  mount: string;
  reason?: "commit-failed" | "unavailable" | "held";
  detail?: unknown;
}): StorageFolderDiagnostic;

export class StorageFolderError extends Error {
  constructor(diagnostic: StorageFolderDiagnostic, options?: { cause?: unknown });
  readonly code: StorageFolderDiagnostic["code"];
  readonly fault: "user";
  readonly repair: StorageFolderDiagnostic["repair"];
  readonly params: StorageFolderDiagnostic["repair"]["params"];
  readonly diagnostic: StorageFolderDiagnostic;
}

/** The subset of a module Worker the folders use; tests pass a fake. */
export interface HostFolderWorker {
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  onmessageerror?: ((event: unknown) => void) | null;
  postMessage(value: unknown): void;
  terminate(): void;
}

/** The page's client of the folder Worker (`folders-worker.js`). */
export interface FolderWorkerClient {
  readonly failed: boolean;
  /** Terminate the Worker; pending and later requests reject EIO. Whether it was running. */
  stop(reason: Error): boolean;
  request(message: object, transfer?: Transferable[], timeoutMs?: number): Promise<unknown>;
}

export function folderWorker(options?: {
  workerUrl?: string;
  createWorker?: (url: string) => HostFolderWorker;
  onFail?: (error: Error) => void;
}): FolderWorkerClient;

export type HostFolderReset =
  | { readonly removed: number }
  | { readonly removed: "all"; readonly keepLost: boolean };

export function resetHostFolders(options?: {
  mounts?: readonly HostFolderMount[];
  root?: string;
  keep?: Readonly<Record<string, readonly string[]>>;
  workerUrl?: string;
  createWorker?: (url: string) => HostFolderWorker;
}): Promise<Record<string, HostFolderReset>>;

export const KARSTBOX_BACKUP_FOLDERS: readonly HostFolderMount[];
export const KARSTBOX_BACKUP_SKIP: Readonly<Record<string, readonly string[]>>;
export function backupHostFolders(options?: {
  mounts?: readonly HostFolderMount[];
  root?: string;
  skip?: Readonly<Record<string, readonly string[]>>;
  workerUrl?: string;
  createWorker?: (url: string) => HostFolderWorker;
}): Promise<Record<string, import("./host-folder-volume.js").FolderBackup>>;

export function listHostFolders(options?: {
  mounts?: readonly HostFolderMount[];
  root?: string;
  workerUrl?: string;
  createWorker?: (url: string) => HostFolderWorker;
}): Promise<Record<string, string[]>>;
