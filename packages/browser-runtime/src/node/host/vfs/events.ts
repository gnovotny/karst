/**
 * Where a provider reports its own mutations, by absolute path. `NodeVfs` counts the ones that
 * can change what `node_modules` paths are in each worker's tree generation (`watchGeneration`),
 * so a worker's resolver stops answering from listings the mutation made stale.
 */
export interface FsEvents {
  /**
   * A file's contents changed. Used for writes even when the file was just created:
   * nothing on the write path stats first, so a create and an update cannot be told
   * apart without an extra round trip.
   */
  write(path: string): void;
  add(path: string): void;
  remove(path: string): void;
  move(oldPath: string, path: string): void;
}

/** For a provider built outside a session — tests, and the host reading its own mount. */
export const NO_EVENTS: FsEvents = {
  write() {},
  add() {},
  remove() {},
  move() {},
};
