// The browser runtime's storage-backed folders without Chrome. The page relay
// (`folders.js`) drives the real folder protocol (`folders-worker.js`) in this thread over
// a fake OPFS directory, so these cases check the browser-node provider surface, the coded refusals
// and the folders' storage identities (OPFS directories, journal, locks). Real OPFS, Workers and browser-node
// run in `storage-folder-filesystem.test.ts`.
import { FOLDER_LOCK_PREFIX, KARSTBOX_FOLDER_ROOT } from "@karst/os/browser-storage";
import { afterEach, describe, expect, it } from "vitest";

import {
  closeFolders,
  FolderVolume,
  openFolders,
  resetFolders,
} from "../../web/host-folder-volume.js";
import {
  KARSTBOX_HOST_FOLDERS,
  type HostFolderWorker,
  type StorageFolderDiagnostic,
} from "../../web/host-folders.js";
import { startFolders, type FolderProvider, type Folders } from "../../web/folders.js";
import { listHostFolders, resetHostFolders } from "../../web/host-folders.js";
import { serveFolders } from "../../web/folders-worker.js";
import {
  INSTALL_RECORD,
  nodeModulesProvider,
  packagePlace,
  packName,
  PACKS,
} from "../../web/node-modules.js";
import { Facade } from "../../src/node/host/vfs/facade.js";
import { HandleRegistry } from "../../src/node/host/vfs/handles.js";
import { MountTable } from "../../src/node/host/vfs/mounts.js";
import { parseOpenFlags } from "../../src/node/shared/vfs/flags.js";
import type { VfsProvider } from "../../src/node/shared/vfs/provider.js";
import { createMemoryProvider } from "../../src/node/host/vfs/memory.js";
import { fsError } from "../../src/node/shared/vfs/errno.js";

class DomError extends Error {
  constructor(name: string, message = name) {
    super(message);
    this.name = name;
  }
}

interface FakeFile {
  bytes: Uint8Array;
  lastModified: number;
}

/** A FileSystemDirectoryHandle with synchronous access handles; `quota` caps growth in bytes. */
class FakeDirectory {
  readonly files = new Map<string, FakeFile>();
  readonly directories = new Map<string, FakeDirectory>();
  quota: number | undefined;
  /** Every flush fails, or those the predicate picks (by file name). */
  failFlush: boolean | ((name: string) => boolean) = false;
  /** Truncates the predicate picks fail. */
  failTruncate: ((name: string) => boolean) | undefined;
  /** Size reads the predicate picks fail. */
  failGetSize: ((name: string) => boolean) | undefined;

  async getDirectoryHandle(name: string, options: { create?: boolean } = {}) {
    let directory = this.directories.get(name);
    if (directory === undefined) {
      if (!options.create) throw new DomError("NotFoundError");
      directory = new FakeDirectory();
      this.directories.set(name, directory);
    }
    return directory;
  }

  async getFileHandle(name: string, options: { create?: boolean } = {}) {
    let file = this.files.get(name);
    if (file === undefined) {
      if (!options.create) throw new DomError("NotFoundError");
      file = { bytes: new Uint8Array(0), lastModified: Date.now() };
      this.files.set(name, file);
    }
    return this.#handle(name, file);
  }

  #used(): number {
    let total = 0;
    for (const file of this.files.values()) total += file.bytes.length;
    return total;
  }

  #handle(name: string, file: FakeFile) {
    const directory = this;
    return {
      kind: "file" as const,
      /** Within this directory, replacing a file of that name, as OPFS does. */
      async move(target: string) {
        if (directory.files.get(name) !== file) throw new DomError("NotFoundError");
        directory.files.delete(name);
        directory.files.set(target, file);
        name = target;
      },
      async getFile() {
        return { size: file.bytes.length, lastModified: file.lastModified };
      },
      async createSyncAccessHandle() {
        return {
          read(buffer: Uint8Array, { at = 0 }: { at?: number } = {}) {
            const chunk = file.bytes.subarray(at, at + buffer.length);
            buffer.set(chunk);
            return chunk.length;
          },
          write(buffer: Uint8Array, { at = 0 }: { at?: number } = {}) {
            const end = at + buffer.length;
            const growth = Math.max(0, end - file.bytes.length);
            if (
              directory.quota !== undefined &&
              growth > 0 &&
              directory.#used() + growth > directory.quota
            ) {
              throw new DomError("QuotaExceededError");
            }
            if (end > file.bytes.length) {
              const grown = new Uint8Array(end);
              grown.set(file.bytes);
              file.bytes = grown;
            }
            file.bytes.set(buffer, at);
            file.lastModified = Date.now();
            return buffer.length;
          },
          flush() {
            const fails = directory.failFlush;
            if (fails === true || (typeof fails === "function" && fails(name)))
              throw new DomError("InvalidStateError", "flush failed");
          },
          truncate(size: number) {
            if (directory.failTruncate?.(name))
              throw new DomError("InvalidStateError", "truncate failed");
            const next = new Uint8Array(size);
            next.set(file.bytes.subarray(0, size));
            file.bytes = next;
            file.lastModified = Date.now();
          },
          getSize() {
            if (directory.failGetSize?.(name))
              throw new DomError("InvalidStateError", "size read failed");
            return file.bytes.length;
          },
          close() {},
        };
      },
    };
  }

  async removeEntry(name: string, options: { recursive?: boolean } = {}) {
    if (this.files.delete(name)) return;
    const directory = this.directories.get(name);
    if (directory === undefined) throw new DomError("NotFoundError");
    if (!options.recursive && (directory.files.size > 0 || directory.directories.size > 0)) {
      throw new DomError("InvalidModificationError");
    }
    this.directories.delete(name);
  }

  async *entries() {
    for (const [name, file] of [...this.files]) yield [name, this.#handle(name, file)] as const;
  }
}

/**
 * The folder Worker in this thread: messages are cloned (and transferred) as postMessage does.
 * `dies(message)`, when it answers "before" or "after", ends the Worker on that message: before
 * the volume runs it, or after the volume ran it but before its answer is posted. "unposted"
 * makes posting that message's answer throw once, as an uncloneable answer would.
 */
type Fault = (message: {
  type: string;
  op?: string;
}) => "before" | "after" | "unposted" | undefined;
function inThreadWorker(
  storage: FakeDirectory,
  dies: Fault = () => undefined,
): HostFolderWorker & { readonly posted: { type: string; op?: string }[] } {
  let dead = false;
  const die = () => {
    dead = true;
    queueMicrotask(() => worker.onerror?.({ message: "the Worker died" }));
  };
  const scope = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    postMessage(data: unknown, transfer: Transferable[] = []) {
      if (dead) return;
      const copy = structuredClone(data, { transfer });
      queueMicrotask(() => worker.onmessage?.({ data: copy }));
    },
  };
  serveFolders(scope, {
    storage: async () => storage as unknown as FileSystemDirectoryHandle,
    locks: navigator.locks,
  });
  const posted: { type: string; op?: string }[] = [];
  const worker = {
    posted,
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(data: unknown, transfer: Transferable[] = []) {
      if (dead) return;
      const copy = structuredClone(data, { transfer }) as { type: string; op?: string };
      posted.push(copy);
      const when = dies(copy);
      if (when === "before") return die();
      queueMicrotask(() => scope.onmessage?.({ data: copy }));
      if (when === "after" || when === "unposted") {
        // Once the volume has run the message: the next queued turn after it.
        const answer = scope.postMessage;
        scope.postMessage = () => {
          scope.postMessage = answer;
          if (when === "unposted") throw new DomError("DataCloneError");
          die();
        };
      }
    },
    terminate() {
      dead = true;
    },
  } as HostFolderWorker & { posted: { type: string; op?: string }[] };
  return worker;
}

const ROOT = "thin-folders-test";
/** `open`'s answer for folders that hold nothing but their root. */
const emptyIndexes = () =>
  Object.fromEntries(
    KARSTBOX_HOST_FOLDERS.map(({ mountId }) => [
      mountId,
      [["", { kind: "directory", size: 0, mtime: 1 }]],
    ]),
  );
const opened: Folders[] = [];
afterEach(async () => {
  for (const folders of opened.splice(0)) await folders.close().catch(() => undefined);
});

async function start(
  storage: FakeDirectory,
  diagnostics: StorageFolderDiagnostic[] = [],
  root = ROOT,
  dies?: Fault,
) {
  const folders = await startFolders({
    root,
    createWorker: () => inThreadWorker(storage, dies),
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
  });
  opened.push(folders);
  return folders;
}

interface Events {
  readonly log: string[];
  write(path: string): void;
  add(path: string): void;
  remove(path: string): void;
  move(from: string, to: string): void;
}

function events(): Events {
  const log: string[] = [];
  return {
    log,
    write: (path) => log.push(`write ${path}`),
    add: (path) => log.push(`add ${path}`),
    remove: (path) => log.push(`remove ${path}`),
    move: (from, to) => log.push(`move ${from} ${to}`),
  };
}

function provider(
  folders: Folders,
  path: string,
  sink = events(),
): ReturnType<Folders["mounts"][number]["provider"]> {
  const mount = folders.mounts.find((entry) => entry.path === path)!;
  return mount.provider({ prefix: path, events: sink });
}

const ctx = (syscall: string, reportPath: string) => ({ syscall, reportPath });
const bytes = (text: string) => new TextEncoder().encode(text);
const text = (value: Uint8Array) => new TextDecoder().decode(value);
const PI = "/home/karstbox/.pi";
const OUTCOMES = "/workspace/.karst/outcomes";

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return {
      code: (error as { code?: string }).code,
      syscall: (error as { syscall?: string }).syscall,
      path: (error as { path?: string }).path,
    };
  }
  throw new Error("expected a refusal");
}

describe("browser storage-backed folders", () => {
  it("answers browser-node's provider operations from the folder", async () => {
    const storage = new FakeDirectory();
    const sink = events();
    const folders = await start(storage);
    const pi = provider(folders, PI, sink);
    expect(
      await pi.mkdir(ctx("mkdir", `${PI}/agent/sessions`), "/agent/sessions", { recursive: true }),
    ).toBe("/agent");
    expect(
      await pi.mkdir(ctx("mkdir", `${PI}/agent`), "/agent", { recursive: true }),
    ).toBeUndefined();
    await pi.writeFile(
      ctx("open", `${PI}/agent/auth.json`),
      "/agent/auth.json",
      bytes('{"token":1}'),
    );
    expect(text(await pi.readFile(ctx("open", `${PI}/agent/auth.json`), "/agent/auth.json"))).toBe(
      '{"token":1}',
    );
    expect(
      text(await pi.readRange(ctx("read", `${PI}/agent/auth.json`), "/agent/auth.json", 2, 5)),
    ).toBe("token");

    // A shorter replacement cuts the file to the new bytes.
    await pi.writeFile(ctx("open", `${PI}/agent/auth.json`), "/agent/auth.json", bytes("{}"));
    expect(text(await pi.readFile(ctx("open", `${PI}/agent/auth.json`), "/agent/auth.json"))).toBe(
      "{}",
    );

    // An append adds at the end and creates a missing file.
    await pi.append(ctx("open", `${PI}/agent/log.txt`), "/agent/log.txt", bytes("one\n"));
    await pi.append(ctx("open", `${PI}/agent/log.txt`), "/agent/log.txt", bytes("two\n"));
    expect(text(await pi.readFile(ctx("open", `${PI}/agent/log.txt`), "/agent/log.txt"))).toBe(
      "one\ntwo\n",
    );
    await pi.rm(ctx("unlink", `${PI}/agent/log.txt`), "/agent/log.txt", {
      recursive: false,
      force: false,
    });

    const big = new Uint8Array(200_000).map((_, index) => index % 251);
    await pi.writeFile(ctx("open", `${PI}/agent/sessions/a.jsonl`), "/agent/sessions/a.jsonl", big);
    expect(
      await pi.readFile(ctx("open", `${PI}/agent/sessions/a.jsonl`), "/agent/sessions/a.jsonl"),
    ).toEqual(big);

    const stat = (await pi.stat(
      ctx("stat", `${PI}/agent/sessions/a.jsonl`),
      "/agent/sessions/a.jsonl",
    )) as { isDir: boolean; size: number; modifiedMs: number; path: string; name: string };
    expect(stat).toMatchObject({
      isDir: false,
      size: 200_000,
      path: "/agent/sessions/a.jsonl",
      name: "a.jsonl",
    });
    expect(stat.modifiedMs).toBeGreaterThan(0);
    const listing = (await pi.readdir(ctx("scandir", PI), "/", { recursive: true })) as {
      entries: { path: string; isDir: boolean }[];
      complete: boolean;
    };
    expect(listing.complete).toBe(true);
    expect(listing.entries.map((entry) => entry.path).sort()).toEqual([
      "/agent",
      "/agent/auth.json",
      "/agent/sessions",
      "/agent/sessions/a.jsonl",
    ]);

    await pi.rename(ctx("rename", `${PI}/agent/auth.json`), "/agent/auth.json", "/agent/auth.old");
    await pi.rm(ctx("rm", `${PI}/agent/sessions`), "/agent/sessions", {
      recursive: true,
      force: false,
    });
    await pi.rm(ctx("rm", `${PI}/agent/missing`), "/agent/missing", {
      recursive: false,
      force: true,
    });
    expect(
      (
        (await pi.readdir(ctx("scandir", `${PI}/agent`), "/agent")) as {
          entries: { name: string }[];
        }
      ).entries.map((entry) => entry.name),
    ).toEqual(["auth.old"]);
    expect(sink.log).toContain(`add ${PI}/agent/sessions`);
    expect(sink.log).toContain(`write ${PI}/agent/auth.json`);
    expect(sink.log).toContain(`move ${PI}/agent/auth.json ${PI}/agent/auth.old`);
    expect(sink.log).toContain(`remove ${PI}/agent/sessions`);
  });

  it("resolves no links on a folder: a rename and an open ask the folder once each", async () => {
    const folders = await start(new FakeDirectory());
    const pi = provider(folders, PI);
    const calls: string[] = [];
    const counted = Object.fromEntries(
      Object.entries(pi).map(([key, value]) => [
        key,
        typeof value === "function"
          ? (...args: unknown[]) => (calls.push(key), (value as Function).apply(pi, args))
          : value,
      ]),
    ) as unknown as VfsProvider;
    const table = new MountTable();
    table.mount("/", createMemoryProvider());
    table.mount(PI, counted);
    const fs = new Facade(table);
    await fs.writeFile(ctx("open", `${PI}/a.json`), `${PI}/a.json`, bytes("{}"));
    calls.length = 0;
    await fs.rename(ctx("rename", `${PI}/a.json`), `${PI}/a.json`, `${PI}/b.json`);
    expect(calls).toEqual(["rename"]);
    calls.length = 0;
    const handles = new HandleRegistry(fs);
    await handles.open(`${PI}/b.json`, parseOpenFlags("r"), () => false, "test");
    expect(calls).toEqual(["stat"]);
    await handles.closeAll();
  });

  it("refuses with node's codes, naming the caller's syscall and path", async () => {
    const folders = await start(new FakeDirectory());
    const pi = provider(folders, PI);
    expect(await failure(pi.stat(ctx("stat", `${PI}/absent`), "/absent"))).toEqual({
      code: "ENOENT",
      syscall: "stat",
      path: `${PI}/absent`,
    });
    await pi.mkdir(ctx("mkdir", `${PI}/dir`), "/dir", { recursive: false });
    expect(
      (await failure(pi.mkdir(ctx("mkdir", `${PI}/dir`), "/dir", { recursive: false }))).code,
    ).toBe("EEXIST");
    expect((await failure(pi.readFile(ctx("open", `${PI}/dir`), "/dir"))).code).toBe("EISDIR");
    await pi.writeFile(ctx("open", `${PI}/dir/file`), "/dir/file", bytes("x"));
    expect(
      (await failure(pi.rm(ctx("rm", `${PI}/dir`), "/dir", { recursive: false, force: false })))
        .code,
    ).toBe("ENOTEMPTY");
    expect(
      (
        await failure(
          pi.mkdir(ctx("mkdir", `${PI}/dir/file/x`), "/dir/file/x", { recursive: true }),
        )
      ).code,
    ).toBe("ENOTDIR");
    // A file's time is its OPFS time, which nothing can set: refused, never reported as set.
    expect(
      await failure(pi.utimes(ctx("utime", `${PI}/dir/file`), "/dir/file", 1, 1)),
    ).toMatchObject({ code: "ENOTSUP" });
  });

  it("keeps a directory's utimes across a reopen, as proper-lockfile needs, without moving its parent", async () => {
    const storage = new FakeDirectory();
    let folders = await start(storage);
    let pi = provider(folders, PI);
    await pi.mkdir(ctx("mkdir", `${PI}/agent`), "/agent", { recursive: true });
    await pi.mkdir(ctx("mkdir", `${PI}/agent/auth.json.lock`), "/agent/auth.json.lock", {
      recursive: false,
    });
    const parent = ((await pi.stat(ctx("stat", `${PI}/agent`), "/agent")) as { modifiedMs: number })
      .modifiedMs;
    // proper-lockfile's probe time: a whole second plus 5 ms, so "ms" precision is detectable.
    const probe = (Math.ceil(Date.now() / 1000) + 60) * 1000 + 5;
    expect(
      await pi.utimes(
        ctx("utime", `${PI}/agent/auth.json.lock`),
        "/agent/auth.json.lock",
        probe,
        probe,
      ),
    ).toBe(true);
    expect(
      (
        (await pi.stat(ctx("stat", `${PI}/agent/auth.json.lock`), "/agent/auth.json.lock")) as {
          modifiedMs: number;
        }
      ).modifiedMs,
    ).toBe(probe);
    expect(
      ((await pi.stat(ctx("stat", `${PI}/agent`), "/agent")) as { modifiedMs: number }).modifiedMs,
    ).toBe(parent);

    await folders.close();
    folders = await start(storage);
    pi = provider(folders, PI);
    expect(
      (
        (await pi.stat(ctx("stat", `${PI}/agent/auth.json.lock`), "/agent/auth.json.lock")) as {
          modifiedMs: number;
        }
      ).modifiedMs,
    ).toBe(probe);
  });

  it("reports the quota as ENOSPC with KST_BROWSER_STORAGE_QUOTA_EXCEEDED and keeps the previous bytes", async () => {
    const storage = new FakeDirectory();
    const diagnostics: StorageFolderDiagnostic[] = [];
    const folders = await start(storage, diagnostics);
    const outcomes = provider(folders, OUTCOMES);
    await outcomes.writeFile(ctx("open", `${OUTCOMES}/draft`), "/draft", bytes("kept"));
    storage.directories.get(ROOT)!.directories.get("outcomes")!.quota = 1;
    expect(
      (
        await failure(
          outcomes.writeFile(ctx("open", `${OUTCOMES}/draft`), "/draft", bytes("x".repeat(10_000))),
        )
      ).code,
    ).toBe("ENOSPC");
    expect(diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
        repair: { id: "free-browser-storage", params: { component: "storage-folder" } },
      }),
    ]);
    storage.directories.get(ROOT)!.directories.get("outcomes")!.quota = undefined;
    // The refused write grew nothing (this fake refuses a growing write whole), so the old bytes stay.
    expect(text(await outcomes.readFile(ctx("open", `${OUTCOMES}/draft`), "/draft"))).toBe("kept");
  });

  it("answers a failed commit EIO with KST_STORAGE_FOLDER_UNAVAILABLE, and a broken volume refuses every later call", async () => {
    const storage = new FakeDirectory();
    const diagnostics: StorageFolderDiagnostic[] = [];
    const folders = await start(storage, diagnostics);
    const pi = provider(folders, PI);
    storage.directories.get(ROOT)!.directories.get("pi")!.failFlush = true;
    expect(
      (await failure(pi.mkdir(ctx("mkdir", `${PI}/a`), "/a", { recursive: false }))).code,
    ).toBe("EIO");
    expect(diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_STORAGE_FOLDER_UNAVAILABLE",
        repair: {
          id: "restore-storage-folder",
          params: { component: "storage-folder", mount: PI, reason: "commit-failed" },
        },
      }),
    ]);
    // The journal could not be cut back either (the flush still fails): the volume is broken.
    expect((await failure(pi.stat(ctx("stat", PI), "/"))).code).toBe("EIO");
    storage.directories.get(ROOT)!.directories.get("pi")!.failFlush = false;
    expect((await failure(pi.stat(ctx("stat", PI), "/"))).code).toBe("EIO");
  });

  it("serves the same OPFS directories, journal and locks through the provider and the folder volume, in both directions", async () => {
    const storage = new FakeDirectory();
    const folders = await start(storage, [], KARSTBOX_FOLDER_ROOT);
    const pi = provider(folders, PI);
    await pi.mkdir(ctx("mkdir", `${PI}/host-karstbox`), "/host-karstbox", {
      recursive: true,
    });
    await pi.writeFile(
      ctx("open", `${PI}/host-karstbox/auth.json`),
      "/host-karstbox/auth.json",
      bytes("thin login"),
    );
    const held = (await navigator.locks.query()).held?.map((lock) => lock.name);
    expect(held).toEqual(
      expect.arrayContaining([
        `${FOLDER_LOCK_PREFIX}${KARSTBOX_FOLDER_ROOT}/pi`,
        `${FOLDER_LOCK_PREFIX}${KARSTBOX_FOLDER_ROOT}/outcomes`,
      ]),
    );
    await folders.close();
    expect([...storage.directories.get(KARSTBOX_FOLDER_ROOT)!.directories.keys()].sort()).toEqual([
      "conversations",
      "library-extensions",
      "node-modules",
      "outcomes",
      "pi",
      "secrets",
    ]);

    // The folder volume reads what the provider wrote, then writes for the provider to read.
    const entries = await openFolders({
      storage: storage as unknown as FileSystemDirectoryHandle,
      locks: navigator.locks,
      root: KARSTBOX_FOLDER_ROOT,
      mounts: KARSTBOX_HOST_FOLDERS,
    });
    const volume = entries.find((entry) => entry.mountId === 1)!.volume as FolderVolume;
    expect(text(await volume.readFile("host-karstbox/auth.json"))).toBe("thin login");
    await volume.writeFile("host-karstbox/auth.json", bytes("edge login"));
    await closeFolders(entries);

    const again = await start(storage, [], KARSTBOX_FOLDER_ROOT);
    expect(
      text(
        await provider(again, PI).readFile(
          ctx("open", `${PI}/host-karstbox/auth.json`),
          "/host-karstbox/auth.json",
        ),
      ),
    ).toBe("edge login");
  });

  it("lists and resets the folders through the same folder Worker script, once released", async () => {
    const storage = new FakeDirectory();
    const folders = await start(storage, [], KARSTBOX_FOLDER_ROOT);
    const pi = provider(folders, PI);
    await pi.mkdir(ctx("mkdir", `${PI}/agent`), "/agent", { recursive: false });
    for (const name of ["auth.json", "session.jsonl"])
      await pi.writeFile(ctx("open", `${PI}/agent/${name}`), `/agent/${name}`, bytes("{}"));
    const worker = { createWorker: () => inThreadWorker(storage) };
    const held = await failure(listHostFolders(worker));
    expect(held).toMatchObject({ code: "KST_STORAGE_FOLDER_UNAVAILABLE" });
    await folders.close();
    expect((await listHostFolders(worker)).pi).toEqual([
      "agent",
      "agent/auth.json",
      "agent/session.jsonl",
    ]);
    expect((await resetHostFolders({ ...worker, keep: { pi: ["agent/auth.json"] } })).pi).toEqual({
      removed: 1,
    });
    expect((await listHostFolders(worker)).pi).toEqual(["agent", "agent/auth.json"]);
  });

  it("refuses to open folders another runtime holds with KST_STORAGE_FOLDER_UNAVAILABLE, and opens them once released", async () => {
    const storage = new FakeDirectory();
    const first = await start(storage);
    const diagnostics: StorageFolderDiagnostic[] = [];
    // The second start waits LOCK_WAIT_MS (3 s) for the holder, as a reloaded page does.
    await expect(start(storage, diagnostics)).rejects.toMatchObject({
      code: "KST_STORAGE_FOLDER_UNAVAILABLE",
      params: { component: "storage-folder", mount: PI, reason: "held" },
    });
    expect(diagnostics.map((row) => row.code)).toEqual(["KST_STORAGE_FOLDER_UNAVAILABLE"]);
    await first.close();
    await expect(start(storage)).resolves.toBeDefined();
  }, 10_000);

  it("rejects a failed close coded (KST_BROWSER_RUNTIME_SUPERVISOR_FAILED teardown-failed) and still releases the Worker", async () => {
    const storage = new FakeDirectory();
    const folders = await start(storage);
    await provider(folders, PI).writeFile(ctx("open", `${PI}/a`), "/a", bytes("a"));
    // The final flush of the folder's handles fails.
    storage.directories.get(ROOT)!.directories.get("pi")!.failFlush = true;
    await expect(folders.close()).rejects.toMatchObject({
      name: "BrowserRuntimeBootError",
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      params: { component: "browser-runtime-supervisor", reason: "teardown-failed" },
      cause: expect.objectContaining({
        message: expect.stringContaining("storage-backed folder close failed: EIO"),
      }),
    });
    // Close is idempotent: the same coded refusal.
    await expect(folders.close()).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
    });
  });

  it("times each operation from when the Worker starts it, so a backlog does not time out", async () => {
    const queue: { id: number }[] = [];
    let running = false;
    let terminated = false;
    // Answers in order, each call 60 ms after the previous answer, under a 100 ms call timeout.
    const slow: HostFolderWorker = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage(data: unknown) {
        const message = data as { id: number; type: string };
        if (message.type === "open") {
          queueMicrotask(() =>
            slow.onmessage?.({ data: { id: message.id, value: { index: emptyIndexes() } } }),
          );
          return;
        }
        queue.push(message);
        const next = () => {
          const head = queue.shift();
          if (head === undefined) {
            running = false;
            return;
          }
          running = true;
          setTimeout(() => {
            slow.onmessage?.({
              data: { id: head.id, value: { result: new Uint8Array(0), changes: [] } },
            });
            next();
          }, 60);
        };
        if (!running) next();
      },
      terminate() {
        terminated = true;
      },
    };
    const folders = await startFolders({
      root: ROOT,
      createWorker: () => slow,
      callTimeoutMs: 100,
    });
    opened.push(folders);
    const pi = provider(folders, PI);
    const answers = await Promise.all(
      [1, 2, 3, 4].map(() => pi.readFile(ctx("open", `${PI}/a`), "/a")),
    );
    expect(answers).toHaveLength(4);
    expect(terminated).toBe(false);
  });

  it("answers every pending and later call EIO when the folder Worker stops answering", async () => {
    let terminated = false;
    const silent: HostFolderWorker = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage(data: unknown) {
        const message = data as { id: number; type: string };
        // Opens, then never answers a call.
        if (message.type === "open")
          queueMicrotask(() =>
            silent.onmessage?.({ data: { id: message.id, value: { index: emptyIndexes() } } }),
          );
      },
      terminate() {
        terminated = true;
      },
    };
    const diagnostics: StorageFolderDiagnostic[] = [];
    const folders = await startFolders({
      root: ROOT,
      createWorker: () => silent,
      callTimeoutMs: 50,
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    opened.push(folders);
    const pi = provider(folders, PI);
    expect((await failure(pi.writeFile(ctx("open", `${PI}/a`), "/a", bytes("a")))).code).toBe(
      "EIO",
    );
    expect(terminated).toBe(true);
    expect((await failure(pi.stat(ctx("stat", PI), "/"))).code).toBe("EIO");
    // One per folder.
    expect(diagnostics.map((row) => [row.code, row.repair.params.reason])).toEqual(
      KARSTBOX_HOST_FOLDERS.map(() => ["KST_STORAGE_FOLDER_UNAVAILABLE", "unavailable"]),
    );
  });
});

// The page's index of each folder (`folders.js`): stat and readdir are answered from it, and it
// changes only by what the Worker reports it committed. Whatever it answers must be what a fresh
// Worker replaying the folder's journal would answer.
describe("the page's folder index", () => {
  type Pi = ReturnType<typeof provider>;
  // Each folder set its own root: a Worker that died here never released its Web Locks.
  let roots = 0;
  const fresh = () => `${ROOT}-index-${++roots}`;
  const ok = (path: string) => ctx("open", `${PI}${path}`);

  /** The page's tree under the folder: `path kind size`, sorted. */
  async function pageView(pi: Pi) {
    const listing = (await pi.readdir(ctx("scandir", PI), "/", { recursive: true })) as {
      entries: { path: string; isDir: boolean; size: number }[];
    };
    return listing.entries
      .map((entry) => `${entry.path} ${entry.isDir ? "directory" : "file"} ${entry.size}`)
      .sort();
  }

  /** The tree a fresh volume replays from the folder's journal and data files. */
  async function replayView(storage: FakeDirectory, root: string) {
    const directory = storage.directories.get(root)!.directories.get("pi")!;
    const volume = await FolderVolume.open(directory as unknown as FileSystemDirectoryHandle);
    try {
      return (await volume.readdir("", { recursive: true }))
        .map((entry) => `/${entry.name} ${entry.kind} ${entry.size}`)
        .sort();
    } finally {
      await volume.close();
    }
  }

  /** Fails flush number `nth` of the folder's journal, counted from now, and no other. */
  function failJournalFlush(directory: FakeDirectory, nth: number) {
    let count = 0;
    directory.failFlush = (name) => name === "namespace.log" && ++count === nth;
  }

  async function seeded(pi: Pi) {
    await pi.mkdir(ok("/d"), "/d", { recursive: false });
    for (const name of ["x", "y", "z"])
      await pi.writeFile(ok(`/d/${name}`), `/d/${name}`, bytes(name));
    await pi.writeFile(ok("/r.txt"), "/r.txt", bytes("rename me"));
  }

  /** One mutation per kind, and the failure each meets mid-way. */
  const mutations: {
    name: string;
    run: (pi: Pi) => Promise<unknown>;
    fault: (directory: FakeDirectory) => void;
    /** Whether the entries end as the mutation makes them (only a flush failed) or not. */
    lands: boolean;
  }[] = [
    {
      name: "write of a new file whose data flush fails after its entry committed",
      run: (pi) => pi.writeFile(ok("/new.txt"), "/new.txt", bytes("hello")),
      fault: (directory) => {
        directory.failFlush = (name) => name.startsWith("data-");
      },
      lands: true,
    },
    {
      name: "mkdir -p whose second directory's commit fails",
      run: (pi) => pi.mkdir(ok("/a/b/c"), "/a/b/c", { recursive: true }),
      fault: (directory) => failJournalFlush(directory, 2),
      lands: false,
    },
    {
      name: "recursive rm whose second removal's commit fails",
      run: (pi) => pi.rm(ok("/d"), "/d", { recursive: true, force: false }),
      fault: (directory) => failJournalFlush(directory, 2),
      lands: false,
    },
    {
      name: "rename whose commit fails",
      run: (pi) => pi.rename(ok("/r.txt"), "/r.txt", "/d/r.txt"),
      fault: (directory) => failJournalFlush(directory, 1),
      lands: false,
    },
  ];

  it("answers stat and readdir without asking the Worker", async () => {
    const storage = new FakeDirectory();
    const root = fresh();
    const worker = inThreadWorker(storage);
    const folders = await startFolders({ root, createWorker: () => worker });
    opened.push(folders);
    const pi = provider(folders, PI);
    await seeded(pi);
    worker.posted.length = 0;
    expect(await pageView(pi)).toEqual(await replayView(storage, root));
    expect((await pi.stat(ok("/d/x"), "/d/x")) as { size: number }).toMatchObject({ size: 1 });
    expect((await failure(pi.stat(ok("/d/x/no"), "/d/x/no"))).code).toBe("ENOTDIR");
    expect((await failure(pi.stat(ok("/none"), "/none"))).code).toBe("ENOENT");
    expect(worker.posted).toEqual([]);
  });

  for (const mutation of mutations) {
    it(`agrees with a journal replay after a ${mutation.name}`, async () => {
      // What the mutation makes when nothing fails.
      const whole = provider(await start(new FakeDirectory(), [], fresh()), PI);
      await seeded(whole);
      await mutation.run(whole);
      const succeeded = await pageView(whole);

      const storage = new FakeDirectory();
      const root = fresh();
      const pi = provider(await start(storage, [], root), PI);
      await seeded(pi);
      const directory = storage.directories.get(root)!.directories.get("pi")!;
      mutation.fault(directory);
      expect((await failure(mutation.run(pi))).code).toBe("EIO");
      directory.failFlush = false;
      const after = await pageView(pi);
      expect(after).toEqual(await replayView(storage, root));
      // A failed flush leaves the entries as written; a failed commit leaves the change undone or
      // part done.
      if (mutation.lands) expect(after).toEqual(succeeded);
      else expect(after).not.toEqual(succeeded);
      // The volume stayed whole: later calls are served, and still agree.
      await pi.writeFile(ok("/later.txt"), "/later.txt", bytes("later"));
      expect(await pageView(pi)).toEqual(await replayView(storage, root));
    });
  }

  it("refuses EIO once a failed commit breaks the volume, never serving what it held", async () => {
    const storage = new FakeDirectory();
    const root = fresh();
    const pi = provider(await start(storage, [], root), PI);
    await seeded(pi);
    const directory = storage.directories.get(root)!.directories.get("pi")!;
    // The record is written, its flush fails, and so does cutting it back: storage may hold it.
    directory.failFlush = (name) => name === "namespace.log";
    directory.failTruncate = (name) => name === "namespace.log";
    expect((await failure(pi.mkdir(ok("/m"), "/m", { recursive: false }))).code).toBe("EIO");
    directory.failFlush = false;
    directory.failTruncate = undefined;
    expect((await failure(pi.stat(ok("/d"), "/d"))).code).toBe("EIO");
    expect((await failure(pi.readdir(ctx("scandir", PI), "/"))).code).toBe("EIO");
    expect((await failure(pi.writeFile(ok("/w"), "/w", bytes("w")))).code).toBe("EIO");
    // This fake's write lands before the failed flush, so a replay holds the mkdir the page
    // never acknowledged; the page answers nothing from its index any more.
    expect(await replayView(storage, root)).toContain("/m directory 0");
  });

  for (const op of ["writeFile", "append"] as const)
    it(`answers EIO when the size read after a ${op}'s flush fails, though its bytes landed`, async () => {
      const storage = new FakeDirectory();
      const root = fresh();
      const pi = provider(await start(storage, [], root), PI);
      await seeded(pi);
      const directory = storage.directories.get(root)!.directories.get("pi")!;
      let flushed = false;
      directory.failFlush = (name) => {
        if (name.startsWith("data-")) flushed = true;
        return false;
      };
      directory.failGetSize = (name) => name.startsWith("data-") && flushed;
      expect((await failure(pi[op](ok("/r.txt"), "/r.txt", bytes("+more")))).code).toBe("EIO");
      directory.failGetSize = undefined;
      // The index holds the old size: the page serves nothing from it any more.
      expect((await failure(pi.stat(ok("/r.txt"), "/r.txt"))).code).toBe("EIO");
      expect((await failure(pi.readdir(ctx("scandir", PI), "/"))).code).toBe("EIO");
      expect((await failure(pi.readFile(ok("/r.txt"), "/r.txt"))).code).toBe("EIO");
      expect(await replayView(storage, root)).toContain(
        `/r.txt file ${op === "append" ? "rename me+more".length : "+more".length}`,
      );
    });

  it("fails the Worker when it cannot post a committed call's answer", async () => {
    const storage = new FakeDirectory();
    const root = fresh();
    let armed = false;
    const pi = provider(
      await start(storage, [], root, (message) =>
        armed && message.type === "call" ? "unposted" : undefined,
      ),
      PI,
    );
    await seeded(pi);
    armed = true;
    expect((await failure(pi.mkdir(ok("/m"), "/m", { recursive: false }))).code).toBe("EIO");
    // The mkdir committed, but its changes never reached the index: nothing is served from it.
    expect((await failure(pi.stat(ctx("stat", PI), "/"))).code).toBe("EIO");
    expect(await replayView(storage, root)).toContain("/m directory 0");
  });

  it("agrees with a journal replay through directory renames, replacements and refusals", async () => {
    const storage = new FakeDirectory();
    const root = fresh();
    const pi = provider(await start(storage, [], root), PI);
    const steps: [string, () => Promise<unknown>][] = [
      ["mkdir -p /a/b/c", () => pi.mkdir(ok("/a/b/c"), "/a/b/c", { recursive: true })],
      ["write /a/b/c/f", () => pi.writeFile(ok("/a/b/c/f"), "/a/b/c/f", bytes("x"))],
      ["write /a/g", () => pi.writeFile(ok("/a/g"), "/a/g", bytes("yy"))],
      ["mkdir /t", () => pi.mkdir(ok("/t"), "/t", { recursive: false })],
      ["mkdir /t/empty", () => pi.mkdir(ok("/t/empty"), "/t/empty", { recursive: false })],
      ["rename /a onto empty /t/empty", () => pi.rename(ok("/a"), "/a", "/t/empty")],
      ["rename /t/empty/b /b2", () => pi.rename(ok("/t/empty/b"), "/t/empty/b", "/b2")],
      ["append /b2/c/f", () => pi.append(ok("/b2/c/f"), "/b2/c/f", bytes("zz"))],
      ["rm -r /t", () => pi.rm(ok("/t"), "/t", { recursive: true, force: false })],
      ["mkdir /t again", () => pi.mkdir(ok("/t"), "/t", { recursive: false })],
      ["rename /b2 /t/b2", () => pi.rename(ok("/b2"), "/b2", "/t/b2")],
      [
        "rename a file onto its directory",
        () => pi.rename(ok("/t/b2/c/f"), "/t/b2/c/f", "/t/b2/c"),
      ],
      [
        "rm a full directory",
        () => pi.rm(ok("/t/b2/c"), "/t/b2/c", { recursive: false, force: false }),
      ],
      [
        "rm /t/b2/c/f",
        () => pi.rm(ok("/t/b2/c/f"), "/t/b2/c/f", { recursive: false, force: false }),
      ],
    ];
    const codes: string[] = [];
    for (const [name, step] of steps) {
      codes.push(
        await step().then(
          () => "ok",
          (error: { code?: string }) => String(error.code),
        ),
      );
      expect(await pageView(pi), name).toEqual(await replayView(storage, root));
    }
    expect(codes.filter((code) => code !== "ok")).toHaveLength(2);
    expect(await pageView(pi)).toEqual([
      "/t directory 0",
      "/t/b2 directory 0",
      "/t/b2/c directory 0",
    ]);
  });

  it("agrees with a journal replay after two guests change one folder at once", async () => {
    const storage = new FakeDirectory();
    const root = fresh();
    const folders = await start(storage, [], root);
    const [one, two] = [provider(folders, PI), provider(folders, PI)];
    await one.mkdir(ok("/shared"), "/shared", { recursive: false });
    const guest = async (pi: Pi, me: string) => {
      await pi.mkdir(ok(`/${me}/d`), `/${me}/d`, { recursive: true });
      for (let at = 0; at < 6; at++) {
        await pi.writeFile(ok(`/${me}/d/${at}`), `/${me}/d/${at}`, bytes(me.repeat(at)));
        await pi.append(ok("/shared/log"), "/shared/log", bytes(`${me}${at};`));
        await pi.writeFile(ok("/shared/last"), "/shared/last", bytes(me));
      }
      await pi.rename(ok(`/${me}/d`), `/${me}/d`, `/shared/${me}`);
      await pi.rm(ok(`/shared/${me}/0`), `/shared/${me}/0`, { recursive: false, force: false });
      await pi.rm(ok(`/${me}`), `/${me}`, { recursive: true, force: false });
    };
    await Promise.all([guest(one, "one"), guest(two, "two")]);
    const replayed = await replayView(storage, root);
    expect(await pageView(one)).toEqual(replayed);
    expect(await pageView(two)).toEqual(replayed);
    expect(replayed).toContain(`/shared/log file ${"one0;".length * 12}`);
    expect(replayed.filter((line) => line.startsWith("/shared/one/"))).toHaveLength(5);
    expect(replayed.filter((line) => line.startsWith("/shared/two/"))).toHaveLength(5);
  });

  for (const mutation of mutations)
    for (const when of ["before", "after"] as const) {
      it(`refuses EIO when the Worker dies ${when} running a ${mutation.name.split(" whose")[0]}`, async () => {
        const storage = new FakeDirectory();
        const root = fresh();
        let armed = false;
        const folders = await startFolders({
          root,
          createWorker: () =>
            inThreadWorker(storage, (message) =>
              armed && message.type === "call" ? when : undefined,
            ),
        });
        opened.push(folders);
        const pi = provider(folders, PI);
        await seeded(pi);
        const before = await pageView(pi);
        armed = true;
        expect((await failure(mutation.run(pi))).code).toBe("EIO");
        // Unacknowledged, so not in the index; and the index is not served any more.
        expect((await failure(pi.stat(ctx("stat", PI), "/"))).code).toBe("EIO");
        expect((await failure(pi.readdir(ctx("scandir", PI), "/"))).code).toBe("EIO");
        const replayed = await replayView(storage, root);
        if (when === "before") expect(replayed).toEqual(before);
        else expect(replayed).not.toEqual(before);
      });
    }
});

// `/workspace/node_modules` (`docs/specs/browser-runtime.md#installed-packages`) is the `node-modules` folder behind
// browser-node's memory layer, with the image's held packages served from the image.
describe("storage-backed node_modules", () => {
  const MODULES = "/workspace/node_modules";
  const VERSION = "a".repeat(64);
  const HELD = [
    "node_modules/held",
    "node_modules/held/node_modules/inner",
    "node_modules/@scope/kept",
  ];
  const record = (held: string[], image = VERSION, lockfile: string | null = null) =>
    bytes(
      JSON.stringify({
        schema: "karst.node-modules-install.v1",
        image,
        held,
        lockfile,
      }),
    );

  /** The router over `storage`'s folder; `calls` counts what reaches the folder's provider and its packs. */
  async function mount(
    storage: FakeDirectory,
    {
      sink = events(),
      cacheBytes,
      root = ROOT,
      dies,
    }: { sink?: Events; cacheBytes?: number; root?: string; dies?: Fault } = {},
  ) {
    const folders = await start(storage, [], root, dies);
    const calls: string[] = [];
    const raw = provider(folders, MODULES, sink);
    const counted = Object.fromEntries(
      Object.entries(raw).map(([key, value]) => [
        key,
        typeof value !== "function" || key === "check"
          ? value
          : (...args: unknown[]) => {
              calls.push(`${key} ${String(args[1])}`);
              return (value as (...a: unknown[]) => unknown).apply(raw, args);
            },
      ]),
    );
    const image = createMemoryProvider({ name: "image" });
    image.put("/held/package.json", bytes('{"name":"held"}'));
    image.put("/held/node_modules/inner/index.js", bytes("inner"));
    image.put("/@scope/kept/index.js", bytes("kept"));
    image.put("/dropped/index.js", bytes("dropped"));
    const packs = Object.fromEntries(
      Object.entries(raw.packs).map(([key, value]) => [
        key,
        key === "check"
          ? value
          : (...args: unknown[]) => {
              calls.push(`pack.${key} ${String((args[1] as string | undefined) ?? "")}`);
              return (value as (...a: unknown[]) => unknown)(...args);
            },
      ]),
    );
    const router = nodeModulesProvider({
      image,
      imageVersion: VERSION,
      fsError,
      prefix: MODULES,
      events: sink,
      folder: counted as never,
      packs: packs as never,
      imageLocations: new Set(HELD),
      ...(cacheBytes === undefined ? {} : { cacheBytes }),
    });
    return { folders, router, calls, sink };
  }
  const names = async (router: FolderProvider, path: string) =>
    (
      (await router.readdir(ctx("scandir", MODULES + path), path)) as {
        entries: { name: string }[];
      }
    ).entries
      .map((entry) => entry.name)
      .sort();

  it("keeps at most its byte bound, dropping the least recently read first", async () => {
    const storage = new FakeDirectory();
    const { router, calls } = await mount(storage, { cacheBytes: 10 });
    await router.writeFile(ctx("open", MODULES + INSTALL_RECORD), INSTALL_RECORD, record(HELD));
    await router.mkdir(ctx("mkdir", `${MODULES}/p`), "/p", { recursive: true });
    for (const [name, size] of [
      ["a", 4],
      ["b", 4],
      ["c", 4],
      ["big", 11],
    ] as const)
      await router.writeFile(
        ctx("open", `${MODULES}/p/${name}`),
        `/p/${name}`,
        bytes("x".repeat(size)),
      );
    const read = async (name: string) => {
      calls.length = 0;
      await router.readFile(ctx("open", `${MODULES}/p/${name}`), `/p/${name}`);
      return calls.filter((call) => call.startsWith("readFile")).length;
    };
    expect([await read("a"), await read("b"), await read("a")]).toEqual([1, 1, 0]);
    // 12 bytes do not fit in 10: `b`, read least recently, goes.
    expect([await read("c"), await read("a"), await read("b")]).toEqual([1, 0, 1]);
    // Larger than the whole bound: never kept.
    expect([await read("big"), await read("big")]).toEqual([1, 1]);
  });

  it("answers a repeat read from memory; a write is visible at once and after a relaunch", async () => {
    const storage = new FakeDirectory();
    const first = await mount(storage);
    await first.router.writeFile(
      ctx("open", MODULES + INSTALL_RECORD),
      INSTALL_RECORD,
      record(HELD),
    );
    await first.router.mkdir(ctx("mkdir", `${MODULES}/octokit`), "/octokit", { recursive: true });
    await first.router.writeFile(
      ctx("open", `${MODULES}/octokit/index.js`),
      "/octokit/index.js",
      bytes("v1"),
    );
    first.calls.length = 0;
    const firstRead = () =>
      first.router.readFile(ctx("open", `${MODULES}/octokit/index.js`), "/octokit/index.js");
    expect(text(await firstRead())).toBe("v1");
    expect(first.calls).toEqual(["readFile /octokit/index.js"]);
    first.calls.length = 0;
    expect(text(await firstRead())).toBe("v1");
    expect(first.calls, "the read bytes are in memory").toEqual([]);
    await first.folders.close();

    const second = await mount(storage);
    const read = () =>
      second.router.readFile(ctx("open", `${MODULES}/octokit/index.js`), "/octokit/index.js");
    expect(text(await read())).toBe("v1");
    expect(second.calls.filter((call) => call.startsWith("readFile /octokit"))).toEqual([
      "readFile /octokit/index.js",
    ]);
    second.calls.length = 0;
    expect(text(await read())).toBe("v1");
    expect(second.calls).toEqual([]);
    await second.router.writeFile(
      ctx("open", `${MODULES}/octokit/index.js`),
      "/octokit/index.js",
      bytes("v2"),
    );
    expect(text(await read())).toBe("v2");
    // Installed: package files are the installer's alone until its next install starts.
    await second.router.writeFile(
      ctx("open", MODULES + INSTALL_RECORD),
      INSTALL_RECORD,
      record(HELD, VERSION, "{}"),
    );
    for (const change of [
      () =>
        second.router.writeFile(
          ctx("open", `${MODULES}/octokit/index.js`),
          "/octokit/index.js",
          bytes("v3"),
        ),
      () => second.router.mkdir(ctx("mkdir", `${MODULES}/other`), "/other", { recursive: true }),
      () =>
        second.router.rm(ctx("rm", `${MODULES}/octokit`), "/octokit", {
          recursive: true,
          force: true,
        }),
      () => second.router.rm(ctx("rm", MODULES), "/", { recursive: true, force: true }),
      () => second.router.mkdir(ctx("mkdir", `${MODULES}/@new`), "/@new", { recursive: true }),
      () =>
        second.router.mkdir(
          ctx("mkdir", `${MODULES}/octokit/node_modules/b`),
          "/octokit/node_modules/b",
          { recursive: true },
        ),
    ])
      await expect(change()).rejects.toMatchObject({ code: "EROFS" });
    expect(text(await read())).toBe("v2");
    // `mkdir -p` of a directory that is there changes nothing.
    await second.router.mkdir(ctx("mkdir", MODULES), "/", { recursive: true });
    await second.router.mkdir(ctx("mkdir", `${MODULES}/octokit`), "/octokit", { recursive: true });
    // Dot entries, such as the resolvers' load set, stay writable.
    await second.router.writeFile(ctx("open", `${MODULES}/.load`), "/.load", bytes("set"));
    await second.folders.close();
    const third = await mount(storage);
    await expect(
      third.router.writeFile(
        ctx("open", `${MODULES}/octokit/index.js`),
        "/octokit/index.js",
        bytes("v3"),
      ),
    ).rejects.toMatchObject({ code: "EROFS" });
    await third.router.writeFile(
      ctx("open", MODULES + INSTALL_RECORD),
      INSTALL_RECORD,
      record(HELD),
    );
    await third.router.writeFile(
      ctx("open", `${MODULES}/octokit/index.js`),
      "/octokit/index.js",
      bytes("v3"),
    );
    // Held image packages and the folder's own share the listing; nothing held was copied.
    expect(await names(third.router, "/")).toEqual(
      [".load", ".karst-install.json", "@scope", "held", "octokit"].sort(),
    );
    expect(await names(third.router, "/@scope")).toEqual(["kept"]);
    expect([...storage.directories.get(ROOT)!.directories.keys()]).toContain("node-modules");
  });

  it("serves held packages from the image read-only, and moves locations by the install record", async () => {
    const storage = new FakeDirectory();
    const { router, sink } = await mount(storage);
    const held = "/held/package.json";
    expect(text(await router.readFile(ctx("open", MODULES + held), held))).toBe('{"name":"held"}');
    expect(
      text(
        await router.readFile(
          ctx("open", `${MODULES}/held/node_modules/inner/index.js`),
          "/held/node_modules/inner/index.js",
        ),
      ),
    ).toBe("inner");
    // An image location the lock does not hold is not visible.
    await expect(router.stat(ctx("stat", `${MODULES}/dropped`), "/dropped")).rejects.toMatchObject({
      code: "ENOENT",
    });
    for (const write of [
      () => router.writeFile(ctx("open", MODULES + held), held, bytes("x")),
      () => router.rm(ctx("rm", `${MODULES}/held`), "/held", { recursive: true, force: true }),
      () => router.rm(ctx("rm", MODULES), "/", { recursive: true, force: true }),
    ])
      await expect(write()).rejects.toMatchObject({ code: "EROFS" });
    await expect(
      router.writeFile(ctx("open", MODULES + INSTALL_RECORD), INSTALL_RECORD, bytes("{}")),
    ).rejects.toMatchObject({ code: "EINVAL" });

    // The installer replaces `held` but keeps its nested `inner`: it records `held` as no longer held.
    await router.writeFile(
      ctx("open", MODULES + INSTALL_RECORD),
      INSTALL_RECORD,
      record(["node_modules/held/node_modules/inner", "node_modules/@scope/kept"]),
    );
    expect(sink.log).toEqual(
      expect.arrayContaining([`remove ${MODULES}/held`, `add ${MODULES}/held`]),
    );
    await expect(router.stat(ctx("stat", MODULES + held), held)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await router.mkdir(ctx("mkdir", `${MODULES}/held`), "/held", { recursive: true });
    await router.writeFile(
      ctx("open", MODULES + held),
      held,
      bytes('{"name":"held","version":"2"}'),
    );
    expect(await names(router, "/held")).toEqual(["node_modules", "package.json"]);
    expect(
      text(
        await router.readFile(
          ctx("open", `${MODULES}/held/node_modules/inner/index.js`),
          "/held/node_modules/inner/index.js",
        ),
      ),
    ).toBe("inner");
    await expect(
      router.rm(ctx("rm", `${MODULES}/held`), "/held", { recursive: true, force: true }),
    ).rejects.toMatchObject({ code: "EROFS" });
  });

  it("holds nothing under another image's record or an unreadable one", async () => {
    const storage = new FakeDirectory();
    const first = await mount(storage);
    await first.router.writeFile(
      ctx("open", MODULES + INSTALL_RECORD),
      INSTALL_RECORD,
      record(["node_modules/held"]),
    );
    await first.folders.close();
    const folders = await start(storage);
    const raw = provider(folders, MODULES);
    await raw.writeFile(
      ctx("open", MODULES + INSTALL_RECORD),
      INSTALL_RECORD,
      record(["node_modules/held"], "b".repeat(64)),
    );
    await folders.close();
    const second = await mount(storage);
    await expect(second.router.stat(ctx("stat", `${MODULES}/held`), "/held")).rejects.toMatchObject(
      { code: "ENOENT" },
    );
    await second.folders.close();
    // A torn record holds nothing either: the installer rewrites every location.
    const torn = await start(storage);
    await provider(torn, MODULES).writeFile(
      ctx("open", MODULES + INSTALL_RECORD),
      INSTALL_RECORD,
      bytes("{"),
    );
    await torn.close();
    const third = await mount(storage);
    await expect(third.router.stat(ctx("stat", `${MODULES}/held`), "/held")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  /** A pack (`folder-packs.js`) of `files`, path to text. */
  const pack = (files: Record<string, string>, mtime = 1) => {
    const header = bytes(
      JSON.stringify({
        files: Object.entries(files).map(([path, body]) => [path, bytes(body).length]),
        mtime,
      }),
    );
    const out = new Uint8Array(
      4 + header.length + Object.values(files).reduce((sum, body) => sum + bytes(body).length, 0),
    );
    new DataView(out.buffer).setUint32(0, header.length);
    out.set(header, 4);
    let offset = 4 + header.length;
    for (const body of Object.values(files)) {
      out.set(bytes(body), offset);
      offset += bytes(body).length;
    }
    return out;
  };
  const begin = (router: FolderProvider, lockfile: string | null = null) =>
    router.writeFile(
      ctx("open", MODULES + INSTALL_RECORD),
      INSTALL_RECORD,
      record(HELD, VERSION, lockfile),
    );
  const install = (router: FolderProvider, location: string, files: Record<string, string>) =>
    router.writeFile(
      ctx("open", `${MODULES}${PACKS}/${packName(location)}`),
      `${PACKS}/${packName(location)}`,
      pack(files),
    );
  const read = async (router: FolderProvider, path: string) =>
    text(await router.readFile(ctx("open", MODULES + path), path));
  const packFiles = (storage: FakeDirectory) => [
    ...(storage.directories
      .get(ROOT)!
      .directories.get("node-modules")!
      .directories.get("packs")
      ?.files.keys() ?? []),
  ];

  it("serves a package from its pack, which only an install changes", async () => {
    const storage = new FakeDirectory();
    const first = await mount(storage);
    await begin(first.router);
    first.sink.log.length = 0;
    await install(first.router, "node_modules/octokit", {
      "package.json": '{"name":"octokit"}',
      "lib/index.js": "v1",
    });
    expect(first.sink.log).toEqual([`remove ${MODULES}/octokit`, `add ${MODULES}/octokit`]);
    expect(await names(first.router, "/")).toEqual([
      ".karst-install.json",
      ".karst-packs",
      "@scope",
      "held",
      "octokit",
    ]);
    expect(await names(first.router, "/octokit")).toEqual(["lib", "package.json"]);
    expect(
      await first.router.stat(ctx("stat", `${MODULES}/octokit/lib`), "/octokit/lib"),
    ).toMatchObject({ isDir: true });
    await expect(
      first.router.stat(ctx("stat", `${MODULES}/octokit/x`), "/octokit/x"),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      first.router.stat(
        ctx("stat", `${MODULES}/octokit/package.json/x`),
        "/octokit/package.json/x",
      ),
    ).rejects.toMatchObject({ code: "ENOTDIR" });
    // Even during an install, a packed package changes only by its pack.
    await expect(
      first.router.writeFile(
        ctx("open", `${MODULES}/octokit/lib/index.js`),
        "/octokit/lib/index.js",
        bytes("v2"),
      ),
    ).rejects.toMatchObject({ code: "EROFS" });
    await begin(first.router, "{}");
    await first.folders.close();

    // A relaunch reads the pack's index and the bytes it is asked for, once; the folder holds no file of it.
    const second = await mount(storage);
    expect(await read(second.router, "/octokit/lib/index.js")).toBe("v1");
    expect(await read(second.router, "/octokit/lib/index.js")).toBe("v1");
    expect(second.calls.filter((call) => call.includes("octokit"))).toEqual([
      `pack.index ${packName("node_modules/octokit")}`,
      `pack.read ${packName("node_modules/octokit")}`,
    ]);
    expect(packFiles(storage)).toEqual([packName("node_modules/octokit")]);
    for (const change of [
      () => install(second.router, "node_modules/octokit", { "lib/index.js": "v2" }),
      () =>
        second.router.rm(ctx("rm", `${MODULES}/octokit`), "/octokit", {
          recursive: true,
          force: true,
        }),
      () =>
        second.router.rm(ctx("rm", `${MODULES}${PACKS}`), PACKS, { recursive: true, force: true }),
      () => second.router.rename(ctx("rename", `${MODULES}/octokit`), "/octokit", "/moved"),
    ])
      await expect(change()).rejects.toMatchObject({ code: "EROFS" });
    expect(await read(second.router, "/octokit/lib/index.js")).toBe("v1");
  });

  it("replaces and removes packed packages, nested ones with their parent", async () => {
    const storage = new FakeDirectory();
    const { router, folders } = await mount(storage);
    await begin(router);
    await install(router, "node_modules/a", { "index.js": "a1" });
    await install(router, "node_modules/a/node_modules/@s/b", { "index.js": "b" });
    expect(await names(router, "/a")).toEqual(["index.js", "node_modules"]);
    expect(await names(router, "/a/node_modules")).toEqual(["@s"]);
    expect(await read(router, "/a/node_modules/@s/b/index.js")).toBe("b");
    expect(await read(router, "/a/index.js")).toBe("a1");
    await install(router, "node_modules/a", { "index.js": "a2" });
    expect(await read(router, "/a/index.js")).toBe("a2");

    await router.rm(ctx("rm", `${MODULES}/a`), "/a", { recursive: true, force: true });
    expect(packFiles(storage)).toEqual([]);
    await expect(router.stat(ctx("stat", `${MODULES}/a`), "/a")).rejects.toMatchObject({
      code: "ENOENT",
    });

    for (const [location, body, code] of [
      ["node_modules/held", pack({ "index.js": "x" }), "EROFS"],
      ["node_modules/a/lib", pack({ "index.js": "x" }), "EINVAL"],
      ["node_modules/a", bytes("not a pack"), "EINVAL"],
      ["node_modules/a", pack({ "node_modules/b/index.js": "x" }), "EINVAL"],
    ] as const) {
      await expect(
        router.writeFile(
          ctx("open", `${MODULES}${PACKS}/${packName(location)}`),
          `${PACKS}/${packName(location)}`,
          body,
        ),
      ).rejects.toMatchObject({ code });
    }
    expect(packFiles(storage)).toEqual([]);

    await install(router, "node_modules/c", { "index.js": "c" });
    await folders.close();
    // Reset keeps no installed package.
    await resetFolders({
      storage: storage as unknown as FileSystemDirectoryHandle,
      locks: navigator.locks,
      root: ROOT,
      mounts: [{ mountId: 4, name: "node-modules" }],
    });
    expect(
      storage.directories.get(ROOT)!.directories.get("node-modules")!.directories.has("packs"),
    ).toBe(false);
  });

  it("never answers a read with another pack's bytes when the pack is replaced during it", async () => {
    const storage = new FakeDirectory();
    const { router } = await mount(storage);
    await begin(router);
    await install(router, "node_modules/a", { "a.js": "AAAA", "b.js": "old" });
    expect(await read(router, "/a/a.js")).toBe("AAAA");
    // The read of b.js uses the old index; the Worker runs it after the replacement.
    const replaced = install(router, "node_modules/a", { "z.js": "zzzzzzzz", "b.js": "new" });
    const during = read(router, "/a/b.js");
    await replaced;
    expect(await during).toBe("new");
  });

  it("stands a package directory for the packs under it while its own pack is replaced", async () => {
    const { router } = await mount(new FakeDirectory());
    await begin(router);
    await install(router, "node_modules/a/node_modules/b", { "index.js": "b" });
    expect(await names(router, "/")).toContain("a");
    expect(await router.stat(ctx("stat", `${MODULES}/a`), "/a")).toMatchObject({ isDir: true });
    expect(await names(router, "/a")).toEqual(["node_modules"]);
  });

  it("drops the bytes it kept for what a change touched: rm, rename and a failed write", async () => {
    const storage = new FakeDirectory();
    const { router } = await mount(storage);
    await begin(router);
    await router.mkdir(ctx("mkdir", `${MODULES}/p`), "/p", { recursive: true });
    const put = (path: string, body: string) =>
      router.writeFile(ctx("open", MODULES + path), path, bytes(body));
    const refused = (path: string) => failure(router.readFile(ctx("open", MODULES + path), path));
    await put("/p/a", "a1");
    await put("/p/b", "b1");
    expect([await read(router, "/p/a"), await read(router, "/p/b")]).toEqual(["a1", "b1"]);
    await router.rename(ctx("rename", `${MODULES}/p/a`), "/p/a", "/p/b");
    expect(await read(router, "/p/b")).toBe("a1");
    expect((await refused("/p/a")).code).toBe("ENOENT");
    // The failed write's bytes reached the file before its flush failed.
    const directory = storage.directories.get(ROOT)!.directories.get("node-modules")!;
    directory.failFlush = (name) => name.startsWith("data-");
    expect((await failure(put("/p/b", "b2"))).code).toBe("EIO");
    directory.failFlush = false;
    expect(await read(router, "/p/b")).toBe("b2");
    await router.rm(ctx("rm", `${MODULES}/p`), "/p", { recursive: true, force: false });
    expect((await refused("/p/b")).code).toBe("ENOENT");
  });

  it("answers nothing it kept once the folder Worker fails, though the pack it was writing landed", async () => {
    const storage = new FakeDirectory();
    const root = `${ROOT}-modules-worker`;
    let dies = false;
    const { router } = await mount(storage, {
      root,
      dies: (message) => (dies && message.op === "packWrite" ? "after" : undefined),
    });
    await begin(router);
    await install(router, "node_modules/a", { "index.js": "a1" });
    await router.writeFile(ctx("open", `${MODULES}/.own`), "/.own", bytes("own"));
    expect([await read(router, "/a/index.js"), await read(router, "/.own")]).toEqual(["a1", "own"]);
    dies = true;
    expect((await failure(install(router, "node_modules/a", { "index.js": "a2" }))).code).toBe(
      "EIO",
    );
    const packs = storage.directories.get(root)!.directories.get("node-modules")!.directories;
    expect(text(packs.get("packs")!.files.get(packName("node_modules/a"))!.bytes)).toContain("a2");
    for (const path of ["/a/index.js", "/.own"])
      expect((await failure(router.readFile(ctx("open", MODULES + path), path))).code).toBe("EIO");
    expect((await failure(router.stat(ctx("stat", `${MODULES}/a`), "/a"))).code).toBe("EIO");
  });

  it("places paths in the npm tree", () => {
    expect(packagePlace("/")).toEqual({ kind: "modules", base: "node_modules" });
    expect(packagePlace("/.karst-install.json")).toEqual({
      kind: "record",
      base: "node_modules",
    });
    expect(packagePlace("/@s")).toEqual({ kind: "scope", base: "node_modules", scope: "@s" });
    expect(packagePlace("/@s/p")).toEqual({
      kind: "package",
      location: "node_modules/@s/p",
      root: true,
    });
    expect(packagePlace("/a/lib/x.js")).toEqual({
      kind: "package",
      location: "node_modules/a",
      root: false,
    });
    expect(packagePlace("/a/node_modules")).toEqual({
      kind: "modules",
      base: "node_modules/a/node_modules",
    });
    expect(packagePlace("/a/node_modules/@s/b/i.js")).toEqual({
      kind: "package",
      location: "node_modules/a/node_modules/@s/b",
      root: false,
    });
  });
});
