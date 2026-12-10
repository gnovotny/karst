import { randomToken } from "@karst/crypto";

import type { ProcessLockHold, ProcessLocks } from "@karst/os";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";
import { errorDetail } from "@karst/authoring-surface/project-diagnostic";
import { mutationLeaseHostFailed, mutationLeaseRefused } from "./diagnostics.js";
import type { ProjectMutationLease, ProjectMutationLeaseRoot } from "./mutation-lease.js";
import { projectIpcPaths } from "./project-ipc-paths.js";

interface LockedLeaseState {
  readonly root: string;
  readonly socketPath: string;
  readonly hold: ProcessLockHold;
  closed: boolean;
}

const lockedLeases = new WeakMap<ProjectMutationLease, LockedLeaseState>();
let acquisitions = 0;

/**
 * How long an acquisition waits for a held lock before it refuses. A terminated Worker's Web Locks
 * stay held 2-4 s after it ends, so a service restarted in the same process after its authoring
 * thread died finds the lease still held for that long.
 */
export const LOCKED_MUTATION_LEASE_WAIT_MS = 6_000;

export function isLockedProjectMutationLease(lease: ProjectMutationLease): boolean {
  return lockedLeases.has(lease);
}

/** `alias` closes through `lease`, so it verifies as the same lock hold. */
export function aliasLockedProjectMutationLease(
  alias: ProjectMutationLease,
  lease: ProjectMutationLease,
): void {
  const state = lockedLeases.get(lease);
  if (state !== undefined) lockedLeases.set(alias, state);
}

/**
 * The browser-profile and macOS mutation lease is the process lock `karst/mutation-lease/<root>`,
 * waited for up to `waitMs`. The runtime releases the lock when its holder ends, so there is no
 * stale state to recover.
 * `socketPath` is nominal (no file is created at it): the address `projectIpcPaths` names for
 * `browserProfile`, so the service's endpoint check agrees with it when a long root on macOS
 * moves the sockets.
 * `identity.ino` is this process's acquisition ordinal, which keeps exact-lease queues distinct
 * across successive acquisitions.
 */
export async function acquireLockedProjectMutationLease(
  project: ProjectMutationLeaseRoot,
  locks: ProcessLocks,
  waitMs = LOCKED_MUTATION_LEASE_WAIT_MS,
  browserProfile?: BrowserRuntimeProfile,
): Promise<ProjectMutationLease> {
  const socketPath = projectIpcPaths(project, browserProfile).mutationSocketPath;
  let hold: ProcessLockHold | undefined;
  try {
    hold = await locks.acquire(`karst/mutation-lease/${project.root}`, { waitMs });
  } catch (error) {
    throw mutationLeaseHostFailed(socketPath, "bind-failed", errorDetail(error), error);
  }
  if (hold === undefined) {
    throw mutationLeaseRefused(
      socketPath,
      "held",
      "another live project service holds this canonical root's mutation lock",
    );
  }
  const acquired = hold;
  const state: LockedLeaseState = { root: project.root, socketPath, hold: acquired, closed: false };
  let closePromise: Promise<void> | undefined;
  const lease: ProjectMutationLease = Object.freeze({
    root: project.root,
    socketPath,
    identity: Object.freeze({ dev: 0, ino: ++acquisitions }),
    ownershipToken: randomToken(4, "hex"),
    close(): Promise<void> {
      closePromise ??= (async () => {
        state.closed = true;
        try {
          await acquired.release();
        } catch (error) {
          throw mutationLeaseHostFailed(socketPath, "cleanup-failed", errorDetail(error), error);
        }
      })();
      return closePromise;
    },
  });
  lockedLeases.set(lease, state);
  return lease;
}

/**
 * The lease is live for `project` while its lock is held and it is not closed. The native lease
 * re-observes its socket node in case it was replaced; a process lock has no node to replace and
 * cannot be taken from its holder, so there is nothing more to check.
 */
export function verifyLockedProjectMutationLease(
  project: ProjectMutationLeaseRoot,
  lease: ProjectMutationLease,
): void {
  const state = lockedLeases.get(lease);
  if (
    state === undefined ||
    state.closed ||
    state.root !== project.root ||
    lease.root !== project.root ||
    lease.socketPath !== state.socketPath ||
    !state.hold.held
  ) {
    throw mutationLeaseHostFailed(
      lease.socketPath,
      "publication-mismatch",
      "locked mutation lease is not live",
    );
  }
}
