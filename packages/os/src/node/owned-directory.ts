import { link, open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";

import type { OwnedDirectory, OwnedDirectoryHandle } from "../index.js";
import { createPathOwnedDirectory } from "../path-owned-directory.js";
import { nodeProcessLocks } from "./locks.js";

const directoryPath = (directory: OwnedDirectoryHandle): string => `/proc/self/fd/${directory.fd}`;

/** How long a no-replace publication waits for another writer's `karst/publish/` lock. */
const PUBLISH_WAIT_MS = 30_000;

/**
 * Linux `/proc/self/fd/<fd>` resolution: the kernel resolves the held descriptor, so every name
 * is looked up inside the exact directory the caller opened. `O_NOFOLLOW` in the caller's flags
 * applies to the final component and is passed through unchanged.
 */
const procOwnedDirectory: OwnedDirectory = Object.freeze({
  resolvesThroughDescriptor: true,
  openPath: (path: string, flags: number, mode?: number): Promise<FileHandle> =>
    open(path, flags, mode),
  directoryPath,
  pathWithin: (directory: OwnedDirectoryHandle, name: string): string =>
    join(directoryPath(directory), name),
  open: (
    directory: OwnedDirectoryHandle,
    name: string,
    flags: number,
    mode?: number,
  ): Promise<FileHandle> => open(join(directoryPath(directory), name), flags, mode),
  async publishNoReplace(
    directory: OwnedDirectoryHandle,
    sourceName: string,
    destinationName: string,
  ): Promise<"linked"> {
    await link(
      join(directoryPath(directory), sourceName),
      join(directoryPath(directory), destinationName),
    );
    return "linked";
  },
});

/**
 * `/proc/self/fd` on Linux. macOS has neither `/proc` nor a walkable `/dev/fd/<n>`, and Node has
 * no `openat`: there the port retains the opened path, so an ancestor replaced after the open
 * redirects later names. The disposable dogfood trust class does not owe that immunity.
 */
export function createNodeOwnedDirectory(
  platform: NodeJS.Platform = process.platform,
): OwnedDirectory {
  return platform === "darwin"
    ? createPathOwnedDirectory(nodeProcessLocks, PUBLISH_WAIT_MS)
    : procOwnedDirectory;
}

export const nodeOwnedDirectory: OwnedDirectory = createNodeOwnedDirectory();
