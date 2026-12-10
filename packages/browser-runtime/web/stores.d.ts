import type { HostFolderReset } from "./host-folders.js";

export const HISTORY_POOL: RegExp;
export const SQLITE_STORE: RegExp;
export const SQLITE_REGISTRY: string;
export const PGLITE_STORE: RegExp;
export const PGLITE_REGISTRY: string;
export const ACCOUNT_STORE: RegExp;
export const FOLDER_LOCK_PREFIX: string;
export const STORE_RELEASE_WAIT_MS: number;
export const RESET_MARKER: string;
export const PROJECT_RECORD: string;

/** The OPFS root directory surface the stores use. */
export interface StoreDirectory {
  entries(): AsyncIterable<[string, { readonly kind: "file" | "directory" }]>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<StoreFileHandle>;
}
export interface StoreFileHandle {
  getFile(): Promise<{ text(): Promise<string> }>;
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
}
export interface StoreStorage {
  getDirectory(): Promise<StoreDirectory>;
}

export interface StoreLocks {
  query(): Promise<{ held: readonly { name: string }[] }>;
  request(
    name: string,
    options: { mode?: "exclusive"; ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => unknown,
  ): Promise<unknown>;
}

export interface StoreIndexedDB {
  databases(): Promise<readonly { name?: string }[]>;
  deleteDatabase(name: string): {
    result?: unknown;
    error?: unknown;
    onsuccess: (() => void) | null;
    onerror: (() => void) | null;
    onblocked: (() => void) | null;
  };
}

/** The Cache Storage surface Reset uses: it deletes the guest cache. */
export interface StoreCaches {
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
}

export function hasHistory(options: { storage: StoreStorage }): Promise<boolean>;
/** The project record: the starter it was opened from and the replay it was loaded for, if any. */
export interface ProjectRecord {
  readonly starter: string;
  readonly replay?: string;
}
/** The project record, or null without one; refuses KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `starter-record-unreadable`. */
export function readProjectRecord(options: {
  storage: StoreStorage;
}): Promise<ProjectRecord | null>;
export function writeProjectRecord(
  options: { storage: StoreStorage },
  record: ProjectRecord,
): Promise<void>;
export function resetPending(options: { storage: StoreStorage }): Promise<boolean>;
export function waitForStoreLocks(options: {
  locks: StoreLocks;
  timeoutMs?: number;
}): Promise<string[]>;
/** A store directory at the OPFS root (`entry`) and its writer lock. */
export interface HeldStore {
  readonly entry: string;
  readonly lock: string;
}
export interface HeldProjectStores {
  readonly root: StoreDirectory;
  readonly pools: readonly HeldStore[];
  readonly sqlite: readonly HeldStore[];
  readonly pglite: readonly HeldStore[];
  readonly accounts: readonly HeldStore[];
  release(): Promise<void>;
}
export function holdProjectStores(
  options: { storage: StoreStorage; locks: StoreLocks },
  failure?: (step: string, cause: unknown) => Error,
): Promise<HeldProjectStores>;
export function resetStores(options: {
  storage: StoreStorage;
  indexedDB: StoreIndexedDB;
  locks: StoreLocks;
  caches: StoreCaches;
  resetFolders: () => Promise<Record<string, HostFolderReset>>;
}): Promise<{
  readonly folders: Record<string, HostFolderReset>;
  readonly loginLost: boolean;
}>;
