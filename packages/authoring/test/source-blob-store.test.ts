import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  mkdir as nodeMkdir,
  open as nodeOpen,
  readFile as nodeReadFile,
  realpath as nodeRealpath,
  rename as nodeRename,
  unlink as nodeUnlink,
} from "node:fs/promises";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sourceContentHash } from "@karst/nf-transform/project-correspondence";
import { afterEach, describe, expect, test } from "vitest";

import type { SourceBlobStore } from "../src/workspace-environment-contracts.js";
import {
  FsSourceBlobStore,
  MemorySourceBlobStore,
  SourceBlobCorruptionError,
  type SourceBlobFileHandle,
  type SourceBlobFileSystem,
} from "../src/source-blob-store.js";

const cleanupPaths: string[] = [];

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

afterEach(() => {
  for (const path of cleanupPaths.splice(0).reverse()) {
    rmSync(path, { force: true, recursive: true });
  }
});

const tempDir = (): string => {
  const path = mkdtempSync(join(tmpdir(), "karst-source-blobs-"));
  cleanupPaths.push(path);
  return path;
};

const expectedAddress = async (
  bytes: Uint8Array,
): Promise<{ readonly contentHash: string; readonly blobRef: string; readonly digest: string }> => {
  const contentHash = await sourceContentHash(bytes);
  const digest = contentHash.slice("b3:".length);
  return { contentHash, blobRef: `source-v1:${digest}`, digest };
};

const expectBytes = (actual: Uint8Array | undefined, expected: Uint8Array): void => {
  expect(actual).toBeDefined();
  expect([...actual!]).toEqual([...expected]);
};

const storeFactories: readonly [string, () => SourceBlobStore][] = [
  ["memory", () => new MemorySourceBlobStore()],
  ["filesystem", () => new FsSourceBlobStore(tempDir())],
];

describe.each(storeFactories)("%s source blob store", (_name, createStore) => {
  test.each([
    ["empty", new Uint8Array()],
    ["UTF-8", new TextEncoder().encode("héllo 🌲")],
    ["embedded NUL", new Uint8Array([0x61, 0, 0x62])],
    ["arbitrary bytes", new Uint8Array([0xff, 0x80, 0x01, 0xfe, 0x7f])],
  ])("uses the public sourceContentHash address for %s bytes", async (_case, bytes) => {
    const store = createStore();
    const expected = await expectedAddress(bytes);

    const stored = await store.put(bytes);

    expect(stored).toEqual({
      contentHash: expected.contentHash,
      blobRef: expected.blobRef,
    });
    expect(stored.blobRef).toMatch(
      new RegExp(`^source-v1:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`),
    );
    expectBytes(await store.read(stored.blobRef), bytes);
  });

  test("detaches caller input and every returned byte array", async () => {
    const store = createStore();
    const original = new Uint8Array([1, 2, 3, 4]);
    const expected = new Uint8Array(original);

    const pending = store.put(original);
    original.fill(9);
    const stored = await pending;

    const firstRead = await store.read(stored.blobRef);
    expectBytes(firstRead, expected);
    firstRead!.fill(7);
    expectBytes(await store.read(stored.blobRef), expected);
  });

  test("repeated puts are idempotent", async () => {
    const store = createStore();
    const bytes = new Uint8Array([4, 3, 2, 1]);

    const first = await store.put(bytes);
    const second = await store.put(new Uint8Array(bytes));

    expect(second).toEqual(first);
    expectBytes(await store.read(first.blobRef), bytes);
  });

  test.each([
    "",
    "source-v1:",
    `source-v1:${"a".repeat(63)}`,
    `source-v1:${"a".repeat(65)}`,
    `source-v1:${"A".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    `source-v2:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    ` source-v1:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    `source-v1:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}\n`,
    `source-v1:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}\r`,
    `source-v1:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}\u2028`,
    `source-v1:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}\u2029`,
  ])("throws a caller error for malformed ref %j", async (blobRef) => {
    await expect(createStore().read(blobRef)).rejects.toBeInstanceOf(TypeError);
  });

  test("returns undefined for a valid absent ref", async () => {
    await expect(
      createStore().read(`source-v1:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`),
    ).resolves.toBeUndefined();
  });
});

describe("filesystem source blob store", () => {
  test("reopens a durable blob from another store instance", async () => {
    const stateDir = tempDir();
    const bytes = new TextEncoder().encode("durable source");
    const stored = await new FsSourceBlobStore(stateDir).put(bytes);

    expectBytes(await new FsSourceBlobStore(stateDir).read(stored.blobRef), bytes);
  });

  test("rejects a corrupt pre-existing final on read and put", async () => {
    const stateDir = tempDir();
    const bytes = new Uint8Array([10, 20, 30]);
    const expected = await expectedAddress(bytes);
    const blobDir = join(stateDir, "source-blobs");
    mkdirSync(blobDir, { recursive: true });
    writeFileSync(join(blobDir, `${expected.digest}.bin`), new Uint8Array([99]));
    const store = new FsSourceBlobStore(stateDir);

    await expect(store.read(expected.blobRef)).rejects.toMatchObject({
      name: "SourceBlobCorruptionError",
      code: "SOURCE_BLOB_CORRUPTION",
      blobRef: expected.blobRef,
    });
    await expect(store.put(bytes)).rejects.toBeInstanceOf(SourceBlobCorruptionError);
    expect([...readFileSync(join(blobDir, `${expected.digest}.bin`))]).toEqual([99]);
  });

  test("checks a blob once per instance; the next instance detects later corruption", async () => {
    const stateDir = tempDir();
    const store = new FsSourceBlobStore(stateDir);
    const bytes = new Uint8Array([5, 6, 7]);
    const stored = await store.put(bytes);
    const digest = stored.blobRef.slice("source-v1:".length);
    writeFileSync(join(stateDir, "source-blobs", `${digest}.bin`), new Uint8Array([8, 9]));

    // The writing instance checked the blob when it wrote it and does not hash it again.
    expectBytes(await store.read(stored.blobRef), new Uint8Array([8, 9]));
    // A new instance (the next process) checks on its first read.
    await expect(new FsSourceBlobStore(stateDir).read(stored.blobRef)).rejects.toBeInstanceOf(
      SourceBlobCorruptionError,
    );
  });

  test("ignores interrupted temporary siblings", async () => {
    const stateDir = tempDir();
    const blobDir = join(stateDir, "source-blobs");
    mkdirSync(blobDir, { recursive: true });
    const bytes = new Uint8Array([11, 12, 13]);
    const expected = await expectedAddress(bytes);
    const interrupted = join(blobDir, `${expected.digest}.bin.interrupted.tmp`);
    writeFileSync(interrupted, new Uint8Array([0]));
    const store = new FsSourceBlobStore(stateDir);

    await expect(store.read(expected.blobRef)).resolves.toBeUndefined();
    await expect(store.put(bytes)).resolves.toEqual({
      contentHash: expected.contentHash,
      blobRef: expected.blobRef,
    });
    expectBytes(await store.read(expected.blobRef), bytes);
    expect(readFileSync(interrupted)).toEqual(Buffer.from([0]));
  });

  test.each(["write", "file-sync", "rename"] as const)(
    "%s failure leaves no final and cleans only its own temporary sibling",
    async (cut) => {
      const stateDir = tempDir();
      const blobDir = join(stateDir, "source-blobs");
      mkdirSync(blobDir, { recursive: true });
      const bytes = new Uint8Array([21, 22, 23]);
      const expected = await expectedAddress(bytes);
      const foreignTemp = join(blobDir, `${expected.digest}.bin.foreign.tmp`);
      writeFileSync(foreignTemp, new Uint8Array([77]));
      const store = new FsSourceBlobStore(stateDir, new CutFileSystem(cut), () => "owned");

      await expect(store.put(bytes)).rejects.toThrow(`cut:${cut}`);

      await expect(new FsSourceBlobStore(stateDir).read(expected.blobRef)).resolves.toBeUndefined();
      expect(readdirSync(blobDir).sort()).toEqual([`${expected.digest}.bin.foreign.tmp`]);
    },
  );

  test("directory-fsync failure may expose the complete new blob", async () => {
    const stateDir = tempDir();
    const bytes = new Uint8Array([31, 32, 33]);
    const expected = await expectedAddress(bytes);
    const store = new FsSourceBlobStore(
      stateDir,
      new CutFileSystem("directory-sync"),
      () => "owned",
    );

    await expect(store.put(bytes)).rejects.toThrow("cut:directory-sync");

    expectBytes(await new FsSourceBlobStore(stateDir).read(expected.blobRef), bytes);
    expect(readdirSync(join(stateDir, "source-blobs"))).toEqual([`${expected.digest}.bin`]);
  });

  test("a canonical-path queue blocks an alias peer and recovers after the first writer rejects", async () => {
    const base = tempDir();
    const stateDir = join(base, "state");
    mkdirSync(stateDir);
    const stateAlias = join(base, "state-alias");
    symlinkSync(stateDir, stateAlias, "dir");
    const bytes = new Uint8Array([41, 42, 43, 44]);
    const fileSystem = new GatedQueueFileSystem();
    const firstStore = new FsSourceBlobStore(stateDir, fileSystem, () => "first");
    const secondStore = new FsSourceBlobStore(stateAlias, fileSystem, () => "second");

    const firstPending = firstStore.put(bytes);
    await fileSystem.firstWriteEntered.promise;
    const secondPending = secondStore.put(bytes);
    await fileSystem.secondRealpathEntered.promise;
    fileSystem.releaseSecondRealpath.resolve();
    await fileSystem.secondQueueTurn.promise;
    const secondEnteredWhileFirstHeld = fileSystem.secondEnteredWhileFirstHeld;

    const firstFailure = expect(firstPending).rejects.toThrow("gated first publication failure");
    fileSystem.releaseFirstWrite.resolve();
    await firstFailure;

    const second = await secondPending;

    expect(secondEnteredWhileFirstHeld).toBe(false);
    expect(fileSystem.secondOperations).toEqual([
      "write",
      "file-fsync",
      "rename",
      "directory-fsync",
    ]);
    expectBytes(await secondStore.read(second.blobRef), bytes);
  });
});

type Cut = "write" | "file-sync" | "rename" | "directory-sync";

class CutFileSystem implements SourceBlobFileSystem {
  private cutTaken = false;

  constructor(private readonly cut: Cut) {}

  async mkdir(path: string): Promise<void> {
    await nodeMkdir(path, { recursive: true });
  }

  realpath(path: string): Promise<string> {
    return nodeRealpath(path);
  }

  async readFile(path: string): Promise<Uint8Array> {
    return new Uint8Array(await nodeReadFile(path));
  }

  async open(path: string, flags: "r" | "wx"): Promise<SourceBlobFileHandle> {
    const handle = await nodeOpen(path, flags);
    const takeCut = (cut: Cut): void => {
      if (!this.cutTaken && this.cut === cut) {
        this.cutTaken = true;
        throw new Error(`cut:${cut}`);
      }
    };
    return {
      async writeFile(data) {
        takeCut("write");
        await handle.writeFile(data);
      },
      async sync() {
        takeCut(flags === "wx" ? "file-sync" : "directory-sync");
        await handle.sync();
      },
      async close() {
        await handle.close();
      },
    };
  }

  async rename(from: string, to: string): Promise<void> {
    if (!this.cutTaken && this.cut === "rename") {
      this.cutTaken = true;
      throw new Error("cut:rename");
    }
    await nodeRename(from, to);
  }

  async unlink(path: string): Promise<void> {
    await nodeUnlink(path);
  }
}

type PublicationOperation = "write" | "file-fsync" | "rename" | "directory-fsync";

class GatedQueueFileSystem implements SourceBlobFileSystem {
  readonly firstWriteEntered = deferred();
  readonly releaseFirstWrite = deferred();
  readonly secondRealpathEntered = deferred();
  readonly releaseSecondRealpath = deferred();
  readonly secondQueueTurn = deferred();
  readonly secondOperations: PublicationOperation[] = [];
  secondEnteredWhileFirstHeld = false;
  private realpathCalls = 0;
  private firstWriteHeld = false;
  private secondPublication = false;

  async mkdir(path: string): Promise<void> {
    await nodeMkdir(path, { recursive: true });
  }

  async realpath(path: string): Promise<string> {
    const canonical = await nodeRealpath(path);
    this.realpathCalls += 1;
    if (this.realpathCalls === 2) {
      this.secondRealpathEntered.resolve();
      await this.releaseSecondRealpath.promise;
      queueMicrotask(() =>
        queueMicrotask(() =>
          queueMicrotask(() => queueMicrotask(() => this.secondQueueTurn.resolve())),
        ),
      );
    }
    return canonical;
  }

  async readFile(path: string): Promise<Uint8Array> {
    if (this.firstWriteHeld && this.realpathCalls >= 2) {
      this.secondEnteredWhileFirstHeld = true;
    }
    return new Uint8Array(await nodeReadFile(path));
  }

  async open(path: string, flags: "r" | "wx"): Promise<SourceBlobFileHandle> {
    const handle = await nodeOpen(path, flags);
    const firstTemporary = flags === "wx" && path.endsWith(".first.tmp");
    const secondTemporary = flags === "wx" && path.endsWith(".second.tmp");
    if (firstTemporary) this.firstWriteHeld = true;
    if (secondTemporary) this.secondPublication = true;
    const secondDirectory = flags === "r" && this.secondPublication;

    return {
      writeFile: async (data): Promise<void> => {
        if (firstTemporary) {
          this.firstWriteEntered.resolve();
          await this.releaseFirstWrite.promise;
          this.firstWriteHeld = false;
          throw new Error("gated first publication failure");
        }
        if (secondTemporary) this.secondOperations.push("write");
        await handle.writeFile(data);
      },
      sync: async (): Promise<void> => {
        if (secondTemporary) this.secondOperations.push("file-fsync");
        if (secondDirectory) this.secondOperations.push("directory-fsync");
        await handle.sync();
      },
      close: () => handle.close(),
    };
  }

  async rename(from: string, to: string): Promise<void> {
    if (from.endsWith(".second.tmp")) this.secondOperations.push("rename");
    await nodeRename(from, to);
  }

  async unlink(path: string): Promise<void> {
    await nodeUnlink(path);
  }
}
