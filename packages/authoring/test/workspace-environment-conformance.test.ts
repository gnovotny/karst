import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import {
  mkdir as nodeMkdir,
  open as nodeOpen,
  readFile as nodeReadFile,
  realpath as nodeRealpath,
  rename as nodeRename,
  unlink as nodeUnlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sourceContentHash } from "@karst/nf-transform/project-correspondence";
import { afterEach, describe, expect, test } from "vitest";

import {
  createPortableSavedWorkspaceSnapshotterV2,
  nodeWorkspaceReadFs,
} from "../src/portable-workspace-snapshotter.js";
import {
  FsSourceBlobStore,
  type SourceBlobFileHandle,
  type SourceBlobFileSystem,
} from "../src/source-blob-store.js";
import type {
  AttachmentMetadataStore,
  WorkspaceLease,
  WorkspaceLeaseManager,
  WorkspaceLeaseResult,
} from "../src/workspace-environment-contracts.js";
import {
  FsAttachmentMetadataStore,
  createProcessWorkspaceLeaseManager,
  type AttachmentMetadataFileHandle,
  type AttachmentMetadataFileSystem,
} from "../src/workspace-lease.js";

const encoder = new TextEncoder();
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
  const path = mkdtempSync(join(tmpdir(), "karst-workspace-environment-"));
  cleanupPaths.push(path);
  return path;
};

const directory = (path: string): string => {
  mkdirSync(path, { recursive: true });
  return path;
};

const file = (path: string, contents: string): string => {
  directory(join(path, ".."));
  writeFileSync(path, contents);
  return path;
};

const manager = (
  metadata: AttachmentMetadataStore,
  tokenPrefix = "environment-token",
): WorkspaceLeaseManager => {
  let sequence = 0;
  return createProcessWorkspaceLeaseManager({
    metadata,
    pathFs: nodeWorkspaceReadFs,
    mintToken: () => `${tokenPrefix}-${++sequence}`,
  });
};

const acquire = (
  leases: WorkspaceLeaseManager,
  attachmentId: string,
  root: string,
): Promise<WorkspaceLeaseResult> =>
  leases.acquire({
    attachmentId,
    roots: [{ physicalPath: root, projectPathPrefix: "src" }],
    machineOwnedPaths: [],
  });

const acquired = (result: WorkspaceLeaseResult): WorkspaceLease => {
  expect(result.kind).toBe("acquired");
  if (result.kind !== "acquired") throw new Error(`lease refused: ${result.reason}`);
  return result.lease;
};

const capture = (lease: WorkspaceLease) =>
  createPortableSavedWorkspaceSnapshotterV2({ lease }).captureSavedRevision(
    new AbortController().signal,
  );

const expectBytes = (actual: Uint8Array | undefined, expected: Uint8Array): void => {
  expect(actual).toBeDefined();
  expect([...actual!]).toEqual([...expected]);
};

const expectedBlob = async (
  bytes: Uint8Array,
): Promise<{ readonly contentHash: string; readonly blobRef: string }> => {
  const contentHash = await sourceContentHash(bytes);
  return { contentHash, blobRef: `source-v1:${contentHash.slice("b3:".length)}` };
};

type CrashCut = "after-temp-write" | "after-rename";
type PublicationOperation =
  | "write"
  | "file-fsync"
  | "rename"
  | "directory-open"
  | "directory-fsync";

const operationsAtCut = (cut: CrashCut): readonly PublicationOperation[] =>
  cut === "after-temp-write" ? ["write"] : ["write", "file-fsync", "rename", "directory-open"];

class CrashGate {
  readonly entered = deferred();
  readonly release = deferred();
  readonly operations: PublicationOperation[] = [];
  private cutTaken = false;

  constructor(readonly cut: CrashCut) {}

  async afterWrite(): Promise<void> {
    if (this.cut !== "after-temp-write" || this.cutTaken) return;
    this.cutTaken = true;
    this.entered.resolve();
    await this.release.promise;
    throw new Error(`cut:${this.cut}`);
  }

  async afterRenameAtDirectoryOpen(): Promise<void> {
    if (this.cut !== "after-rename" || this.cutTaken) return;
    this.cutTaken = true;
    this.entered.resolve();
    await this.release.promise;
    throw new Error(`cut:${this.cut}`);
  }
}

class CrashCutTextFileSystem implements AttachmentMetadataFileSystem {
  readonly gate: CrashGate;

  constructor(cut: CrashCut) {
    this.gate = new CrashGate(cut);
  }

  async mkdir(path: string): Promise<void> {
    await nodeMkdir(path, { recursive: true });
  }

  readFile(path: string): Promise<string> {
    return nodeReadFile(path, "utf8");
  }

  async open(path: string, flags: "r" | "w" | "wx"): Promise<AttachmentMetadataFileHandle> {
    if (flags === "r") {
      this.gate.operations.push("directory-open");
      await this.gate.afterRenameAtDirectoryOpen();
    }
    const handle = await nodeOpen(path, flags);
    const isDirectory = flags === "r";
    return {
      writeFile: async (data: string): Promise<void> => {
        await handle.writeFile(data);
        this.gate.operations.push("write");
        await this.gate.afterWrite();
      },
      sync: async (): Promise<void> => {
        await handle.sync();
        this.gate.operations.push(isDirectory ? "directory-fsync" : "file-fsync");
      },
      close: () => handle.close(),
    };
  }

  async rename(from: string, to: string): Promise<void> {
    await nodeRename(from, to);
    this.gate.operations.push("rename");
  }

  async unlink(path: string): Promise<void> {
    await nodeUnlink(path);
  }
}

class CrashCutBlobFileSystem implements SourceBlobFileSystem {
  readonly gate: CrashGate;

  constructor(cut: CrashCut) {
    this.gate = new CrashGate(cut);
  }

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
    if (flags === "r") {
      this.gate.operations.push("directory-open");
      await this.gate.afterRenameAtDirectoryOpen();
    }
    const handle = await nodeOpen(path, flags);
    const isDirectory = flags === "r";
    return {
      writeFile: async (data: Uint8Array): Promise<void> => {
        await handle.writeFile(data);
        this.gate.operations.push("write");
        await this.gate.afterWrite();
      },
      sync: async (): Promise<void> => {
        await handle.sync();
        this.gate.operations.push(isDirectory ? "directory-fsync" : "file-fsync");
      },
      close: () => handle.close(),
    };
  }

  async rename(from: string, to: string): Promise<void> {
    await nodeRename(from, to);
    this.gate.operations.push("rename");
  }

  async unlink(path: string): Promise<void> {
    await nodeUnlink(path);
  }
}

describe("workspace environment cold-recovery conformance", () => {
  test("recovers a lease and exact final source-and-asset snapshot without inventing continuity", async () => {
    const base = tempDir();
    const stateDir = join(base, "state");
    const root = directory(join(base, "workspace"));
    file(join(root, "main.tsx"), "export const App = () => <div />;\n");
    const publicRoot = directory(join(base, "public"));
    writeFileSync(
      join(publicRoot, "logo.png"),
      Uint8Array.of(
        0x89,
        0x50,
        0x4e,
        0x47,
        0x0d,
        0x0a,
        0x1a,
        0x0a,
        0,
        0,
        0,
        0x0d,
        0x49,
        0x48,
        0x44,
        0x52,
      ),
    );
    const attachmentId = "attachment-a";
    const roots = [
      { physicalPath: root, projectPathPrefix: "src" },
      { physicalPath: publicRoot, projectPathPrefix: "public" },
    ];

    const lease1 = acquired(
      await manager(new FsAttachmentMetadataStore(stateDir), "first").acquire({
        attachmentId,
        roots,
        machineOwnedPaths: [],
      }),
    );
    const first = await capture(lease1);
    expect(first.outcome.kind).toBe("captured");
    if (first.outcome.kind !== "captured") throw new Error("expected final capture");
    expect(first.outcome.revision.sources.map((source) => source.canonicalPath)).toEqual([
      "src/main.tsx",
    ]);
    expect(first.outcome.revision.assets.map((asset) => asset.path)).toEqual(["public/logo.png"]);
    expect(first.outcome.revision.ref).toMatchObject({
      attachmentId,
      bindingIncarnation: 1,
      generation: 1,
    });
    await lease1.release();

    const lease2 = acquired(
      await manager(new FsAttachmentMetadataStore(stateDir), "recovered").acquire({
        attachmentId,
        roots,
        machineOwnedPaths: [],
      }),
    );
    const recovered = await capture(lease2);
    expect(recovered.outcome).toMatchObject({
      kind: "observation-gap",
      reason: "cursor-lost",
      current: { ref: { attachmentId, bindingIncarnation: 2, generation: 1 } },
    });
    await lease2.release();
  });

  test.each(["after-temp-write", "after-rename"] as const)(
    "blob publication cut %s exposes only an absent or complete final and retry recovers",
    async (cut) => {
      const stateDir = tempDir();
      const bytes = encoder.encode("export const blobCut = true;\n");
      const expected = await expectedBlob(bytes);
      const fileSystem = new CrashCutBlobFileSystem(cut);
      const store = new FsSourceBlobStore(stateDir, fileSystem, () => "owned");
      let settled = false;
      const pending = store.put(bytes).finally(() => {
        settled = true;
      });

      await fileSystem.gate.entered.promise;
      try {
        expect(settled).toBe(false);
        expect(fileSystem.gate.operations).toEqual(operationsAtCut(cut));
        const visible = await new FsSourceBlobStore(stateDir).read(expected.blobRef);
        if (cut === "after-temp-write") {
          expect(visible).toBeUndefined();
        } else {
          expectBytes(visible, bytes);
        }
      } finally {
        fileSystem.gate.release.resolve();
      }

      await expect(pending).rejects.toThrow(`cut:${cut}`);
      await expect(store.put(bytes)).resolves.toEqual({
        contentHash: expected.contentHash,
        blobRef: expected.blobRef,
      });
      expectBytes(await new FsSourceBlobStore(stateDir).read(expected.blobRef), bytes);
    },
  );

  test.each(["after-temp-write", "after-rename"] as const)(
    "metadata publication cut %s exposes one complete incarnation and retry recovers",
    async (cut) => {
      const base = tempDir();
      const stateDir = join(base, "state");
      const root = directory(join(base, "workspace"));
      const first = acquired(
        await acquire(
          manager(new FsAttachmentMetadataStore(stateDir), "metadata-first"),
          "attachment-a",
          root,
        ),
      );
      expect(first.bindingIncarnation).toBe(1);
      await first.release();
      const fileSystem = new CrashCutTextFileSystem(cut);
      const cutManager = manager(
        new FsAttachmentMetadataStore(stateDir, fileSystem),
        "metadata-cut",
      );
      let settled = false;
      const pending = acquire(cutManager, "attachment-a", root).finally(() => {
        settled = true;
      });

      await fileSystem.gate.entered.promise;
      const visibleIncarnation = cut === "after-temp-write" ? 1 : 2;
      try {
        expect(settled).toBe(false);
        expect(fileSystem.gate.operations).toEqual(operationsAtCut(cut));
        await expect(new FsAttachmentMetadataStore(stateDir).load("attachment-a")).resolves.toEqual(
          {
            revision: 1,
            attachmentId: "attachment-a",
            bindingIncarnation: visibleIncarnation,
            roots: [
              {
                realPath: await nodeRealpath(root),
                projectPathPrefix: "src",
              },
            ],
          },
        );
      } finally {
        fileSystem.gate.release.resolve();
      }

      await expect(pending).rejects.toThrow(`cut:${cut}`);
      const retried = acquired(
        await acquire(
          manager(new FsAttachmentMetadataStore(stateDir), "metadata-retry"),
          "attachment-a",
          root,
        ),
      );
      expect(retried.bindingIncarnation).toBe(visibleIncarnation + 1);
      await retried.release();
      await expect(new FsAttachmentMetadataStore(stateDir).load("attachment-a")).resolves.toEqual({
        revision: 1,
        attachmentId: "attachment-a",
        bindingIncarnation: visibleIncarnation + 1,
        roots: [
          {
            realPath: await nodeRealpath(root),
            projectPathPrefix: "src",
          },
        ],
      });
    },
  );
});

describe("workspace environment corrupt-state conformance", () => {
  test("durable attachment identity rebinds a relocated root after cold release", async () => {
    const base = tempDir();
    const stateDir = join(base, "state");
    const firstRoot = directory(join(base, "first-root"));
    const secondRoot = directory(join(base, "second-root"));
    const first = acquired(
      await acquire(
        manager(new FsAttachmentMetadataStore(stateDir), "root-first"),
        "attachment-a",
        firstRoot,
      ),
    );
    await first.release();

    const second = acquired(
      await acquire(
        manager(new FsAttachmentMetadataStore(stateDir), "root-second"),
        "attachment-a",
        secondRoot,
      ),
    );
    expect(second.bindingIncarnation).toBe(2);
    expect(second.roots).toEqual([{ realPath: secondRoot, projectPathPrefix: "src" }]);
    await second.release();
    await expect(
      new FsAttachmentMetadataStore(stateDir).load("attachment-a"),
    ).resolves.toMatchObject({
      bindingIncarnation: 2,
      roots: [{ realPath: secondRoot, projectPathPrefix: "src" }],
    });
  });

  test("all durable adapters ignore stale temporary siblings", async () => {
    const base = tempDir();
    const stateDir = join(base, "state");
    const root = directory(join(base, "workspace"));
    const lease = acquired(
      await acquire(
        manager(new FsAttachmentMetadataStore(stateDir), "stale-temp"),
        "attachment-a",
        root,
      ),
    );
    await lease.release();
    const blobBytes = encoder.encode("export const durable = true;\n");
    const blobs = new FsSourceBlobStore(stateDir);
    const seededBlob = await blobs.put(blobBytes);
    const digest = seededBlob.blobRef.slice("source-v1:".length);
    const metadataTemp = join(stateDir, "attachments", "attachment-a.json.tmp");
    const blobTemp = join(stateDir, "source-blobs", `${digest}.bin.foreign.tmp`);
    writeFileSync(metadataTemp, "not json\n");
    writeFileSync(blobTemp, new Uint8Array([0]));

    await expect(
      new FsAttachmentMetadataStore(stateDir).load("attachment-a"),
    ).resolves.toMatchObject({ bindingIncarnation: 1 });
    expectBytes(await new FsSourceBlobStore(stateDir).read(seededBlob.blobRef), blobBytes);
    expect(readFileSync(metadataTemp, "utf8")).toBe("not json\n");
    expect([...readFileSync(blobTemp)]).toEqual([0]);
  });
});
