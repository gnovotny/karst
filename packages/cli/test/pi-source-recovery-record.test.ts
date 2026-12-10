import { open, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it, vi } from "vitest";

// The browser recovery filesystem uses a path-retaining directory port; native locks exercise it.
vi.mock("@karst/os/node", async (importActual) => {
  const actual = await importActual<typeof import("@karst/os/node")>();
  const { createPathOwnedDirectory } = await import("../../os/src/path-owned-directory.js");
  return {
    ...actual,
    nodeOwnedDirectory: createPathOwnedDirectory(actual.nodeProcessLocks, 30_000),
  };
});

import {
  clearPiSourceRecoveryRecord,
  nodePiSourceRecoveryFileSystem,
  persistPiRecoveryJson,
  PiSourceRecoveryDurabilityError,
  type PiSourceRecoveryFileHandle,
  type PiSourceRecoveryFileSystem,
  piSourceRecoveryFileSystemForProfile,
  sandboxPiSourceRecoveryFileSystem,
} from "../src/project/pi-source-recovery-record.js";
import { piSourceRecoveryRecordPath } from "@karst/project-service/agent-provider";

const PENDING = JSON.stringify({
  revision: 1,
  invocationId: "ati1_b3:ecff0ba4fa7833f74a20a7323e59db6d",
});
const NEXT_PENDING = JSON.stringify({
  revision: 1,
  invocationId: "ati1_b3:86f88c9939e122e844b76b59184d8880",
});

/** The installed record text, or undefined when absent. */
async function stored(path: string): Promise<string | undefined> {
  return readFile(path, "utf8").catch((error: { readonly code?: unknown }) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

async function withPath<T>(run: (recordPath: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "karst-pi-recovery-record-"));
  try {
    return await run(piSourceRecoveryRecordPath(directory));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

type RecoveryFsStage =
  | "open-temp"
  | "write"
  | "chmod"
  | "file-fsync"
  | "close-temp"
  | "rename"
  | "open-dir"
  | "directory-fsync"
  | "close-dir"
  | "unlink";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

class RecordingFileSystem implements PiSourceRecoveryFileSystem {
  readonly operations: RecoveryFsStage[] = [];
  readonly unlinked: string[] = [];
  private failOnceAt: RecoveryFsStage | undefined;
  private readonly directorySyncGate:
    | { readonly entered: ReturnType<typeof deferred>; readonly release: Promise<void> }
    | undefined;

  constructor(
    options: {
      readonly failOnceAt?: RecoveryFsStage;
      readonly directorySyncGate?: {
        readonly entered: ReturnType<typeof deferred>;
        readonly release: Promise<void>;
      };
    } = {},
    private readonly inner: PiSourceRecoveryFileSystem = nodePiSourceRecoveryFileSystem,
  ) {
    this.failOnceAt = options.failOnceAt;
    this.directorySyncGate = options.directorySyncGate;
  }

  async open(path: string, flags: "r" | "wx", mode?: number): Promise<PiSourceRecoveryFileHandle> {
    const stage = flags === "wx" ? ("open-temp" as const) : ("open-dir" as const);
    this.operations.push(stage);
    this.maybeFail(stage);
    const handle = await this.inner.open(path, flags, mode);
    const closeStage = flags === "wx" ? ("close-temp" as const) : ("close-dir" as const);
    const syncStage = flags === "wx" ? ("file-fsync" as const) : ("directory-fsync" as const);
    return {
      writeFile: async (data) => {
        this.operations.push("write");
        this.maybeFail("write");
        await handle.writeFile(data);
      },
      chmod: async (modeValue) => {
        this.operations.push("chmod");
        this.maybeFail("chmod");
        await handle.chmod(modeValue);
      },
      sync: async () => {
        this.operations.push(syncStage);
        if (syncStage === "directory-fsync" && this.directorySyncGate !== undefined) {
          this.directorySyncGate.entered.resolve();
          await this.directorySyncGate.release;
        }
        this.maybeFail(syncStage);
        await handle.sync();
      },
      close: async () => {
        this.operations.push(closeStage);
        this.maybeFail(closeStage);
        await handle.close();
      },
    };
  }

  async rename(from: string, to: string): Promise<void> {
    this.operations.push("rename");
    this.maybeFail("rename");
    await this.inner.rename(from, to);
  }

  async unlink(path: string): Promise<void> {
    this.operations.push("unlink");
    this.unlinked.push(path);
    this.maybeFail("unlink");
    await this.inner.unlink(path);
  }

  private maybeFail(stage: RecoveryFsStage): void {
    if (this.failOnceAt !== stage) return;
    this.failOnceAt = undefined;
    throw new Error(`cut:${stage}`);
  }
}

async function leftoverTemps(recordPath: string): Promise<string[]> {
  return (await readdir(dirname(recordPath))).filter((name) => name.endsWith(".tmp"));
}

function ownedTempUnlink(recordPath: string, unlinked: readonly string[]): boolean {
  return unlinked.some((path) => path.startsWith(`${recordPath}.`) && path.endsWith(".tmp"));
}

describe("durable Pi recovery file", () => {
  it("does not report persist success until the parent directory is fsynced", async () => {
    await withPath(async (recordPath) => {
      const entered = deferred();
      const release = deferred();
      const fileSystem = new RecordingFileSystem({
        directorySyncGate: { entered, release: release.promise },
      });
      let settled = false;
      const pending = persistPiRecoveryJson(recordPath, PENDING, fileSystem).then(() => {
        settled = true;
      });
      await entered.promise;
      expect(settled).toBe(false);
      expect(fileSystem.operations).toEqual([
        "open-temp",
        "write",
        "chmod",
        "file-fsync",
        "close-temp",
        "rename",
        "open-dir",
        "directory-fsync",
      ]);
      release.resolve();
      await pending;
      expect(settled).toBe(true);
      expect(fileSystem.operations).toEqual([
        "open-temp",
        "write",
        "chmod",
        "file-fsync",
        "close-temp",
        "rename",
        "open-dir",
        "directory-fsync",
        "close-dir",
      ]);
      expect(fileSystem.unlinked).toEqual([]);
      expect(await stored(recordPath)).toBe(PENDING);
    });
  });

  it.each(["write", "chmod", "file-fsync", "close-temp", "rename"] as const)(
    "%s failure cleans only the owned temp and does not report success",
    async (stage) => {
      await withPath(async (recordPath) => {
        await persistPiRecoveryJson(recordPath, PENDING);
        const fileSystem = new RecordingFileSystem({ failOnceAt: stage });
        await expect(persistPiRecoveryJson(recordPath, NEXT_PENDING, fileSystem)).rejects.toThrow(
          `cut:${stage}`,
        );
        expect(ownedTempUnlink(recordPath, fileSystem.unlinked)).toBe(true);
        expect(fileSystem.unlinked).not.toContain(recordPath);
        expect(await leftoverTemps(recordPath)).toEqual([]);
        expect(await stored(recordPath)).toBe(PENDING);
      });
    },
  );

  it.each(["open-dir", "directory-fsync"] as const)(
    "%s failure after rename surfaces uncertain durability and keeps the installed record",
    async (stage) => {
      await withPath(async (recordPath) => {
        await persistPiRecoveryJson(recordPath, PENDING);
        const fileSystem = new RecordingFileSystem({ failOnceAt: stage });
        await expect(
          persistPiRecoveryJson(recordPath, NEXT_PENDING, fileSystem),
        ).rejects.toMatchObject({
          name: "PiSourceRecoveryDurabilityError",
          outcome: "durable-but-unconfirmed",
        });
        expect(fileSystem.unlinked).toEqual([]);
        expect(fileSystem.unlinked).not.toContain(recordPath);
        expect(await leftoverTemps(recordPath)).toEqual([]);
        expect(await stored(recordPath)).toBe(NEXT_PENDING);
      });
    },
  );

  it("unlinks then fsyncs the parent directory before reporting a clear success", async () => {
    await withPath(async (recordPath) => {
      await persistPiRecoveryJson(recordPath, PENDING);
      const entered = deferred();
      const release = deferred();
      const fileSystem = new RecordingFileSystem({
        directorySyncGate: { entered, release: release.promise },
      });
      let settled = false;
      const pending = clearPiSourceRecoveryRecord(recordPath, fileSystem).then(() => {
        settled = true;
      });
      await entered.promise;
      expect(settled).toBe(false);
      expect(fileSystem.operations).toEqual(["unlink", "open-dir", "directory-fsync"]);
      release.resolve();
      await pending;
      expect(settled).toBe(true);
      expect(fileSystem.operations).toEqual(["unlink", "open-dir", "directory-fsync", "close-dir"]);
      expect(fileSystem.unlinked).toEqual([recordPath]);
      expect(await stored(recordPath)).toBeUndefined();
    });
  });

  it("treats a missing recovery record as an idempotent clear", async () => {
    await withPath(async (recordPath) => {
      const fileSystem = new RecordingFileSystem();
      await expect(clearPiSourceRecoveryRecord(recordPath, fileSystem)).resolves.toBeUndefined();
      expect(fileSystem.operations).toEqual(["unlink", "open-dir", "directory-fsync", "close-dir"]);
      expect(fileSystem.unlinked).toEqual([recordPath]);
      expect(await stored(recordPath)).toBeUndefined();
    });
  });

  it("does not fsync the parent when clear unlink fails before removal", async () => {
    await withPath(async (recordPath) => {
      await persistPiRecoveryJson(recordPath, PENDING);
      const fileSystem = new RecordingFileSystem({ failOnceAt: "unlink" });
      await expect(clearPiSourceRecoveryRecord(recordPath, fileSystem)).rejects.toThrow(
        "cut:unlink",
      );
      expect(fileSystem.operations).toEqual(["unlink"]);
      expect(await stored(recordPath)).toBe(PENDING);
    });
  });

  it.each(["open-dir", "directory-fsync"] as const)(
    "clear %s failure after unlink surfaces uncertain durability and does not restore the record",
    async (stage) => {
      await withPath(async (recordPath) => {
        await persistPiRecoveryJson(recordPath, PENDING);
        const fileSystem = new RecordingFileSystem({ failOnceAt: stage });
        await expect(clearPiSourceRecoveryRecord(recordPath, fileSystem)).rejects.toBeInstanceOf(
          PiSourceRecoveryDurabilityError,
        );
        expect(fileSystem.unlinked).toEqual([recordPath]);
        expect(await stored(recordPath)).toBeUndefined();
      });
    },
  );
});

describe("browser-runtime directory fsync (WASIX answers EISDIR)", () => {
  async function withEisdirDirectorySync(
    run: (recordPath: string) => Promise<void>,
  ): Promise<void> {
    const directory = await mkdtemp(join(tmpdir(), "pi-recovery-eisdir-"));
    const probe = await open(directory, "r");
    const prototype = Object.getPrototypeOf(probe) as { sync(this: unknown): Promise<void> };
    await probe.close();
    const original = prototype.sync;
    const spy = vi.spyOn(prototype, "sync").mockImplementation(async function (
      this: Awaited<ReturnType<typeof open>>,
    ) {
      if ((await this.stat()).isDirectory())
        throw Object.assign(new Error("is a directory"), { code: "EISDIR" });
      return original.call(this);
    });
    try {
      await run(join(directory, "record.json"));
    } finally {
      spy.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  }

  it("persists a recovery file under the browser profile", async () => {
    await withEisdirDirectorySync(async (recordPath) => {
      await persistPiRecoveryJson(recordPath, PENDING, sandboxPiSourceRecoveryFileSystem);
      expect(await stored(recordPath)).toBe(PENDING);
      await clearPiSourceRecoveryRecord(recordPath, sandboxPiSourceRecoveryFileSystem);
    });
  });

  it("still fails as durable-but-unconfirmed on Node", async () => {
    await withEisdirDirectorySync(async (recordPath) => {
      await expect(
        persistPiRecoveryJson(recordPath, PENDING, nodePiSourceRecoveryFileSystem),
      ).rejects.toBeInstanceOf(PiSourceRecoveryDurabilityError);
    });
  });

  it("selects the sandbox filesystem only when the profile variable is set", () => {
    expect(piSourceRecoveryFileSystemForProfile({})).toBe(nodePiSourceRecoveryFileSystem);
    expect(() =>
      piSourceRecoveryFileSystemForProfile({ KARST_RUNTIME_PROFILE: "other" }),
    ).toThrow();
  });
});
