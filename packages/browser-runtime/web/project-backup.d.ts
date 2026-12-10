import type { FolderBackup } from "./host-folder-volume.js";
import type { HeldProjectStores } from "./stores.js";

export const BACKUP_SCHEMA: "karst.browser-backup.v1";
export const BACKUP_MANIFEST: "karst-backup.json";
export const BACKUP_EXCLUDED: readonly string[];
export const SAH_HEADER_BYTES: number;

export type SahPoolEntry =
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "free" }
  | { readonly kind: "unreadable"; readonly reason: "short" | "digest" | "path" };
export function sahPoolEntry(header: Uint8Array): SahPoolEntry;

export interface SqliteFormat {
  readonly userVersion: number;
  readonly applicationId: number;
}
export function sqliteHeaderFormat(bytes: Uint8Array): SqliteFormat | undefined;

export interface BackupFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}
export interface BackupUnreadable {
  readonly path: string;
  readonly reason: string;
}
export type BackupRegistries = Readonly<
  Partial<Record<"sqlite" | "pglite", readonly (readonly [unknown, unknown])[]>>
>;
export interface BackupManifest {
  readonly schema: "karst.browser-backup.v1";
  readonly createdAt: string;
  /** Download backup. */
  readonly reason: "download";
  readonly imageVersion: string;
  readonly sourceCommit?: string;
  readonly starter: string | null;
  readonly formats: { readonly history?: SqliteFormat };
  readonly registries: BackupRegistries;
  readonly files: readonly BackupFile[];
  readonly unreadable: readonly BackupUnreadable[];
  readonly excluded: readonly string[];
  /** Secrets are in the archive, read or raw. */
  readonly secrets: boolean;
  /** The reset marker existed: a Reset began and did not finish. */
  readonly resetPending: boolean;
}
export function backupManifest(input: {
  createdAt: Date;
  reason: "download";
  imageVersion: string;
  sourceCommit?: string | undefined;
  starter: string | null;
  files: readonly BackupFile[];
  unreadable: readonly BackupUnreadable[];
  registries: BackupRegistries;
  formats: { readonly history?: SqliteFormat };
  excluded: readonly string[];
  resetPending: boolean;
}): BackupManifest;

/** fflate `zipSync` entries. */
export type ZipEntries = Record<string, [Uint8Array, { mtime: Date }]>;
export function backupEntries(
  files: ReadonlyMap<string, Uint8Array>,
  manifest: BackupManifest,
): ZipEntries;
export function backupArchiveName(starter: string | null, date: Date): string;

/** A project read from storage, before it is archived. */
export interface ProjectBackupRead {
  files: Map<string, Uint8Array>;
  unreadable: BackupUnreadable[];
  registries: BackupRegistries;
  resetPending: boolean;
}
export function readProjectBackup(options: {
  held: HeldProjectStores;
  indexedDB: IDBFactory;
  backupFolders: () => Promise<Record<string, FolderBackup>>;
}): Promise<ProjectBackupRead>;

export function archiveProjectBackup(
  read: ProjectBackupRead,
  options: {
    zipSync: (entries: ZipEntries, options: { level: 6 }) => Uint8Array;
    context: {
      reason: "download";
      imageVersion: string;
      sourceCommit?: string | undefined;
      starter: string | null;
      now: () => Date;
    };
  },
): Promise<{ name: string; bytes: Uint8Array; manifest: BackupManifest }>;

export function buildProjectBackup(options: {
  holdStores: () => Promise<HeldProjectStores>;
  indexedDB: IDBFactory;
  backupFolders: () => Promise<Record<string, FolderBackup>>;
  zipSync: (entries: ZipEntries, options: { level: number }) => Uint8Array;
  context: {
    imageVersion: string;
    sourceCommit?: string | undefined;
    starter: string | null;
    now: () => Date;
  };
}): Promise<{ name: string; bytes: Uint8Array; manifest: BackupManifest }>;
