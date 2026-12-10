import { type AcceptedProjectHistoryReadOnly } from "@karst/authoring/accepted-project-history";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";
import type { LockedBrowserAcceptedHistoryDatabase } from "@karst/os/browser-sqlite";
import {
  openAcceptedProjectHistoryReadOnlyInternal,
  checkpointBrowserAcceptedHistoryWalInternal,
} from "@karst/authoring/internal/accepted-history-recovery";
import { join } from "node:path";
import {
  acquireProjectMutationLease,
  verifyProjectMutationLease,
  type ProjectMutationLeaseRoot,
} from "./mutation-lease.js";

/**
 * Hold the canonical project mutation lease for the complete history reader lifetime. Under the
 * browser profile the history lives in the OPFS pool, not a Node file: the reader takes that
 * pool's exclusive lock too, so it opens only while no service process holds the stores (KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT otherwise).
 * Holding that lock, it first checkpoints and deletes a WAL a crashed service process left, with the writer
 * open and close the service process runs on restart. The read-only open never reads a WAL in the pool.
 */
export async function openProjectAcceptedHistoryReadOnly(
  project: ProjectMutationLeaseRoot,
  browserProfile?: BrowserRuntimeProfile,
): Promise<AcceptedProjectHistoryReadOnly> {
  // The browser profile's lease is the sandbox guard port the service process binds; WASIX has no abstract sockets.
  const lease = await acquireProjectMutationLease(project, undefined, browserProfile);
  const historyRoot = join(project.karstDirectory, "state", "accepted-history");
  let database: LockedBrowserAcceptedHistoryDatabase | undefined;
  let reader: AcceptedProjectHistoryReadOnly | undefined;
  const release = async (): Promise<void> => {
    try {
      await reader?.close();
    } finally {
      try {
        await database?.releaseWriter();
      } finally {
        await lease.close();
      }
    }
  };
  try {
    await verifyProjectMutationLease(project, lease);
    if (browserProfile !== undefined) {
      database = await (
        await import("@karst/os/browser-sqlite")
      ).initializeBrowserAcceptedHistoryDatabase(browserProfile, historyRoot, {});
      checkpointBrowserAcceptedHistoryWalInternal(historyRoot, database);
    }
    reader = await openAcceptedProjectHistoryReadOnlyInternal(historyRoot, database);
    await verifyProjectMutationLease(project, lease);
  } catch (error) {
    await release();
    throw error;
  }
  const openedReader = reader;
  let closed = false;
  return Object.freeze({
    ...openedReader,
    close: async () => {
      if (closed) return;
      closed = true;
      await release();
    },
  });
}
