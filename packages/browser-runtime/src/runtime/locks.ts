// browser runtime locks: Web Locks, which the browser releases when the
// holding Worker ends, and the activation lock built on them.
import { fstatSync } from "node:fs";

import {
  ActivationLockUnavailableError,
  type ActivationLock,
  type ActivationLockHold,
  type ProcessLockHold,
  type ProcessLocks,
} from "@karst/os";
import { hold as holdEventLoop } from "./hold.js";

/** The `navigator.locks` subset these locks use. */
export interface WebLockManager {
  request(
    name: string,
    options: {
      readonly mode: "exclusive";
      readonly ifAvailable?: boolean;
      readonly signal?: AbortSignal;
    },
    callback: (lock: unknown) => Promise<void>,
  ): Promise<unknown>;
}

/**
 * Exclusive Web Locks. `waitMs` 0 requests with `ifAvailable`; a positive wait requests with
 * `AbortSignal.timeout(waitMs)`. A `null` grant or a timed-out wait resolves `undefined`. The grant
 * callback's promise settles on `release()`, so the lock is held until then or until the holding
 * Worker ends. A pending wait and a pending release hold the event loop, which browser-node does
 * not count as live work; a granted lock does not, as a held native lock does not. Web Locks are
 * origin-scoped, so a name also excludes a second tab.
 */
export function createWebProcessLocks(
  manager: () => WebLockManager,
  hold: () => () => void = holdEventLoop,
): ProcessLocks {
  return Object.freeze({
    acquire(
      name: string,
      options: { readonly waitMs?: number } = {},
    ): Promise<ProcessLockHold | undefined> {
      const waitMs = options.waitMs ?? 0;
      if (!Number.isFinite(waitMs) || waitMs < 0) {
        return Promise.reject(
          new TypeError("process lock waitMs must be a finite non-negative number"),
        );
      }
      return new Promise((resolve, reject) => {
        const releaseLoop = hold();
        let held = false;
        let settleGrant!: () => void;
        const granted = new Promise<void>((resolveGrant) => {
          settleGrant = resolveGrant;
        });
        let request: Promise<unknown>;
        const lockHold: ProcessLockHold = Object.freeze({
          get held(): boolean {
            return held;
          },
          async release(): Promise<void> {
            held = false;
            settleGrant();
            // The browser releases the lock asynchronously; the wait is pending browser work.
            const releasing = hold();
            try {
              await request.then(
                () => undefined,
                () => undefined,
              );
            } finally {
              releasing();
            }
          },
        });
        try {
          request = manager().request(
            name,
            waitMs > 0
              ? { mode: "exclusive", signal: AbortSignal.timeout(waitMs) }
              : { mode: "exclusive", ifAvailable: true },
            (lock) => {
              releaseLoop();
              if (lock === null) {
                resolve(undefined);
                return Promise.resolve();
              }
              held = true;
              resolve(lockHold);
              return granted;
            },
          );
        } catch (error) {
          releaseLoop();
          reject(error);
          return;
        }
        request.then(
          () => {
            held = false;
          },
          (error: unknown) => {
            held = false;
            releaseLoop();
            const errorName = (error as { name?: unknown } | null)?.name;
            // Chrome rejects an aborted wait with the signal's reason (TimeoutError); older engines
            // with AbortError. Either means the wait ended without a grant.
            if (errorName === "AbortError" || errorName === "TimeoutError") resolve(undefined);
            else reject(error);
          },
        );
      });
    },
  });
}

function navigatorLocks(): WebLockManager {
  const locks = (globalThis as { navigator?: { locks?: WebLockManager } }).navigator?.locks;
  if (locks === undefined) throw new Error("Web Locks are unavailable in this Worker");
  return locks;
}

export const webProcessLocks: ProcessLocks = createWebProcessLocks(navigatorLocks);

/**
 * An `ActivationLock` over process locks: the lock `karst/activation/<dev>:<ino>` of the open
 * lock file, waited for up to `timeoutSeconds`. The caller still owns and closes the file.
 */
export function createLockedActivationLock(locks: ProcessLocks): ActivationLock {
  return Object.freeze({
    async acquire(
      file: { readonly fd: number },
      options: { readonly timeoutSeconds: number },
    ): Promise<ActivationLockHold> {
      if (!Number.isFinite(options.timeoutSeconds) || options.timeoutSeconds < 0) {
        throw new ActivationLockUnavailableError("activation lock timeout is invalid");
      }
      let hold: ProcessLockHold | undefined;
      try {
        const stat = fstatSync(file.fd);
        if (![stat.dev, stat.ino].every((value) => Number.isInteger(value) && value >= 0)) {
          throw new ActivationLockUnavailableError("activation lock file identity is unavailable");
        }
        hold = await locks.acquire(`karst/activation/${stat.dev}:${stat.ino}`, {
          waitMs: options.timeoutSeconds * 1_000,
        });
      } catch (error) {
        throw error instanceof ActivationLockUnavailableError
          ? error
          : new ActivationLockUnavailableError(undefined, { cause: error });
      }
      if (hold === undefined) throw new ActivationLockUnavailableError();
      const acquired = hold;
      return Object.freeze({ release: () => acquired.release() });
    },
  });
}

/** The browser runtime's `nodeActivationLock`. */
export const webActivationLock: ActivationLock = createLockedActivationLock(webProcessLocks);
