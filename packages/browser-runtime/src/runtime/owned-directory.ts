import type { OwnedDirectory } from "@karst/os";
import { createPathOwnedDirectory } from "@karst/os/path-owned-directory";
import { webProcessLocks } from "./locks.js";

/** Concurrent image publications wait for each other's short-lived `karst/publish/` locks. */
const PUBLISH_WAIT_MS = 30_000;

/**
 * The browser runtime's `nodeOwnedDirectory`: path-retaining, with no-replace publication under the
 * Web Lock `karst/publish/<destination>` (the browser-node memory VFS has no hard links).
 */
export const ownedDirectory: OwnedDirectory = createPathOwnedDirectory(
  webProcessLocks,
  PUBLISH_WAIT_MS,
);
