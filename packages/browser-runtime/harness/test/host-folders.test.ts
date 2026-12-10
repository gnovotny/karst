import { FOLDER_LOCK_PREFIX, KARSTBOX_PI_AGENT_SUBDIRECTORY } from "@karst/os/browser-storage";
// Storage-backed folders without Chrome: the folder volume
// over a fake OPFS directory, and the page relay's failure handling over a scripted Worker. The
// real Worker, OPFS and SDK bridge run in the offline service process check and the Chrome folder cases.
import { describe, expect, it } from "vitest";

import {
  backupFolders,
  FolderVolume,
  openFolders,
  closeFolders,
  folderLockName,
  holdFolderLock,
  resetFolders,
} from "../../web/host-folder-volume.js";
import {
  folderDiagnostic,
  resetHostFolders,
  StorageFolderError,
  KARSTBOX_BACKUP_SKIP,
  KARSTBOX_HOST_FOLDERS,
  KARSTBOX_RESET_KEEP,
  type HostFolderWorker,
} from "../../web/host-folders.js";

class DomError extends Error {
  constructor(name: string, message = name) {
    super(message);
    this.name = name;
  }
}

interface Faults {
  /** Total bytes the directory may hold; a growing write past it throws QuotaExceededError. */
  quota?: number;
  failFlush?: (name: string) => boolean;
  failTruncate?: (name: string) => boolean;
}

interface FakeFile {
  bytes: Uint8Array;
  lastModified: number;
}

class FakeDirectory {
  readonly files = new Map<string, FakeFile>();
  readonly directories = new Map<string, FakeDirectory>();
  readonly faults: Faults = {};

  async getDirectoryHandle(name: string, options: { create?: boolean } = {}) {
    let directory = this.directories.get(name);
    if (directory === undefined) {
      if (!options.create) throw new DomError("NotFoundError");
      directory = new FakeDirectory();
      this.directories.set(name, directory);
    }
    return directory;
  }

  used(): number {
    let total = 0;
    for (const file of this.files.values()) total += file.bytes.length;
    return total;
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

  #handle(name: string, file: FakeFile) {
    const directory = this;
    return {
      kind: "file" as const,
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
              directory.faults.quota !== undefined &&
              growth > 0 &&
              directory.used() + growth > directory.faults.quota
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
            if (directory.faults.failFlush?.(name))
              throw new DomError("InvalidStateError", "flush failed");
          },
          truncate(size: number) {
            if (directory.faults.failTruncate?.(name))
              throw new DomError("InvalidStateError", "truncate failed");
            const next = new Uint8Array(size);
            next.set(file.bytes.subarray(0, size));
            file.bytes = next;
            file.lastModified = Date.now();
          },
          getSize() {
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

async function open(directory: FakeDirectory): Promise<FolderVolume> {
  return FolderVolume.open(directory as unknown as FileSystemDirectoryHandle);
}

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (value: unknown) => new TextDecoder().decode(value as Uint8Array);

async function writeFile(volume: FolderVolume, path: string, content: string) {
  await volume.writeFile(path, bytes(content));
}

async function readFile(volume: FolderVolume, path: string): Promise<string> {
  return text(await volume.readFile(path));
}

async function failure(promise: Promise<unknown>): Promise<{ code: string; storage: boolean }> {
  try {
    await promise;
  } catch (error) {
    return {
      code: (error as { code: string }).code,
      storage: (error as { storage: boolean }).storage,
    };
  }
  throw new Error("expected the folder call to fail");
}

describe("storage-backed folder volume", () => {
  it("keeps files, directories and sizes across a reopen of the same storage", async () => {
    const directory = new FakeDirectory();
    const volume = await open(directory);
    await volume.mkdir(KARSTBOX_PI_AGENT_SUBDIRECTORY);
    await writeFile(volume, `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`, '{"key":"secret"}');
    await writeFile(volume, `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`, "{}");
    await volume.append(`${KARSTBOX_PI_AGENT_SUBDIRECTORY}/session.jsonl`, bytes("one\n"));
    await volume.append(`${KARSTBOX_PI_AGENT_SUBDIRECTORY}/session.jsonl`, bytes("two\n"));
    await volume.close();

    const reopened = await open(directory);
    expect(reopened.list()).toEqual([
      KARSTBOX_PI_AGENT_SUBDIRECTORY,
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`,
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/session.jsonl`,
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`,
    ]);
    expect(await readFile(reopened, `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/session.jsonl`)).toBe(
      "one\ntwo\n",
    );
    expect(await reopened.stat(`${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`)).toMatchObject({
      kind: "file",
      size: 16,
    });
    expect(await reopened.readdir(KARSTBOX_PI_AGENT_SUBDIRECTORY)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`,
          kind: "file",
          size: 16,
        }),
        expect.objectContaining({
          name: `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`,
          kind: "file",
          size: 2,
        }),
      ]),
    );
  });

  it("publishes an atomic replace by rename and frees the replaced bytes", async () => {
    const directory = new FakeDirectory();
    const volume = await open(directory);
    await volume.mkdir("drafts");
    await writeFile(volume, "drafts/record.json", "old");
    await writeFile(volume, "drafts/record.json.tmp", "new");
    await volume.rename("drafts/record.json.tmp", "drafts/record.json");
    expect(await readFile(volume, "drafts/record.json")).toBe("new");
    expect([...directory.files.keys()].filter((name) => name.startsWith("data-"))).toHaveLength(1);
    expect(await failure(volume.rm("drafts"))).toEqual({
      code: "ENOTEMPTY",
      storage: false,
    });
    await volume.rm("drafts/record.json");
    await volume.rm("drafts");
    // The mount point exists: `mkdir` of the folder root answers EEXIST.
    expect(await failure(volume.mkdir(""))).toEqual({
      code: "EEXIST",
      storage: false,
    });
    await volume.close();
    expect((await open(directory)).list()).toEqual([]);
  });

  it("replaces a file's bytes with one data flush, cutting the old bytes past them", async () => {
    const directory = new FakeDirectory();
    const volume = await open(directory);
    await writeFile(volume, "big.bin", "x".repeat(200_000));
    const flushed: string[] = [];
    directory.faults.failFlush = (name) => (flushed.push(name), false);
    await writeFile(volume, "big.bin", "short");
    expect(flushed).toEqual([expect.stringMatching(/^data-/)]);
    expect(await readFile(volume, "big.bin")).toBe("short");
    expect(text(await volume.readFile("big.bin", 1, 3))).toBe("hor");
  });

  it("appends at the end with one data flush, and keeps the old bytes past the quota", async () => {
    const directory = new FakeDirectory();
    const volume = await open(directory);
    await writeFile(volume, "pi.jsonl", "x".repeat(100_000));
    const flushed: string[] = [];
    directory.faults.failFlush = (name) => (flushed.push(name), false);
    await volume.append("pi.jsonl", bytes("line\n"));
    expect(flushed).toEqual([expect.stringMatching(/^data-/)]);
    expect(text(await volume.readFile("pi.jsonl", 100_000))).toBe("line\n");
    directory.faults.quota = directory.used() + 4;
    expect(await failure(volume.append("pi.jsonl", bytes("y".repeat(64))))).toEqual({
      code: "ENOSPC",
      storage: true,
    });
    expect(await volume.stat("pi.jsonl")).toMatchObject({ size: 100_005 });
  });

  it("drops a torn final journal record and orphaned bytes, and refuses a foreign journal", async () => {
    const directory = new FakeDirectory();
    const volume = await open(directory);
    await writeFile(volume, "kept.json", "kept");
    await volume.close();
    const journal = directory.files.get("namespace.log")!;
    const torn = bytes('["file","lost.json",9');
    const grown = new Uint8Array(journal.bytes.length + torn.length);
    grown.set(journal.bytes);
    grown.set(torn, journal.bytes.length);
    journal.bytes = grown;
    directory.files.set("data-9", { bytes: bytes("orphan"), lastModified: Date.now() });

    const reopened = await open(directory);
    expect(reopened.list()).toEqual(["kept.json"]);
    expect(directory.files.has("data-9")).toBe(false);
    expect(text(directory.files.get("namespace.log")!.bytes).endsWith("\n")).toBe(true);
    await reopened.close();

    directory.files.get("namespace.log")!.bytes = bytes('{"other":1}\n');
    expect(await failure(open(directory))).toEqual({ code: "EIO", storage: true });
  });

  it("refuses to open when the journal names bytes that are missing", async () => {
    const directory = new FakeDirectory();
    const volume = await open(directory);
    await writeFile(volume, "a.json", "a");
    await volume.close();
    for (const name of [...directory.files.keys()])
      if (name.startsWith("data-")) directory.files.delete(name);
    expect(await failure(open(directory))).toEqual({ code: "EIO", storage: true });
  });

  it("answers a write past the quota with ENOSPC and keeps the size storage holds", async () => {
    const directory = new FakeDirectory();
    const volume = await open(directory);
    await writeFile(volume, "small.json", "x".repeat(10));
    directory.faults.quota = directory.used() + 4;
    expect(await failure(volume.writeFile("small.json", bytes("y".repeat(74))))).toEqual({
      code: "ENOSPC",
      storage: true,
    });
    expect(await volume.stat("small.json")).toMatchObject({ kind: "file", size: 10 });
    // A namespace change past the quota is rolled out of the journal: a reopen does not see it.
    directory.faults.quota = directory.used();
    expect(await failure(volume.mkdir("refused"))).toEqual({
      code: "ENOSPC",
      storage: true,
    });
    expect(await failure(volume.stat("refused"))).toEqual({
      code: "ENOENT",
      storage: false,
    });
    await volume.close();
    directory.faults.quota = undefined;
    expect((await open(directory)).list()).toEqual(["small.json"]);
  });

  it("surfaces a failed data flush on the write itself", async () => {
    const directory = new FakeDirectory();
    const volume = await open(directory);
    directory.faults.failFlush = (name) => name.startsWith("data-");
    expect(await failure(volume.writeFile("pi.jsonl", bytes("line\n")))).toEqual({
      code: "EIO",
      storage: true,
    });
  });

  it("breaks the folder when a failed journal commit cannot be rolled back", async () => {
    const directory = new FakeDirectory();
    const volume = await open(directory);
    directory.faults.failFlush = (name) => name === "namespace.log";
    directory.faults.failTruncate = (name) => name === "namespace.log";
    expect(await failure(volume.mkdir("a"))).toEqual({ code: "EIO", storage: true });
    directory.faults.failFlush = undefined;
    directory.faults.failTruncate = undefined;
    // Storage may hold the record the guest was told failed; no later call is acknowledged.
    expect(await failure(volume.stat(""))).toEqual({ code: "EIO", storage: true });
    expect(await failure(volume.mkdir("b"))).toEqual({ code: "EIO", storage: true });
  });

  it("removes everything but the kept files and their directories", async () => {
    const directory = new FakeDirectory();
    const volume = await open(directory);
    await volume.mkdir(`${KARSTBOX_PI_AGENT_SUBDIRECTORY}/sessions`, { recursive: true });
    await writeFile(volume, `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`, "{}");
    await writeFile(volume, `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`, "{}");
    await writeFile(volume, `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/agent-provider.json`, "{}");
    await writeFile(volume, `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/models.json`, "{}");
    await writeFile(volume, `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/sessions/one.jsonl`, "{}");
    expect(
      await volume.removeAllExcept([
        `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`,
        `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`,
        `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/agent-provider.json`,
      ]),
    ).toBe(3);
    await volume.close();
    expect((await open(directory)).list()).toEqual([
      KARSTBOX_PI_AGENT_SUBDIRECTORY,
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/agent-provider.json`,
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`,
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`,
    ]);
    expect([...directory.files.keys()].filter((name) => name.startsWith("data-"))).toHaveLength(3);
  });

  it("gives entries modification times that a lock's staleness check can trust", async () => {
    const directory = new FakeDirectory();
    const volume = await open(directory);
    const before = Date.now();
    // proper-lockfile: mkdir the lock, then `mtime < now - stale` means a dead holder.
    await volume.mkdir("auth.json.lock");
    const lock = await volume.stat("auth.json.lock");
    expect(lock.mtime).toBeGreaterThanOrEqual(before);
    expect(lock.mtime).toBeLessThanOrEqual(Date.now());
    await writeFile(volume, "auth.json", "{}");
    const written = await volume.stat("auth.json");
    expect(written).toMatchObject({ kind: "file", size: 2 });
    expect(written.mtime).toBeGreaterThanOrEqual(lock.mtime);
    const root = await volume.stat("");
    expect(root.mtime).toBeGreaterThanOrEqual(before);
    await volume.close();
    // A reopen keeps the directory's journal time and the file's storage time.
    directory.files.get(
      [...directory.files.keys()].find((name) => name.startsWith("data-"))!,
    )!.lastModified = 1_700_000_000_000;
    const reopened = await open(directory);
    expect(await reopened.stat("auth.json.lock")).toMatchObject({ mtime: lock.mtime });
    expect(await reopened.stat("auth.json")).toMatchObject({
      mtime: 1_700_000_000_000,
    });
  });

  it("keeps a new file's bytes when its journal record may have reached storage", async () => {
    const directory = new FakeDirectory();
    const volume = await open(directory);
    directory.faults.failFlush = (name) => name === "namespace.log";
    directory.faults.failTruncate = (name) => name === "namespace.log";
    expect(await failure(volume.writeFile("new.json", bytes("new")))).toEqual({
      code: "EIO",
      storage: true,
    });
    directory.faults.failFlush = undefined;
    directory.faults.failTruncate = undefined;
    // The record was written before the failed flush: a reopen replays it and finds its bytes.
    expect((await open(directory)).list()).toEqual(["new.json"]);
  });

  it("holds one Web Lock per folder: a second runtime gets EBUSY until release", async () => {
    const name = `${FOLDER_LOCK_PREFIX}test-${Math.random()}/pi`;
    const release = await holdFolderLock(navigator.locks, name);
    expect(await failure(holdFolderLock(navigator.locks, name, { waitMs: 50 }))).toEqual({
      code: "EBUSY",
      storage: false,
    });
    await release();
    await (
      await holdFolderLock(navigator.locks, name)
    )();
  });

  it("waits for a lock a closing document still holds, as after a reload", async () => {
    const name = `${FOLDER_LOCK_PREFIX}test-${Math.random()}/pi`;
    const release = await holdFolderLock(navigator.locks, name);
    setTimeout(() => void release(), 100);
    await (
      await holdFolderLock(navigator.locks, name, { waitMs: 3_000 })
    )();
  });
});

describe("storage-backed folder reset", () => {
  const root = () => `reset-${Math.random().toString(36).slice(2)}`;
  const MOUNTS = [
    { mountId: 1, name: "pi", keep: [`${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`] },
    { mountId: 2, name: "outcomes", keep: [] },
  ];

  async function seed(
    storage: FakeDirectory,
    top: string,
    name: string,
    files: string[],
  ): Promise<FakeDirectory> {
    const directory = await (
      await storage.getDirectoryHandle(top, { create: true })
    ).getDirectoryHandle(name, { create: true });
    const volume = await open(directory);
    for (const path of files) {
      if (path.includes("/"))
        await volume.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
      await writeFile(volume, path, "{}");
    }
    await volume.close();
    return directory;
  }

  const store = (storage: FakeDirectory, top: string, waitMs = 50) => ({
    storage: storage as unknown as FileSystemDirectoryHandle,
    locks: navigator.locks,
    root: top,
    mounts: MOUNTS,
    waitMs,
  });

  it("removes everything but each folder's keep list", async () => {
    const storage = new FakeDirectory();
    const top = root();
    const pi = await seed(storage, top, "pi", [
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`,
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/sessions/one.jsonl`,
    ]);
    const outcomes = await seed(storage, top, "outcomes", ["agent/one.json", "drafts/two.json"]);
    expect(await resetFolders(store(storage, top))).toEqual({
      pi: { removed: 2 },
      outcomes: { removed: 4 },
    });
    expect((await open(pi)).list()).toEqual([
      KARSTBOX_PI_AGENT_SUBDIRECTORY,
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`,
    ]);
    expect((await open(outcomes)).list()).toEqual([]);
  });

  it("deletes a folder that cannot be opened whole and says its keep list was lost", async () => {
    const storage = new FakeDirectory();
    const top = root();
    const pi = await seed(storage, top, "pi", [`${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`]);
    await seed(storage, top, "outcomes", ["agent/one.json"]);
    pi.files.get("namespace.log")!.bytes = bytes('{"karstFolderJournal":1}\nnot json\n');
    expect(await resetFolders(store(storage, top))).toEqual({
      pi: { removed: "all", keepLost: true },
      outcomes: { removed: 2 },
    });
    const fresh = await (
      await storage.getDirectoryHandle(top)
    ).getDirectoryHandle("pi", { create: true });
    expect((await open(fresh)).list()).toEqual([]);
  });

  it("keeps the Secrets environment file across a restart and deletes it on Reset, keeping the login", async () => {
    // The karstbox project's `.env` lives in its own folder.
    const storage = new FakeDirectory();
    const top = root();
    const options = {
      storage: storage as unknown as FileSystemDirectoryHandle,
      locks: navigator.locks,
      root: top,
      mounts: KARSTBOX_HOST_FOLDERS,
      waitMs: 50,
    };
    const secrets = KARSTBOX_HOST_FOLDERS.find(({ name }) => name === "secrets")!;
    const pi = KARSTBOX_HOST_FOLDERS.find(({ name }) => name === "pi")!;
    expect(secrets.path).toBe("/workspace/.karst/state/secrets");
    const volumeOf = (opened: Awaited<ReturnType<typeof openFolders>>, mountId: number) =>
      opened.find((entry) => entry.mountId === mountId)!.volume;
    const first = await openFolders(options);
    await writeFile(volumeOf(first, secrets.mountId), ".env", "PUBLIC_SITE=Demo\n");
    await volumeOf(first, pi.mountId).mkdir(KARSTBOX_PI_AGENT_SUBDIRECTORY);
    await writeFile(
      volumeOf(first, pi.mountId),
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`,
      "{}",
    );
    await closeFolders(first);
    // A restart opens the same storage again.
    const restarted = await openFolders(options);
    expect(await readFile(volumeOf(restarted, secrets.mountId), ".env")).toBe("PUBLIC_SITE=Demo\n");
    await closeFolders(restarted);
    const reset = await resetFolders({
      ...options,
      mounts: KARSTBOX_HOST_FOLDERS.map((mount) => ({
        ...mount,
        keep: [...KARSTBOX_RESET_KEEP[mount.name]!],
      })),
    });
    expect(reset).toMatchObject({ secrets: { removed: 1 }, pi: { removed: 0 } });
    const after = await openFolders(options);
    expect(volumeOf(after, secrets.mountId).list()).toEqual([]);
    expect(volumeOf(after, pi.mountId).list()).toEqual([
      KARSTBOX_PI_AGENT_SUBDIRECTORY,
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`,
    ]);
    await closeFolders(after);
  });

  it("refuses EBUSY while a runtime holds a folder, and the page reports it as KST_STORAGE_FOLDER_UNAVAILABLE", async () => {
    const storage = new FakeDirectory();
    const top = root();
    await seed(storage, top, "pi", [`${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`]);
    const release = await holdFolderLock(navigator.locks, folderLockName(top, "outcomes"));
    try {
      const error = await resetFolders(store(storage, top)).then(
        () => undefined,
        (value: unknown) => value,
      );
      expect(error).toMatchObject({ code: "EBUSY", mountId: 2 });
    } finally {
      await release();
    }
    const worker = new ScriptedWorker();
    worker.errors.reset = { code: "EBUSY", message: "held", mountId: 2 };
    const refused = await resetHostFolders({
      workerUrl: "worker.js",
      createWorker: () => worker,
    }).then(
      () => undefined,
      (value: unknown) => value,
    );
    expect(refused).toBeInstanceOf(StorageFolderError);
    expect((refused as StorageFolderError).diagnostic).toMatchObject({
      code: "KST_STORAGE_FOLDER_UNAVAILABLE",
      repair: {
        id: "restore-storage-folder",
        params: {
          component: "storage-folder",
          mount: "/workspace/.karst/outcomes",
          reason: "held",
        },
      },
    });
    expect(worker.terminated).toBe(true);
  });
});

/** A Worker that answers `open` and `close`, and leaves guest calls to the test. */
class ScriptedWorker implements HostFolderWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message?: string }) => void) | null = null;
  onmessageerror: ((event: unknown) => void) | null = null;
  readonly calls: { seq: number; request: { mount: number; method: string; tag: string } }[] = [];
  terminated = false;
  /** Control type -> the error it answers with. */
  readonly errors: Record<string, { code: string; message: string; mountId?: number }> = {};
  /** Control types left unanswered. */
  readonly silent = new Set<string>();

  set openError(error: { code: string; message: string; mountId?: number } | undefined) {
    if (error === undefined) delete this.errors.open;
    else this.errors.open = error;
  }

  postMessage(value: unknown): void {
    const data = value as { id?: number; type?: string; seq?: number; request?: never };
    if (data.request !== undefined) {
      this.calls.push(data as never);
      return;
    }
    if (this.silent.has(data.type!)) return;
    const error = this.errors[data.type!];
    queueMicrotask(() =>
      this.onmessage?.({
        data: error !== undefined ? { id: data.id, error } : { id: data.id, value: {} },
      }),
    );
  }

  done(seq: number, failure?: { code: string; message: string }): void {
    this.onmessage?.({ data: { done: seq, ...(failure === undefined ? {} : { failure }) } });
  }

  terminate(): void {
    this.terminated = true;
  }
}

describe("storage-backed folder backup", () => {
  const root = () => `backup-${Math.random().toString(36).slice(2)}`;

  async function seed(storage: FakeDirectory, top: string, name: string, files: string[]) {
    const directory = await (
      await storage.getDirectoryHandle(top, { create: true })
    ).getDirectoryHandle(name, { create: true });
    const volume = await open(directory);
    for (const path of files) {
      if (path.includes("/"))
        await volume.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
      await writeFile(volume, path, `bytes of ${path}`);
    }
    await volume.close();
    return directory;
  }

  const options = (storage: FakeDirectory, top: string) => ({
    storage: storage as unknown as FileSystemDirectoryHandle,
    locks: navigator.locks,
    root: top,
    mounts: [
      { mountId: 1, name: "pi", skip: [`${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`] },
      { mountId: 2, name: "secrets", skip: [] },
    ],
    waitMs: 50,
  });

  it("reads every file of each folder but its skipped paths, and keeps those", async () => {
    const storage = new FakeDirectory();
    const top = root();
    const pi = await seed(storage, top, "pi", [
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`,
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`,
    ]);
    await seed(storage, top, "secrets", [".env"]);
    const backup = await backupFolders(options(storage, top));
    expect(
      Object.fromEntries(
        Object.entries(backup).map(([name, folder]) => [
          name,
          folder.files?.map(([path, data]) => [path, text(data)]),
        ]),
      ),
    ).toEqual({
      pi: [
        [
          `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`,
          `bytes of ${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`,
        ],
      ],
      secrets: [[".env", "bytes of .env"]],
    });
    expect((await open(pi)).list()).toEqual([
      KARSTBOX_PI_AGENT_SUBDIRECTORY,
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`,
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`,
    ]);
  });

  it("leaves Pi's login and the saved Karst keys out of a project backup", async () => {
    const storage = new FakeDirectory();
    const top = root();
    const secretFiles = ["auth.json", "karst-keys.json"].map(
      (name) => `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/${name}`,
    );
    // A save's temporary file a stopped runtime left holds the same secrets.
    await seed(storage, top, "pi", [
      ...secretFiles,
      ...secretFiles.map((path) => `${path}.0a1b2c3d.tmp`),
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`,
    ]);
    const backup = await backupFolders({
      ...options(storage, top),
      mounts: [{ mountId: 1, name: "pi", skip: [...KARSTBOX_BACKUP_SKIP.pi] }],
    });
    expect(backup.pi?.files?.map(([path]) => path)).toEqual([
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`,
    ]);
    // Reset keeps both: they hold the active key and the others.
    expect(KARSTBOX_RESET_KEEP.pi).toEqual(expect.arrayContaining(secretFiles));
  });

  it("copies a folder that cannot be opened raw, with the reason", async () => {
    const storage = new FakeDirectory();
    const top = root();
    await seed(storage, top, "pi", []);
    const secrets = await seed(storage, top, "secrets", [".env"]);
    const journal = '{"karstFolderJournal":1}\nnot json\n';
    secrets.files.get("namespace.log")!.bytes = bytes(journal);
    const backup = await backupFolders(options(storage, top));
    expect(backup.pi).toEqual({ files: [] });
    expect(backup.secrets!.error).toMatch(/^E[A-Z]+: /u);
    expect(
      backup.secrets!.raw!.map(([path, data]) => [
        path,
        path === "namespace.log" ? text(data) : "",
      ]),
    ).toEqual([
      ["data-1", ""],
      ["namespace.log", journal],
    ]);
  });

  it("never copies raw a folder with skipped paths that cannot be opened: it is listed, not read", async () => {
    const storage = new FakeDirectory();
    const top = root();
    const pi = await seed(storage, top, "pi", [
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`,
      `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`,
    ]);
    await seed(storage, top, "secrets", []);
    pi.files.get("namespace.log")!.bytes = bytes('{"karstFolderJournal":1}\nnot json\n');
    const backup = await backupFolders(options(storage, top));
    expect(backup.pi).toEqual({ withheld: true, error: expect.stringMatching(/^E[A-Z]+: /u) });
  });

  it("refuses EBUSY while a runtime holds a folder", async () => {
    const storage = new FakeDirectory();
    const top = root();
    await seed(storage, top, "pi", []);
    const release = await holdFolderLock(navigator.locks, folderLockName(top, "secrets"));
    try {
      await expect(backupFolders(options(storage, top))).rejects.toMatchObject({
        code: "EBUSY",
        mountId: 2,
      });
    } finally {
      await release();
    }
  });
});

describe("folder storage diagnostics", () => {
  it("codes quota as KST_BROWSER_STORAGE_QUOTA_EXCEEDED and every other storage failure as KST_STORAGE_FOLDER_UNAVAILABLE", () => {
    expect(folderDiagnostic({ code: "ENOSPC", mount: "/workspace/.karst/outcomes" }).code).toBe(
      "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
    );
    expect(
      folderDiagnostic({ code: "EIO", mount: "/workspace/.karst/outcomes" }).repair.params,
    ).toEqual({
      component: "storage-folder",
      mount: "/workspace/.karst/outcomes",
      reason: "commit-failed",
    });
  });

  it("names a folder another runtime holds, and repairs by a backup and Start fresh, not an export", () => {
    const held = folderDiagnostic({
      code: "EIO",
      mount: "/workspace/.karst/outcomes",
      reason: "held",
    });
    expect(held.repair.params.reason).toBe("held");
    expect(held.message).toBe(
      "KST_STORAGE_FOLDER_UNAVAILABLE: storage-backed folder /workspace/.karst/outcomes is held by another runtime; " +
        "reload the page; if it persists, download a backup, then start fresh",
    );
    expect(
      folderDiagnostic({ code: "EIO", mount: "/workspace/.karst/outcomes", reason: "unavailable" })
        .message,
    ).not.toContain("export");
  });
});
