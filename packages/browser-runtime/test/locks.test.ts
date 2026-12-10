import { constants } from "node:fs";
import { mkdtemp, open, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActivationLockUnavailableError } from "@karst/os";
import { afterEach, describe, expect, it } from "vitest";

import {
  createLockedActivationLock,
  createWebProcessLocks,
  webProcessLocks,
  type WebLockManager,
} from "../src/runtime/locks.js";
import { ownedDirectory } from "../src/runtime/owned-directory.js";

interface Waiter {
  readonly client: number;
  grant(): void;
  drop(): void;
}

/**
 * An in-memory `navigator.locks`: exclusive grants in request order, `ifAvailable`, abort by
 * signal with its reason, and `end(client)`, which releases what a terminated Worker held.
 */
class FakeLocks {
  readonly requested: string[] = [];
  readonly #held = new Map<string, { readonly client: number; finish(): void }>();
  readonly #waiting = new Map<string, Waiter[]>();

  client(client: number): WebLockManager {
    return { request: (name, options, callback) => this.#request(client, name, options, callback) };
  }

  end(client: number): void {
    for (const [name, queue] of this.#waiting) {
      for (const waiter of queue.filter((entry) => entry.client === client)) waiter.drop();
      this.#waiting.set(
        name,
        queue.filter((entry) => entry.client !== client),
      );
    }
    for (const entry of [...this.#held.values()]) if (entry.client === client) entry.finish();
  }

  #request(
    client: number,
    name: string,
    options: { readonly ifAvailable?: boolean; readonly signal?: AbortSignal },
    callback: (lock: unknown) => Promise<void>,
  ): Promise<unknown> {
    this.requested.push(name);
    return new Promise((resolve, reject) => {
      const grant = (): void => {
        let finished = false;
        const finish = (): void => {
          if (finished) return;
          finished = true;
          this.#held.delete(name);
          this.#waiting.get(name)?.shift()?.grant();
        };
        this.#held.set(name, { client, finish });
        queueMicrotask(() => {
          callback({ name, mode: "exclusive" }).then(
            (value) => {
              finish();
              resolve(value);
            },
            (error: unknown) => {
              finish();
              reject(error);
            },
          );
        });
      };
      if (!this.#held.has(name)) {
        grant();
        return;
      }
      if (options.ifAvailable === true) {
        queueMicrotask(() => {
          callback(null).then(resolve, reject);
        });
        return;
      }
      const queue = this.#waiting.get(name) ?? [];
      this.#waiting.set(name, queue);
      const waiter: Waiter = {
        client,
        grant: () => {
          options.signal?.removeEventListener("abort", abort);
          grant();
        },
        drop: () => options.signal?.removeEventListener("abort", abort),
      };
      const abort = (): void => {
        this.#waiting.set(
          name,
          (this.#waiting.get(name) ?? []).filter((entry) => entry !== waiter),
        );
        reject(options.signal!.reason);
      };
      options.signal?.addEventListener("abort", abort, { once: true });
      queue.push(waiter);
    });
  }
}

describe("webProcessLocks over a fake navigator.locks", () => {
  it("tries once with ifAvailable and resolves undefined while held", async () => {
    const fake = new FakeLocks();
    const first = createWebProcessLocks(() => fake.client(1));
    const second = createWebProcessLocks(() => fake.client(2));
    const hold = await first.acquire("karst/x");
    expect(hold?.held).toBe(true);
    expect(await second.acquire("karst/x")).toBeUndefined();
    expect(await second.acquire("karst/y")).toMatchObject({ held: true });
  });

  it("waits with AbortSignal.timeout and resolves undefined when it fires", async () => {
    const fake = new FakeLocks();
    const first = createWebProcessLocks(() => fake.client(1));
    const second = createWebProcessLocks(() => fake.client(2));
    await first.acquire("karst/x");
    const started = Date.now();
    expect(await second.acquire("karst/x", { waitMs: 60 })).toBeUndefined();
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
    await expect(second.acquire("karst/x", { waitMs: Number.NaN })).rejects.toThrow(TypeError);
  });

  it("hands the lock to a waiter on release, and release is idempotent", async () => {
    const fake = new FakeLocks();
    const first = createWebProcessLocks(() => fake.client(1));
    const second = createWebProcessLocks(() => fake.client(2));
    const hold = (await first.acquire("karst/x"))!;
    const waiting = second.acquire("karst/x", { waitMs: 5_000 });
    await hold.release();
    expect(hold.held).toBe(false);
    await hold.release();
    expect((await waiting)?.held).toBe(true);
  });

  it("releases the lock when its holder ends", async () => {
    const fake = new FakeLocks();
    const first = createWebProcessLocks(() => fake.client(1));
    const second = createWebProcessLocks(() => fake.client(2));
    expect(await first.acquire("karst/x")).toMatchObject({ held: true });
    const waiting = second.acquire("karst/x", { waitMs: 5_000 });
    fake.end(1);
    expect((await waiting)?.held).toBe(true);
  });

  it("holds the event loop while a release is pending", async () => {
    const fake = new FakeLocks();
    let holds = 0;
    const loopHold = (): (() => void) => {
      holds += 1;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          holds -= 1;
        }
      };
    };
    const locks = createWebProcessLocks(() => fake.client(1), loopHold);
    const hold = (await locks.acquire("karst/x"))!;
    expect(holds).toBe(0);
    const releasing = hold.release();
    // The browser has not yet settled the request: the process must not exit here.
    expect(holds).toBe(1);
    await releasing;
    expect(holds).toBe(0);
    expect(hold.held).toBe(false);
  });

  it("holds the event loop only while a request waits", async () => {
    const fake = new FakeLocks();
    let holds = 0;
    const loopHold = (): (() => void) => {
      holds += 1;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          holds -= 1;
        }
      };
    };
    const first = createWebProcessLocks(() => fake.client(1), loopHold);
    const second = createWebProcessLocks(() => fake.client(2), loopHold);
    const hold = (await first.acquire("karst/x"))!;
    expect(holds).toBe(0);
    const waiting = second.acquire("karst/x", { waitMs: 5_000 });
    expect(holds).toBe(1);
    await hold.release();
    await waiting;
    expect(holds).toBe(0);
    expect(await second.acquire("karst/x", { waitMs: 20 })).toBeUndefined();
    expect(holds).toBe(0);
  });
});

describe("browser activation lock", () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it("locks karst/activation/<dev>:<ino> of the open file, waiting up to timeoutSeconds", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-browser-activation-"));
    roots.push(root);
    const path = join(root, "activation.lock");
    await writeFile(path, "");
    const [one, two] = [await open(path, "r"), await open(path, "r")];
    try {
      const fake = new FakeLocks();
      const first = createLockedActivationLock(createWebProcessLocks(() => fake.client(1)));
      const second = createLockedActivationLock(createWebProcessLocks(() => fake.client(2)));
      const held = await first.acquire(one, { timeoutSeconds: 0 });
      const stat = await one.stat();
      expect(fake.requested).toEqual([`karst/activation/${stat.dev}:${stat.ino}`]);
      await expect(second.acquire(two, { timeoutSeconds: 0 })).rejects.toBeInstanceOf(
        ActivationLockUnavailableError,
      );
      await expect(second.acquire(two, { timeoutSeconds: -1 })).rejects.toBeInstanceOf(
        ActivationLockUnavailableError,
      );
      const waiting = second.acquire(two, { timeoutSeconds: 5 });
      await held.release();
      await (await waiting).release();
    } finally {
      await one.close();
      await two.close();
    }
  });
});

describe("browser locks on Node's navigator.locks", () => {
  it("excludes, times out with TimeoutError and releases", async () => {
    const name = `karst/test/${Math.random()}`;
    const hold = (await webProcessLocks.acquire(name))!;
    expect(hold.held).toBe(true);
    expect(await webProcessLocks.acquire(name)).toBeUndefined();
    expect(await webProcessLocks.acquire(name, { waitMs: 30 })).toBeUndefined();
    await hold.release();
    const successor = (await webProcessLocks.acquire(name))!;
    expect(successor.held).toBe(true);
    await successor.release();
  });

  it("publishes no-replace through the browser-owned directory", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "karst-browser-owned-")));
    try {
      const directory = await ownedDirectory.openPath(
        root,
        constants.O_RDONLY | constants.O_DIRECTORY,
      );
      try {
        await writeFile(join(root, "a"), "first");
        await writeFile(join(root, "b"), "second");
        expect(await ownedDirectory.publishNoReplace(directory, "a", "target")).toBe("moved");
        await expect(
          ownedDirectory.publishNoReplace(directory, "b", "target"),
        ).rejects.toMatchObject({ code: "EEXIST" });
        expect(await readFile(join(root, "target"), "utf8")).toBe("first");
      } finally {
        await directory.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
