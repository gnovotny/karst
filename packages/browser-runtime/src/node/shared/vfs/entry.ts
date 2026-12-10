export interface FsEntry {
  path: string;
  name: string;
  uid: string;
  isDir: boolean;
  isSymlink: boolean;
  /** A symbolic link's target, exactly as it was created (Karst patch). Only on a link. */
  target?: string;
  size: number;
  modifiedMs: number;
  createdMs: number;
  accessedMs: number;
  /** Permission bits (Karst patch); absent where the backend has none. */
  mode?: number;
  /** Last change to content or metadata, node's `ctime`; absent where the backend has none. */
  changedMs?: number;
}

export interface ReaddirOpts {
  recursive?: boolean;
  depth?: number;
  /** Stop once this many entries have accumulated. */
  maxEntries?: number;
}

export interface Listing {
  entries: FsEntry[];
  /**
   * Whether the listing is *exhaustive*. A walk cut short by `maxEntries` is a
   * valid prefix but not a complete picture, and the difference is load-bearing:
   * "this directory contains nothing else" is what lets a later miss under it be
   * answered as ENOENT without a round trip. Anything deriving a negative from a
   * listing must check this first.
   */
  complete: boolean;
  /**
   * The listed directory's path with every link resolved (Karst patch), set by the facade.
   * The entries are named under the path that was asked about, so they are real paths only
   * when this equals it.
   */
  real?: string;
}

/**
 * Per-operation context, threaded across the boundary with every call.
 *
 * Explicit rather than reconstructed by a `catch` upstream, because a backend's
 * error translation bakes the syscall and path into the *message string* — so
 * decorating an error after the fact would mean re-rendering it, and the worker
 * would have to re-derive a message the host already composed.
 */
export interface WireCtx {
  /** node's syscall name, for `err.syscall` and the message: "stat", "scandir", "open", "unlink", … */
  readonly syscall: string;
  /**
   * The path as the caller spelled it, which is not the path the provider is
   * working on. A zip mounted at `/p/node_modules` that fails on its local
   * `/lodash/index.js` has to report `'/p/node_modules/lodash/index.js'`, or the
   * error names a path that does not exist from the caller's point of view.
   */
  readonly reportPath: string;
  /** The second path of a two-path syscall, for the error (`symlink`'s link path). */
  readonly dest?: string;
}
