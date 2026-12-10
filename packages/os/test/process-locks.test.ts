import { sha256Hex } from "@karst/crypto";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import {
  closeSync,
  fstatSync,
  constants,
  mkdtempSync,
  openSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";

import { afterEach, describe, expect, it } from "vitest";

import type { ProcessLockHold } from "../src/index.js";
import {
  createNodeProcessLocks,
  DARWIN_LOCK_OPEN_FLAGS,
  nodeDarwinLockFiles,
  nodeProcessLocks,
  type DarwinLockFiles,
} from "../src/node/locks.js";

/** `<sys/fcntl.h>` on macOS. */
const DARWIN_O_EXLOCK = 0x20;

const LOCKS_MODULE = new URL("../src/node/locks.ts", import.meta.url).href;
const children: ChildProcessWithoutNullStreams[] = [];
const holds: ProcessLockHold[] = [];

afterEach(async () => {
  for (const child of children.splice(0))
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await Promise.all(holds.splice(0).map((hold) => hold.release()));
});

/** A real child process holding `name` through nodeProcessLocks until told to exit or killed. */
async function childHolding(name: string): Promise<ChildProcessWithoutNullStreams> {
  const child = spawn(process.execPath, [
    "--input-type=module",
    "-e",
    `
    const { nodeProcessLocks } = await import(${JSON.stringify(LOCKS_MODULE)});
    const hold = await nodeProcessLocks.acquire(${JSON.stringify(name)});
    process.stdout.write(hold === undefined ? "refused\\n" : "held\\n");
    process.stdin.on("data", () => process.exit(0));
  `,
  ]);
  children.push(child);
  let output = "";
  for await (const chunk of child.stdout) {
    output += String(chunk);
    if (output.endsWith("\n")) break;
  }
  expect(output).toBe("held\n");
  return child;
}

const lockName = (): string => `karst/test/${globalThis.crypto.randomUUID()}`;

describe("createNodeProcessLocks on darwin (O_EXLOCK files, simulated)", () => {
  const directories: string[] = [];
  afterEach(() => {
    for (const directory of directories.splice(0))
      rmSync(directory, { recursive: true, force: true });
  });

  /**
   * Real files in a scratch directory with the `O_EXLOCK` exclusion simulated per inode, since only
   * macOS honors the flag. As on macOS, `open` finds the file by path first and locks it after;
   * `inWindow(step)` runs `step` in that window of the next open only, where another holder may
   * release (unlink) the file. `locked` maps each locked inode to its descriptor; `calls` records
   * the file calls in order.
   */
  function simulatedFiles(): DarwinLockFiles & {
    readonly locked: Map<bigint, number>;
    readonly opens: { path: string; flags: number; mode: number }[];
    readonly closed: number[];
    readonly calls: string[];
    heldAt(path: string): number | undefined;
    inWindow(step: () => Promise<void>): void;
  } {
    const directory = join(mkdtempSync(join(tmpdir(), "karst-locks-")), "locks");
    directories.push(dirname(directory));
    const locked = new Map<bigint, number>();
    const opens: { path: string; flags: number; mode: number }[] = [];
    const closed: number[] = [];
    const calls: string[] = [];
    let window: (() => Promise<void>) | undefined;
    const inode = (fd: number): bigint => fstatSync(fd, { bigint: true }).ino;
    return {
      directory,
      locked,
      opens,
      closed,
      calls,
      heldAt: (path) => locked.get(statSync(path, { bigint: true }).ino),
      inWindow: (step) => {
        window = step;
      },
      mkdir: (path) => nodeDarwinLockFiles.mkdir(path),
      async open(path, flags, mode) {
        opens.push({ path, flags, mode });
        const fd = openSync(path, flags & ~DARWIN_O_EXLOCK, mode);
        const step = window;
        window = undefined;
        await step?.();
        if (locked.has(inode(fd))) {
          closeSync(fd);
          throw Object.assign(new Error("EAGAIN"), { code: "EAGAIN" });
        }
        locked.set(inode(fd), fd);
        calls.push(`open ${fd}`);
        return fd;
      },
      async close(fd) {
        calls.push(`close ${fd}`);
        closed.push(fd);
        for (const [ino, holder] of locked) if (holder === fd) locked.delete(ino);
        closeSync(fd);
      },
      fstat: (fd) => nodeDarwinLockFiles.fstat(fd),
      stat: (path) => nodeDarwinLockFiles.stat(path),
      async unlink(path) {
        calls.push(`unlink ${path}`);
        await nodeDarwinLockFiles.unlink(path);
      },
    };
  }

  it("opens <directory>/<sha256(name)> with O_EXLOCK | O_NONBLOCK | O_CREAT | O_RDWR, mode 0600", async () => {
    const files = simulatedFiles();
    const locks = createNodeProcessLocks("darwin", files);
    const name = lockName();
    const hold = (await locks.acquire(name))!;
    holds.push(hold);
    const path = join(files.directory, sha256Hex(name));
    expect(files.opens).toEqual([{ path, flags: DARWIN_LOCK_OPEN_FLAGS, mode: 0o600 }]);
    expect(DARWIN_LOCK_OPEN_FLAGS & DARWIN_O_EXLOCK).toBe(DARWIN_O_EXLOCK);
    expect(DARWIN_LOCK_OPEN_FLAGS & constants.O_NONBLOCK).toBe(constants.O_NONBLOCK);
    expect(DARWIN_LOCK_OPEN_FLAGS & constants.O_CREAT).toBe(constants.O_CREAT);
    expect(DARWIN_LOCK_OPEN_FLAGS & constants.O_RDWR).toBe(constants.O_RDWR);
    expect(statSync(files.directory).mode & 0o777).toBe(0o700);
    expect(statSync(path).isFile()).toBe(true);
  });

  it("answers a held lock (EAGAIN) as undefined, waits up to waitMs, and frees it by closing the descriptor", async () => {
    const files = simulatedFiles();
    const locks = createNodeProcessLocks("darwin", files);
    const name = lockName();
    const first = (await locks.acquire(name))!;
    expect(first.held).toBe(true);
    expect(await locks.acquire(name)).toBeUndefined();
    expect(await locks.acquire(lockName())).toMatchObject({ held: true });
    const started = Date.now();
    expect(await locks.acquire(name, { waitMs: 60 })).toBeUndefined();
    expect(Date.now() - started).toBeGreaterThanOrEqual(55);
    const fd = files.heldAt(join(files.directory, sha256Hex(name)));
    const waiting = locks.acquire(name, { waitMs: 5_000 });
    setTimeout(() => void first.release(), 30);
    const successor = await waiting;
    expect(successor?.held).toBe(true);
    expect(first.held).toBe(false);
    await first.release();
    expect(files.closed.filter((closed) => closed === fd)).toHaveLength(1);
    await successor!.release();
  });

  it("makes the directory again when it was removed after the first acquisition", async () => {
    const files = simulatedFiles();
    const locks = createNodeProcessLocks("darwin", files);
    await (await locks.acquire(lockName()))!.release();
    rmSync(files.directory, { recursive: true });
    const hold = await locks.acquire(lockName());
    expect(hold?.held).toBe(true);
    await hold!.release();
  });

  it("rethrows any other open failure", async () => {
    const files = simulatedFiles();
    const locks = createNodeProcessLocks("darwin", {
      ...files,
      open: async () => {
        throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      },
    });
    await expect(locks.acquire(lockName())).rejects.toMatchObject({ code: "EACCES" });

    // A failed check of the opened file closes its descriptor before rethrowing.
    const checked = createNodeProcessLocks("darwin", {
      ...files,
      stat: async () => {
        throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      },
    });
    await expect(checked.acquire(lockName())).rejects.toMatchObject({ code: "EACCES" });
    expect(files.locked.size).toBe(0);
  });

  it("deletes the lock file at release, unlinking it before closing the descriptor", async () => {
    const files = simulatedFiles();
    const locks = createNodeProcessLocks("darwin", files);
    const names = Array.from({ length: 20 }, lockName);
    for (const name of names) {
      const hold = (await locks.acquire(name))!;
      const path = join(files.directory, sha256Hex(name));
      const fd = files.heldAt(path)!;
      await hold.release();
      expect(files.calls.slice(-3)).toEqual([`open ${fd}`, `unlink ${path}`, `close ${fd}`]);
    }
    // One file per name while held, none after: the directory does not grow with lock names.
    expect(readdirSync(files.directory)).toEqual([]);
  });

  it("locks and then deletes a file a holder that died left behind", async () => {
    const files = simulatedFiles();
    const name = lockName();
    const path = join(files.directory, sha256Hex(name));
    await nodeDarwinLockFiles.mkdir(files.directory);
    closeSync(openSync(path, "w"));
    const left = statSync(path).ino;
    const hold = (await createNodeProcessLocks("darwin", files).acquire(name))!;
    expect(statSync(path).ino).toBe(left);
    await hold.release();
    expect(readdirSync(files.directory)).toEqual([]);

    // Something outside Karst removes the held file and another process makes and holds a new
    // one. The first release frees its lock but leaves the new file, so the new holder still
    // excludes others.
    const removed = (await createNodeProcessLocks("darwin", files).acquire(name))!;
    rmSync(path);
    const replacement = (await createNodeProcessLocks("darwin", files).acquire(name))!;
    await removed.release();
    expect(files.locked.size).toBe(1);
    expect(files.heldAt(path)).toBeDefined();
    expect(await createNodeProcessLocks("darwin", files).acquire(name)).toBeUndefined();
    await replacement.release();
    expect(readdirSync(files.directory)).toEqual([]);
  });

  it("does not hold a file a releasing holder unlinked between the contender's open and its lock", async () => {
    // Two processes: `first` holds; `second`'s open finds the file, then `first` releases before
    // second's lock lands, so second locks an inode no longer at the path.
    const files = simulatedFiles();
    const name = lockName();
    const first = (await createNodeProcessLocks("darwin", files).acquire(name))!;
    const second = createNodeProcessLocks("darwin", files);
    files.inWindow(() => first.release());
    expect(await second.acquire(name)).toBeUndefined();
    // Its descriptor on the unlinked inode was closed, so nothing stays locked.
    expect(files.locked.size).toBe(0);
    expect(readdirSync(files.directory)).toEqual([]);
    const retried = (await second.acquire(name))!;
    expect(files.heldAt(join(files.directory, sha256Hex(name)))).toBeDefined();
    await retried.release();
  });

  it("does not hold an unlinked file while a third process holds the file now at the path", async () => {
    // `first` holds inode A. `second` opens A; in the window `first` releases (unlinks A) and
    // `third` creates and holds inode B. `second` then locks A, which no one holds: without the
    // check it would hold beside `third`.
    const files = simulatedFiles();
    const name = lockName();
    const path = join(files.directory, sha256Hex(name));
    const first = (await createNodeProcessLocks("darwin", files).acquire(name))!;
    const second = createNodeProcessLocks("darwin", files);
    let third: ProcessLockHold | undefined;
    files.inWindow(async () => {
      await first.release();
      third = await createNodeProcessLocks("darwin", files).acquire(name);
    });
    expect(await second.acquire(name)).toBeUndefined();
    expect(third?.held).toBe(true);
    // Only third's descriptor stays locked, on the file at the path.
    expect([...files.locked.values()]).toEqual([files.heldAt(path)]);
    expect(await second.acquire(name)).toBeUndefined();
    const waiting = second.acquire(name, { waitMs: 5_000 });
    setTimeout(() => void third!.release(), 30);
    const successor = (await waiting)!;
    expect(successor.held).toBe(true);
    await successor.release();
    expect(readdirSync(files.directory)).toEqual([]);
  });

  it.runIf(process.platform === "linux")(
    "frees a Worker's hold when the Worker ends, as the authoring thread's lease must",
    async () => {
      const directory = simulatedFiles().directory;
      const name = lockName();
      const path = join(directory, sha256Hex(name));
      const descriptorsOf = (target: string): number =>
        readdirSync("/proc/self/fd").filter((fd) => {
          try {
            return readlinkSync(`/proc/self/fd/${fd}`) === target;
          } catch {
            return false;
          }
        }).length;
      const worker = new Worker(
        `
        const { parentPort, workerData } = require("node:worker_threads");
        setInterval(() => {}, 1_000);
        import(workerData.module).then(async ({ createNodeProcessLocks, nodeDarwinLockFiles }) => {
          const locks = createNodeProcessLocks("darwin", {
            ...nodeDarwinLockFiles,
            directory: workerData.directory,
            // Linux has no O_EXLOCK bit; the descriptor's lifetime is what this test observes.
            open: (path, flags, mode) => nodeDarwinLockFiles.open(path, flags & ~0x20, mode),
          });
          const hold = await locks.acquire(workerData.name);
          parentPort.postMessage(hold?.held === true);
        });
        `,
        { eval: true, workerData: { module: LOCKS_MODULE, directory, name } },
      );
      try {
        expect(await once(worker, "message")).toEqual([true]);
        expect(descriptorsOf(path)).toBe(1);
      } finally {
        await worker.terminate();
      }
      expect(descriptorsOf(path)).toBe(0);
    },
  );

  it("refuses other platforms with ENOTSUP", async () => {
    await expect(createNodeProcessLocks("win32").acquire(lockName())).rejects.toMatchObject({
      code: "ENOTSUP",
    });
  });
});

describe.runIf(process.platform === "linux")("nodeProcessLocks", () => {
  it("excludes a second holder until release", async () => {
    const name = lockName();
    const first = await nodeProcessLocks.acquire(name);
    expect(first?.held).toBe(true);
    holds.push(first!);
    expect(await nodeProcessLocks.acquire(name)).toBeUndefined();
    expect(await nodeProcessLocks.acquire(lockName())).toMatchObject({ held: true });
    await first!.release();
    expect(first!.held).toBe(false);
    await first!.release();
    const successor = await nodeProcessLocks.acquire(name);
    expect(successor?.held).toBe(true);
    holds.push(successor!);
  });

  it("waits up to waitMs for a holder, then resolves undefined", async () => {
    const name = lockName();
    const first = (await nodeProcessLocks.acquire(name))!;
    holds.push(first);
    const started = Date.now();
    expect(await nodeProcessLocks.acquire(name, { waitMs: 80 })).toBeUndefined();
    expect(Date.now() - started).toBeGreaterThanOrEqual(75);
    const waiting = nodeProcessLocks.acquire(name, { waitMs: 5_000 });
    setTimeout(() => void first.release(), 50);
    const successor = await waiting;
    expect(successor?.held).toBe(true);
    holds.push(successor!);
    await expect(nodeProcessLocks.acquire(name, { waitMs: -1 })).rejects.toThrow(TypeError);
  });

  it("is held across processes and released when the holding child exits", async () => {
    const name = lockName();
    const child = await childHolding(name);
    expect(await nodeProcessLocks.acquire(name)).toBeUndefined();
    const exited = once(child, "exit");
    child.stdin.write("exit\n");
    expect(await exited).toEqual([0, null]);
    const successor = await nodeProcessLocks.acquire(name);
    expect(successor?.held).toBe(true);
    holds.push(successor!);
  });

  it("is released by the kernel when the holding child is killed", async () => {
    const name = lockName();
    const child = await childHolding(name);
    const waiting = nodeProcessLocks.acquire(name, { waitMs: 10_000 });
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    expect(await exited).toEqual([null, "SIGKILL"]);
    const successor = await waiting;
    expect(successor?.held).toBe(true);
    holds.push(successor!);
  });
});
