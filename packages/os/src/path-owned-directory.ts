import { constants } from "node:fs";
import { lstat, open, realpath, rename, type FileHandle } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { OwnedDirectory, OwnedDirectoryHandle, ProcessLocks } from "./index.js";

/**
 * A path-retaining `OwnedDirectory`: the browser runtime's (its filesystem has no usable hard
 * links) and macOS's (no `/proc/self/fd`). No-replace publication holds `karst/publish/<destination>` across the absent-name check and
 * atomic rename, serializing Karst writers and consuming the complete source. Parent components
 * are not re-verified in the single-project sandbox; final caller flags remain exact.
 */
export function createPathOwnedDirectory(
  locks: ProcessLocks,
  publishWaitMs: number,
): OwnedDirectory {
  const paths = new WeakMap<OwnedDirectoryHandle, string>();

  const directoryPath = (directory: OwnedDirectoryHandle): string => {
    const path = paths.get(directory);
    if (path === undefined || directory.fd < 0) {
      throw Object.assign(
        new Error("sandbox directory handle is not open through the selected port"),
        { code: "EBADF" },
      );
    }
    return path;
  };

  const openPath = async (path: string, flags: number, mode?: number): Promise<FileHandle> => {
    const exact = resolve(path);
    const file = await open(exact, flags, mode);
    paths.set(file, exact);
    if ((flags & constants.O_DIRECTORY) !== 0) {
      const sync = file.sync.bind(file);
      file.sync = async (): Promise<void> => {
        try {
          await sync();
        } catch (error) {
          // A memory-backed directory can reject fsync with EISDIR. File bytes still
          // sync before atomic rename; accepted history uses its synchronous OPFS store.
          if (
            !(
              typeof error === "object" &&
              error !== null &&
              "code" in error &&
              error.code === "EISDIR"
            )
          )
            throw error;
        }
      };
    }
    return file;
  };

  return Object.freeze({
    resolvesThroughDescriptor: false,
    openPath,
    directoryPath,
    pathWithin: (directory: OwnedDirectoryHandle, name: string): string =>
      join(directoryPath(directory), name),
    open: (
      directory: OwnedDirectoryHandle,
      name: string,
      flags: number,
      mode?: number,
    ): Promise<FileHandle> => openPath(join(directoryPath(directory), name), flags, mode),
    async publishNoReplace(
      directory: OwnedDirectoryHandle,
      sourceName: string,
      destinationName: string,
    ): Promise<"moved"> {
      const parent = await realpath(directoryPath(directory));
      const source = join(parent, sourceName);
      const destination = join(parent, destinationName);
      const hold = await locks.acquire(`karst/publish/${destination}`, { waitMs: publishWaitMs });
      if (hold === undefined) {
        throw Object.assign(
          new Error(`publication lock for ${destination} is still held after ${publishWaitMs} ms`),
          { code: "EBUSY" },
        );
      }
      try {
        try {
          await lstat(destination);
          throw Object.assign(new Error("immutable destination already exists"), {
            code: "EEXIST",
          });
        } catch (error) {
          if (
            !(
              typeof error === "object" &&
              error !== null &&
              "code" in error &&
              error.code === "ENOENT"
            )
          )
            throw error;
        }
        await rename(source, destination);
        return "moved";
      } finally {
        await hold.release();
      }
    },
  });
}
