import { sha256Hex } from "@karst/crypto";
import { close, constants, fstat, mkdir, open } from "node:fs";
import { stat as statPath, unlink as unlinkPath } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import type { ProcessLockHold, ProcessLocks } from "../index.js";

const RETRY_MS = 10;

/** The Linux abstract Unix-socket name that represents lock `name`. */
export function nodeProcessLockAddress(name: string): string {
  return "\0karst.lock." + sha256Hex(name);
}

/** macOS `O_EXLOCK` (`<sys/fcntl.h>`); Node's `fs.constants` does not export it. */
const O_EXLOCK = (constants as { readonly O_EXLOCK?: number }).O_EXLOCK ?? 0x20;

/** The flags of a darwin lock-file open: create, take the exclusive BSD lock, never wait in the kernel. */
export const DARWIN_LOCK_OPEN_FLAGS =
  constants.O_RDWR | constants.O_CREAT | O_EXLOCK | constants.O_NONBLOCK;

/** A file's device and inode, which name it while any descriptor keeps it open. */
export interface DarwinLockFileIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
}

/** The file calls the darwin locks make; a Linux test substitutes them, since only macOS honors `O_EXLOCK`. */
export interface DarwinLockFiles {
  /** The per-user directory of lock files. */
  readonly directory: string;
  readonly mkdir: (path: string) => Promise<void>;
  readonly open: (path: string, flags: number, mode: number) => Promise<number>;
  readonly close: (fd: number) => Promise<void>;
  readonly fstat: (fd: number) => Promise<DarwinLockFileIdentity>;
  /** Rejects `ENOENT` when no file is at `path`. */
  readonly stat: (path: string) => Promise<DarwinLockFileIdentity>;
  readonly unlink: (path: string) => Promise<void>;
}

const openFile = promisify(open);
const closeFile = promisify(close);
const makeDirectory = promisify(mkdir);
const statDescriptor = (fd: number): Promise<DarwinLockFileIdentity> =>
  new Promise((resolve, reject) =>
    fstat(fd, { bigint: true }, (error, stats) =>
      error === null ? resolve(stats) : reject(error),
    ),
  );

/**
 * Lock files under the password-database home, not `$HOME`: a child launched with another `HOME`
 * still meets the same files. Not `/tmp`: macOS's daily `periodic` job deletes files there unread
 * for three days, and a holder's deleted file would let a second process lock a new inode.
 */
export const nodeDarwinLockFiles: DarwinLockFiles = Object.freeze({
  get directory(): string {
    return join(userInfo().homedir, ".local", "share", "karst", "locks");
  },
  mkdir: async (path: string): Promise<void> => {
    await makeDirectory(path, { recursive: true, mode: 0o700 });
  },
  open: (path: string, flags: number, mode: number): Promise<number> => openFile(path, flags, mode),
  close: (fd: number): Promise<void> => closeFile(fd),
  fstat: statDescriptor,
  stat: (path: string): Promise<DarwinLockFileIdentity> => statPath(path, { bigint: true }),
  unlink: (path: string): Promise<void> => unlinkPath(path),
});

type Attempt = () => Promise<ProcessLockHold | undefined>;

async function retryUntil(waitMs: number, attempt: Attempt): Promise<ProcessLockHold | undefined> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const hold = await attempt();
    if (hold !== undefined) return hold;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return undefined;
    await new Promise((resolve) => setTimeout(resolve, Math.min(RETRY_MS, remaining)));
  }
}

function bind(address: string): Promise<Server> {
  const server = createServer((connection) => connection.destroy());
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve(server);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(address);
  });
}

/**
 * Linux: each lock is a listening abstract Unix socket. The kernel allows one listener per name
 * and removes the name when the listener closes or its process ends, including on a crash, so a
 * dead holder never leaves a lock behind. Abstract names have no filesystem node to clean up.
 * The listener is unreferenced: a held lock does not keep the process alive.
 */
async function abstractSocketHold(name: string): Promise<ProcessLockHold | undefined> {
  let server: Server;
  try {
    server = await bind(nodeProcessLockAddress(name));
  } catch (error) {
    if ((error as { code?: unknown }).code === "EADDRINUSE") return undefined;
    throw error;
  }
  server.unref();
  let released = false;
  let closing: Promise<void> | undefined;
  return Object.freeze({
    get held(): boolean {
      return !released && server.listening;
    },
    release(): Promise<void> {
      released = true;
      closing ??= new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      });
      return closing;
    },
  });
}

/**
 * macOS: each lock is a BSD `flock` lock that `open(O_EXLOCK | O_NONBLOCK)` takes on the file
 * `<directory>/<sha256(name)>` it opens; a held lock answers `EAGAIN`. The kernel drops it when the
 * descriptor closes or the process ends. libuv opens with `O_CLOEXEC`, so a spawned child never
 * inherits a hold. The descriptor is a raw number, which Node never closes on garbage collection;
 * a Worker's raw descriptors close when it ends (`trackUnmanagedFds`, on by default), so a lock a
 * dead authoring thread held frees as the Linux listener does.
 *
 * Release deletes the file while the lock is still held, then closes, so the directory keeps one
 * file per held lock, not one per name ever locked. `open` finds the file before it locks it, so a
 * contender can lock a file a holder unlinked in between, beside a third process that holds the new
 * file at the path. An acquisition therefore holds only when the locked descriptor's dev/ino is
 * still the file at the path; otherwise it closes and answers held, which it was during the
 * attempt. Only a verified holder unlinks, and its open descriptor keeps the inode number from
 * reuse, so a match is that file. A file a dead holder left is locked, verified and deleted like
 * any other.
 */
function exclusiveLockFiles(files: DarwinLockFiles): (name: string) => Attempt {
  let directory: Promise<string> | undefined;
  const ensureDirectory = (): Promise<string> => {
    const path = files.directory;
    directory ??= files.mkdir(path).then(
      () => path,
      (error: unknown) => {
        directory = undefined;
        throw error;
      },
    );
    return directory;
  };
  const openLock = async (
    fileName: string,
    remade = false,
  ): Promise<{ readonly fd: number; readonly path: string } | undefined> => {
    const path = join(await ensureDirectory(), fileName);
    try {
      return { fd: await files.open(path, DARWIN_LOCK_OPEN_FLAGS, 0o600), path };
    } catch (error) {
      const code = errorCode(error);
      if (code === "EAGAIN" || code === "EWOULDBLOCK") return undefined;
      // The directory was removed since it was made: make it once more.
      if (code === "ENOENT" && !remade) {
        directory = undefined;
        return openLock(fileName, true);
      }
      throw error;
    }
  };
  /** Whether `locked` is still the file at `path`. */
  const linkedAt = async (locked: DarwinLockFileIdentity, path: string): Promise<boolean> => {
    try {
      const linked = await files.stat(path);
      return linked.dev === locked.dev && linked.ino === locked.ino;
    } catch (error) {
      if (errorCode(error) === "ENOENT") return false;
      throw error;
    }
  };
  return (name) => async () => {
    const opened = await openLock(sha256Hex(name));
    if (opened === undefined) return undefined;
    const { fd, path } = opened;
    let locked: DarwinLockFileIdentity;
    let current: boolean;
    try {
      locked = await files.fstat(fd);
      current = await linkedAt(locked, path);
    } catch (error) {
      await files.close(fd);
      throw error;
    }
    if (!current) {
      await files.close(fd);
      return undefined;
    }
    let released = false;
    let closing: Promise<void> | undefined;
    // If something outside Karst removed the file and another holder made a new one, deleting
    // that one would let a third lock beside it; this lock's own file is the only one it deletes.
    const unlinkThenClose = async (): Promise<void> => {
      try {
        if (await linkedAt(locked, path)) await files.unlink(path);
      } catch (error) {
        if (errorCode(error) !== "ENOENT") {
          await files.close(fd);
          throw error;
        }
      }
      await files.close(fd);
    };
    return Object.freeze({
      get held(): boolean {
        return !released;
      },
      release(): Promise<void> {
        released = true;
        closing ??= unlinkThenClose();
        return closing;
      },
    });
  };
}

function errorCode(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

/** `ProcessLocks` for `platform`: abstract sockets on Linux, `O_EXLOCK` lock files on macOS. */
export function createNodeProcessLocks(
  platform: NodeJS.Platform = process.platform,
  darwinFiles: DarwinLockFiles = nodeDarwinLockFiles,
): ProcessLocks {
  const attemptFor =
    platform === "linux"
      ? (name: string): Attempt =>
          () =>
            abstractSocketHold(name)
      : platform === "darwin"
        ? exclusiveLockFiles(darwinFiles)
        : undefined;
  return Object.freeze({
    async acquire(
      name: string,
      options: { readonly waitMs?: number } = {},
    ): Promise<ProcessLockHold | undefined> {
      const waitMs = options.waitMs ?? 0;
      if (!Number.isFinite(waitMs) || waitMs < 0)
        throw new TypeError("process lock waitMs must be a finite non-negative number");
      if (attemptFor === undefined) {
        throw Object.assign(new Error("process locks require Linux or macOS"), {
          code: "ENOTSUP",
        });
      }
      return retryUntil(waitMs, attemptFor(name));
    },
  });
}

export const nodeProcessLocks: ProcessLocks = createNodeProcessLocks();
