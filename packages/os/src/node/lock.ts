import { spawn } from "node:child_process";

import {
  ActivationLockUnavailableError,
  type ActivationLock,
  type ActivationLockHold,
} from "../index.js";

/**
 * `flock(1)` holding the caller's lock file, inherited as descriptor 3. `--no-fork` execs a Node
 * sentinel that owns the lock until its stdin ends, so the lock is released by `release()` or by
 * the death of either process — never left behind.
 */
export const nodeActivationLock: ActivationLock = Object.freeze({
  async acquire(
    file: { readonly fd: number },
    options: { readonly timeoutSeconds: number },
  ): Promise<ActivationLockHold> {
    const child = spawn(
      "flock",
      [
        "--exclusive",
        "--timeout",
        String(options.timeoutSeconds),
        "--no-fork",
        "/proc/self/fd/3",
        process.execPath,
        "-e",
        'process.stdout.write("ready\\n");process.stdin.resume();',
      ],
      { stdio: ["pipe", "pipe", "pipe", file.fd] },
    );
    const exited = new Promise<void>((resolveExit) => {
      child.once("exit", () => resolveExit());
      child.once("error", () => resolveExit());
    });
    try {
      await new Promise<void>((ready, reject) => {
        let output = "";
        child.stdout!.on("data", (chunk: Buffer) => {
          output += chunk.toString();
          if (output === "ready\n") ready();
        });
        child.once("error", reject);
        child.once("exit", () => reject(new ActivationLockUnavailableError()));
      });
    } catch (error) {
      child.stdin!.end();
      await exited;
      throw error instanceof ActivationLockUnavailableError
        ? error
        : new ActivationLockUnavailableError(undefined, { cause: error });
    }
    return Object.freeze({
      async release(): Promise<void> {
        child.stdin!.end();
        await exited;
      },
    });
  },
});
