import type { HostFolderMount, HostFolderWorker, StorageFolderDiagnostic } from "./host-folders.js";

/** browser-node's `VfsProvider`, as far as a folder implements it (paths mount-local). */
export interface FolderProvider {
  readonly name: string;
  stat(ctx: FolderCallContext, path: string): Promise<unknown>;
  readdir(
    ctx: FolderCallContext,
    path: string,
    opts?: { recursive?: boolean; depth?: number },
  ): Promise<unknown>;
  readFile(ctx: FolderCallContext, path: string): Promise<Uint8Array>;
  readRange(
    ctx: FolderCallContext,
    path: string,
    offset: number,
    length: number,
  ): Promise<Uint8Array>;
  writeFile(ctx: FolderCallContext, path: string, data: Uint8Array, mode?: number): Promise<void>;
  append(ctx: FolderCallContext, path: string, data: Uint8Array, mode?: number): Promise<void>;
  mkdir(
    ctx: FolderCallContext,
    path: string,
    opts: { recursive: boolean; mode?: number },
  ): Promise<string | undefined>;
  rm(
    ctx: FolderCallContext,
    path: string,
    opts: { recursive: boolean; force: boolean },
  ): Promise<void>;
  rename(ctx: FolderCallContext, from: string, to: string): Promise<void>;
  utimes(ctx: FolderCallContext, path: string, atimeMs: number, mtimeMs: number): Promise<boolean>;
}

/** A pack's header (`folder-packs.js`): `[path, size]` per file; the bytes start at `dataOffset`. */
export interface PackHeader {
  readonly files: readonly (readonly [string, number])[];
  readonly mtime: number;
  readonly dataOffset: number;
}

/** A folder's packs, by name. */
export interface FolderPacks {
  /** Throws EIO once the folder Worker failed. */
  check(ctx: FolderCallContext): void;
  list(ctx: FolderCallContext): Promise<string[]>;
  index(ctx: FolderCallContext, pack: string): Promise<PackHeader>;
  read(ctx: FolderCallContext, pack: string, offset: number, length: number): Promise<Uint8Array>;
  write(ctx: FolderCallContext, pack: string, data: Uint8Array): Promise<void>;
  remove(ctx: FolderCallContext, pack: string): Promise<void>;
}

export interface FolderCallContext {
  readonly syscall: string;
  readonly reportPath: string;
}

export interface Folders {
  /** One per folder: `vfs.mount(path, provider)`. */
  readonly mounts: readonly {
    readonly path: string;
    readonly mountId: number;
    readonly provider: (mount: { prefix: string; events?: unknown }) => FolderProvider & {
      /** Throws EIO once the folder broke or its Worker failed: asked before answering kept bytes. */
      check(ctx: FolderCallContext): void;
      readonly packs: FolderPacks;
    };
  }[];
  /** Closes the folders and releases their Web Locks; rejects with KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `teardown-failed` when a final flush failed. */
  close(): Promise<void>;
}

export function startFolders(options?: {
  mounts?: readonly HostFolderMount[];
  root?: string;
  onDiagnostic?: (diagnostic: StorageFolderDiagnostic) => void;
  /** browser-node's `fsError`, so refusals carry node's message format. */
  fsError?: (
    code: string,
    ctx: { syscall?: string; reportPath?: string; message?: string },
  ) => Error;
  workerUrl?: string;
  createWorker?: (url: string) => HostFolderWorker;
  callTimeoutMs?: number;
  closeTimeoutMs?: number;
}): Promise<Folders>;

export function mountFolders(
  vfs: {
    mount(root: string, provider: (mount: { prefix: string; events?: unknown }) => unknown): void;
  },
  folders: Folders,
  parents: readonly (readonly [string, { mkdirp(path: string): unknown }])[],
  routes?: Readonly<
    Record<
      string,
      (
        folder: Folders["mounts"][number]["provider"],
      ) => (mount: { prefix: string; events?: unknown }) => unknown
    >
  >,
): void;
