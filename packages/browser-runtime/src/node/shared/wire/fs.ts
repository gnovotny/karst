// The filesystem op set.
//
// The framing, the transports and the sequence numbering all come from ./frame.ts and
// ./message.ts — this is only the vocabulary. Sharing the pipe is the point: the hard
// part of calling out of a worker is doing it *synchronously*, and that machinery is
// expensive to build and free to reuse.

import type { FsEntry, Listing, ReaddirOpts, WireCtx } from "../vfs/entry";
import type { WireRequest } from "./message";

/**
 * One filesystem operation.
 *
 * Note what is *not* a primitive here. `exists`, `access`, `append`, `truncate`,
 * `mkdtemp`, `cp`, `rmrf` and `mkdirp` are compositions — the worker used to build
 * them out of several provider calls, which cost several round trips each. They are
 * single ops now because the host owns the whole filesystem and can compose them
 * locally, which is what keeps every `fs.*Sync` call to exactly one blocking request.
 *
 * `cp` deliberately carries no `filter`: it is a user callback living in the worker,
 * so a filtered copy stays a worker-driven walk.
 */
export type VfsCall =
  /** Verifies end-to-end interception at startup. See `NodeFsCapabilities`. */
  | { op: "probe" }
  | { op: "stat"; ctx: WireCtx; path: string }
  /** Symbolic links (Karst patch). `symlink`'s target is stored as given. */
  | { op: "lstat"; ctx: WireCtx; path: string }
  | { op: "readlink"; ctx: WireCtx; path: string }
  | { op: "realpath"; ctx: WireCtx; path: string }
  | { op: "symlink"; ctx: WireCtx; path: string; target: string }
  | { op: "access"; ctx: WireCtx; path: string }
  | { op: "exists"; ctx: WireCtx; path: string }
  | { op: "statfs"; ctx: WireCtx; path: string }
  | { op: "readdir"; ctx: WireCtx; path: string; opts?: ReaddirOpts }
  | { op: "readFile"; ctx: WireCtx; path: string }
  /** Bytes in `parts[0]`. */
  | { op: "writeFile"; ctx: WireCtx; path: string; mode?: number }
  /** Bytes in `parts[0]`. */
  | { op: "append"; ctx: WireCtx; path: string; mode?: number }
  | { op: "mkdir"; ctx: WireCtx; path: string; recursive: boolean; mode?: number }
  | { op: "chmod"; ctx: WireCtx; path: string; mode: number }
  | { op: "rm"; ctx: WireCtx; path: string; recursive: boolean; force: boolean }
  | { op: "rmrf"; ctx: WireCtx; path: string; force: boolean }
  | { op: "rename"; ctx: WireCtx; from: string; to: string }
  | {
      op: "copyFile";
      ctx: WireCtx;
      from: string;
      to: string;
      overwrite: boolean;
    }
  | {
      op: "utimes";
      ctx: WireCtx;
      path: string;
      atimeMs: number;
      mtimeMs: number;
    }
  | { op: "mkdtemp"; ctx: WireCtx; prefix: string }
  | {
      op: "cp";
      ctx: WireCtx;
      from: string;
      to: string;
      recursive: boolean;
      force: boolean;
      errorOnExist: boolean;
      dereference?: boolean;
      verbatimSymlinks?: boolean;
      preserveTimestamps?: boolean;
    }
  /**
   * A stream over a path, for `createReadStream`.
   *
   * The one fs op whose reply carries an attachment rather than a value, and therefore the
   * one that can never be synchronous: a stream is an answer that has *not* completed,
   * which is precisely what a message body cannot be.
   */
  | {
      op: "fs.openRead";
      path: string;
      start?: number;
      end?: number;
    }
  | VfsFdCall;
/**
 * The fd family.
 *
 * These exist because the handle — the fd table, the whole-file buffer, the append cursor, the
 * byte-range cache — lives next to the providers rather than in the worker. That is what makes
 * every `fs.*Sync` call exactly one blocking round trip: `writeSync` used to be three (stat,
 * readFile, writeFile) and `readvSync`/`writevSync` were one per buffer.
 *
 * It also keeps the buffer on the same side as the backend, so an `appendFileSync` in a loop
 * ships only the delta instead of pulling the whole file into the worker each time.
 */
type VfsFdCall =
  /** `flags` is normalized but not parsed: a canonical string, or an O_* bitmask. */
  /** `mode`: permission bits for a file the open creates. */
  | { op: "open"; ctx: WireCtx; path: string; flags: string | number; mode?: number }
  | { op: "close"; ctx: WireCtx; fd: number }
  | {
      op: "fdRead";
      ctx: WireCtx;
      fd: number;
      length: number;
      position: number | null;
    }
  | {
      op: "fdReadv";
      ctx: WireCtx;
      fd: number;
      lengths: number[];
      position: number | null;
    }
  /** Bytes in `parts[0]`. */
  | { op: "fdWrite"; ctx: WireCtx; fd: number; position: number | null }
  /** One part per buffer. */
  | { op: "fdWritev"; ctx: WireCtx; fd: number; position: number | null }
  | { op: "fdReadFile"; ctx: WireCtx; fd: number }
  | { op: "fdStat"; ctx: WireCtx; fd: number }
  | { op: "fdTruncate"; ctx: WireCtx; fd: number; length: number }
  | { op: "fdSync"; ctx: WireCtx; fd: number }
  | {
      op: "fdUtimes";
      ctx: WireCtx;
      fd: number;
      atimeMs: number;
      mtimeMs: number;
    };

type VfsOpName = VfsCall["op"];

/** What each op answers. Ops that return bytes carry them in `parts`, not here. */
interface VfsResults {
  probe: { proto: number; sid: string };
  stat: FsEntry;
  lstat: FsEntry;
  readlink: string;
  realpath: string;
  symlink: null;
  access: null;
  exists: boolean;
  statfs: { used: number; capacity: number };
  readdir: Listing;
  readFile: null;
  writeFile: null;
  append: null;
  mkdir: string | undefined;
  rm: null;
  chmod: null;
  rmrf: null;
  rename: null;
  copyFile: null;
  utimes: boolean;
  mkdtemp: string;
  cp: null;
  /** The stream itself is the attachment; this is only what the host knew about its size. */
  "fs.openRead": { size?: number } | null;

  // the fd family
  open: { fd: number };
  close: null;
  /** Bytes in `parts[0]`; the count is that part's length. */
  fdRead: null;
  /** One part per requested length, truncated at the first short read. */
  fdReadv: null;
  fdWrite: number;
  fdWritev: number;
  fdReadFile: null;
  fdStat: FsEntry;
  fdTruncate: null;
  fdSync: null;
  fdUtimes: boolean;
}

export type VfsResult<K extends VfsOpName> = VfsResults[K];

/**
 * Whether the synchronous transport actually works, and if not, why.
 *
 * A `reason` rather than a bare boolean because the failures are unrelated and the fix
 * differs for each — and because the alternative is reporting them all as `EIO`, which
 * is indistinguishable from a genuine I/O failure and sends people hunting the wrong
 * bug. Note that without sync fs there is no module resolution at all (the resolver is
 * synchronous end to end), so this is normally a startup error rather than a degraded
 * mode.
 */
export interface NodeFsCapabilities {
  sync: boolean;
  reason?: "proto-mismatch" | "probe-failed";
  /** Human-readable detail for the reason, when there is any. */
  detail?: string;
}

/** Everything the worker needs to reach the host filesystem, delivered with `init`. */
export interface VfsInit {
  /** Identifies this worker's session to the host. */
  sid: string;
  proto: number;
  /** Shared-memory port is the bootstrap's second attachment; requires cross-origin isolation. */
  sharedSync?: boolean;
}

/** The filesystem's request header — {@link WireRequest} carrying a {@link VfsCall}. */
export type VfsRequest = WireRequest<VfsCall>;
