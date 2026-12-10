import { hashCanonicalId } from "@karst/crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import {
  mkdir as nodeMkdir,
  open as nodeOpen,
  readFile as nodeReadFile,
  rename as nodeRename,
  unlink as nodeUnlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sourceContentHash } from "@karst/nf-transform/project-correspondence";
import { afterEach, describe, expect, test } from "vitest";

import {
  FsProjectContentAcknowledgementStore,
  MemoryProjectContentAcknowledgementStore,
  type SourceAcknowledgementFileHandle,
  type SourceAcknowledgementFileSystem,
} from "../src/source-acknowledgement-store.js";
import {
  canonicalProjectContentAcknowledgement,
  projectAssetContentIdV1,
  savedProjectAssetV1,
  savedWorkspaceContentIdV2,
  type ProjectContentAcknowledgementV2,
} from "../src/project-preparation-foundation.js";
import {
  MemorySourceBlobStore,
  type SourceBlobStore,
  type StoredSourceBlob,
} from "../src/source-blob-store.js";

const cleanupPaths: string[] = [];

afterEach(() => {
  for (const path of cleanupPaths.splice(0).reverse()) {
    rmSync(path, { force: true, recursive: true });
  }
});

const tempDir = (): string => {
  const path = mkdtempSync(join(tmpdir(), "karst-source-ack-"));
  cleanupPaths.push(path);
  return path;
};

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

class ControlledBlobStore implements SourceBlobStore {
  private readonly retained = new Map<string, Uint8Array>();

  constructor(private readonly delegate: SourceBlobStore) {}

  async put(bytes: Uint8Array): Promise<StoredSourceBlob> {
    const stored = await this.delegate.put(bytes);
    this.retained.set(stored.blobRef, new Uint8Array(bytes));
    return stored;
  }

  async read(blobRef: string): Promise<Uint8Array | undefined> {
    const bytes = this.retained.get(blobRef);
    return bytes === undefined ? undefined : new Uint8Array(bytes);
  }
}

type PublicationStage = "write" | "file-fsync" | "rename" | "directory-open" | "directory-fsync";

class LoggingAcknowledgementFileSystem implements SourceAcknowledgementFileSystem {
  readonly operations: PublicationStage[] = [];
  private failOnceAt: PublicationStage | undefined;
  private readonly directorySyncGate:
    | { readonly entered: ReturnType<typeof deferred>; readonly release: Promise<void> }
    | undefined;
  private readonly firstReadGate:
    | { readonly entered: ReturnType<typeof deferred>; readonly release: Promise<void> }
    | undefined;
  private readCount = 0;

  constructor(
    options: {
      readonly failOnceAt?: PublicationStage;
      readonly directorySyncGate?: {
        readonly entered: ReturnType<typeof deferred>;
        readonly release: Promise<void>;
      };
      readonly firstReadGate?: {
        readonly entered: ReturnType<typeof deferred>;
        readonly release: Promise<void>;
      };
    } = {},
  ) {
    this.failOnceAt = options.failOnceAt;
    this.directorySyncGate = options.directorySyncGate;
    this.firstReadGate = options.firstReadGate;
  }

  async mkdir(path: string): Promise<void> {
    await nodeMkdir(path, { recursive: true });
  }

  async readFile(path: string): Promise<string> {
    const text = await nodeReadFile(path, "utf8");
    this.readCount += 1;
    if (this.readCount === 1 && this.firstReadGate !== undefined) {
      this.firstReadGate.entered.resolve();
      await this.firstReadGate.release;
    }
    return text;
  }

  async open(path: string, flags: "r" | "wx"): Promise<SourceAcknowledgementFileHandle> {
    if (flags === "r") {
      this.operations.push("directory-open");
      this.maybeFail("directory-open");
    }
    const handle = await nodeOpen(path, flags);
    const syncStage: PublicationStage = flags === "wx" ? "file-fsync" : "directory-fsync";
    return {
      writeFile: async (data): Promise<void> => {
        this.operations.push("write");
        this.maybeFail("write");
        await handle.writeFile(data);
      },
      sync: async (): Promise<void> => {
        this.operations.push(syncStage);
        if (syncStage === "directory-fsync" && this.directorySyncGate !== undefined) {
          this.directorySyncGate.entered.resolve();
          await this.directorySyncGate.release;
        }
        this.maybeFail(syncStage);
        await handle.sync();
      },
      close: () => handle.close(),
    };
  }

  async rename(from: string, to: string): Promise<void> {
    this.operations.push("rename");
    this.maybeFail("rename");
    await nodeRename(from, to);
  }

  async unlink(path: string): Promise<void> {
    await nodeUnlink(path);
  }

  private maybeFail(stage: PublicationStage): void {
    if (this.failOnceAt !== stage) return;
    this.failOnceAt = undefined;
    throw new Error(`cut:${stage}`);
  }
}

const FINAL_PNG = Uint8Array.of(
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
);

async function finalAcknowledgement(
  blobs: SourceBlobStore,
  options: { readonly generation?: number; readonly seq?: number } = {},
): Promise<ProjectContentAcknowledgementV2> {
  const source = await blobs.put(new TextEncoder().encode("export const value = 1;\n"));
  const assetBlob = await blobs.put(FINAL_PNG);
  const asset = savedProjectAssetV1("public/logo.png", FINAL_PNG);
  const workspace = Object.freeze({
    attachmentId: "attachment-final",
    bindingIncarnation: 1,
    generation: options.generation ?? 1,
    contentId: savedWorkspaceContentIdV2(
      [{ canonicalPath: "src/value.ts", contentHash: source.contentHash as `b3:${string}` }],
      [
        {
          path: asset.path,
          contentId: asset.contentId,
          byteLength: asset.byteLength,
          mimeType: asset.mimeType,
        },
      ],
    ),
  });
  return canonicalProjectContentAcknowledgement({
    revision: 2,
    attachmentId: workspace.attachmentId,
    workspace,
    head: {
      sessionId: "session-final",
      walEpoch: "epoch-final",
      seq: options.seq ?? 1,
      projectId: hashCanonicalId(
        "npr2_b3:",
        new TextEncoder().encode(`project:${options.seq ?? 1}`),
      ),
    },
    sources: [
      {
        canonicalPath: "src/value.ts",
        contentHash: source.contentHash,
        blobRef: source.blobRef,
      },
    ],
    assets: [
      {
        path: asset.path,
        contentId: asset.contentId,
        byteLength: asset.byteLength,
        mimeType: asset.mimeType,
        blobRef: assetBlob.blobRef,
      },
    ],
    observationProof: { adapter: "portable-full-rescan-v1", cursor: "cursor-final" },
  });
}

describe("final project content acknowledgement stores", () => {
  test("atomically advances and reloads exact source-and-asset acknowledgement", async () => {
    const stateDir = tempDir();
    const blobs = new MemorySourceBlobStore();
    const first = await finalAcknowledgement(blobs);
    const next = await finalAcknowledgement(blobs, { generation: 2, seq: 2 });
    const store = new FsProjectContentAcknowledgementStore(stateDir, blobs);

    await expect(store.advance(null, first)).resolves.toEqual({ kind: "advanced" });
    await expect(store.advance(first, next)).resolves.toEqual({ kind: "advanced" });
    await expect(store.load(first.attachmentId)).resolves.toEqual(next);
    await expect(
      new FsProjectContentAcknowledgementStore(stateDir, blobs).load(first.attachmentId),
    ).resolves.toEqual(next);
    expect(
      JSON.parse(
        readFileSync(
          join(
            stateDir,
            "project-content-acknowledgements",
            `${encodeURIComponent(first.attachmentId)}.json`,
          ),
          "utf8",
        ),
      ),
    ).toEqual(next);
  });

  test("waits for directory durability before reporting a final advance", async () => {
    const stateDir = tempDir();
    const blobs = new MemorySourceBlobStore();
    const next = await finalAcknowledgement(blobs);
    const entered = deferred();
    const release = deferred();
    const fileSystem = new LoggingAcknowledgementFileSystem({
      directorySyncGate: { entered, release: release.promise },
    });
    const store = new FsProjectContentAcknowledgementStore(
      stateDir,
      blobs,
      fileSystem,
      () => "owned",
    );
    let settled = false;
    const pending = store.advance(null, next).then((result) => {
      settled = true;
      return result;
    });

    await entered.promise;
    expect(settled).toBe(false);
    release.resolve();
    await expect(pending).resolves.toEqual({ kind: "advanced" });
    expect(fileSystem.operations).toEqual([
      "write",
      "file-fsync",
      "rename",
      "directory-open",
      "directory-fsync",
    ]);
    await expect(store.load(next.attachmentId)).resolves.toEqual(next);
  });

  test.each(["write", "file-fsync", "rename"] as const)(
    "%s failure preserves the prior final and permits an exact retry",
    async (stage) => {
      const stateDir = tempDir();
      const blobs = new MemorySourceBlobStore();
      const first = await finalAcknowledgement(blobs);
      const next = await finalAcknowledgement(blobs, { generation: 2, seq: 2 });
      await new FsProjectContentAcknowledgementStore(stateDir, blobs).advance(null, first);
      const store = new FsProjectContentAcknowledgementStore(
        stateDir,
        blobs,
        new LoggingAcknowledgementFileSystem({ failOnceAt: stage }),
        () => "owned",
      );

      await expect(store.advance(first, next)).rejects.toThrow(`cut:${stage}`);
      await expect(
        new FsProjectContentAcknowledgementStore(stateDir, blobs).load(first.attachmentId),
      ).resolves.toEqual(first);
      await expect(store.advance(first, next)).resolves.toEqual({ kind: "advanced" });
      await expect(store.load(first.attachmentId)).resolves.toEqual(next);
    },
  );

  test.each(["directory-open", "directory-fsync"] as const)(
    "%s failure never regresses the renamed final",
    async (stage) => {
      const stateDir = tempDir();
      const blobs = new MemorySourceBlobStore();
      const first = await finalAcknowledgement(blobs);
      const next = await finalAcknowledgement(blobs, { generation: 2, seq: 2 });
      await new FsProjectContentAcknowledgementStore(stateDir, blobs).advance(null, first);
      const store = new FsProjectContentAcknowledgementStore(
        stateDir,
        blobs,
        new LoggingAcknowledgementFileSystem({ failOnceAt: stage }),
        () => "owned",
      );

      await expect(store.advance(first, next)).rejects.toThrow(`cut:${stage}`);
      await expect(store.advance(first, next)).resolves.toEqual({ kind: "stale-expected" });
      await expect(store.load(first.attachmentId)).resolves.toEqual(next);
      await expect(store.advance(next, next)).resolves.toEqual({ kind: "advanced" });
    },
  );

  test("an older concurrent load cannot overwrite a newer advance in the same cache", async () => {
    const stateDir = tempDir();
    const blobs = new MemorySourceBlobStore();
    const first = await finalAcknowledgement(blobs);
    const next = await finalAcknowledgement(blobs, { generation: 2, seq: 2 });
    await new FsProjectContentAcknowledgementStore(stateDir, blobs).advance(null, first);
    const entered = deferred();
    const release = deferred();
    const store = new FsProjectContentAcknowledgementStore(
      stateDir,
      blobs,
      new LoggingAcknowledgementFileSystem({
        firstReadGate: { entered, release: release.promise },
      }),
      () => "owned",
    );
    const olderLoad = store.load(first.attachmentId);
    await entered.promise;
    await expect(store.advance(first, next)).resolves.toEqual({ kind: "advanced" });
    release.resolve();
    await expect(olderLoad).resolves.toEqual(next);
    await expect(store.load(first.attachmentId)).resolves.toEqual(next);
  });

  test("keeps exact CAS monotonic and identifies unreadable asset content", async () => {
    const delegate = new MemorySourceBlobStore();
    const blobs = new ControlledBlobStore(delegate);
    const first = await finalAcknowledgement(blobs);
    const next = await finalAcknowledgement(blobs, { generation: 2, seq: 2 });
    const store = new MemoryProjectContentAcknowledgementStore(blobs);
    await expect(store.advance(null, first)).resolves.toEqual({ kind: "advanced" });
    await expect(store.advance(null, next)).resolves.toEqual({ kind: "stale-expected" });

    // A blob this store instance has not verified is read: an unreadable one refuses the advance.
    const assetRef = next.assets[0]!.blobRef;
    const sourceRef = next.sources[0]!.blobRef;
    const originalRead = blobs.read.bind(blobs);
    blobs.read = async (blobRef: string) =>
      blobRef === assetRef && blobRef !== sourceRef ? undefined : originalRead(blobRef);
    const unverified = new MemoryProjectContentAcknowledgementStore(blobs);
    await expect(unverified.advance(null, next)).resolves.toEqual({
      kind: "unreadable-content",
      population: "asset",
      path: "public/logo.png",
      blobRef: assetRef,
    });
    await expect(unverified.load(first.attachmentId)).resolves.toBeNull();
    blobs.read = originalRead;

    const regressed = await finalAcknowledgement(delegate, { generation: 0, seq: 2 });
    await expect(store.advance(first, regressed)).resolves.toEqual({ kind: "non-monotonic" });
  });

  test("memory and filesystem stores verify each blob once per store instance", async () => {
    const delegate = new MemorySourceBlobStore();
    const reads: string[] = [];
    const counting: SourceBlobStore = {
      put: (bytes) => delegate.put(bytes),
      read: (blobRef) => {
        reads.push(blobRef);
        return delegate.read(blobRef);
      },
    };
    const first = await finalAcknowledgement(delegate);
    const next = await finalAcknowledgement(delegate, { generation: 2, seq: 2 });
    const every = [first.sources[0]!.blobRef, first.assets[0]!.blobRef];
    const stateDir = tempDir();
    for (const create of [
      () => new MemoryProjectContentAcknowledgementStore(counting),
      () => new FsProjectContentAcknowledgementStore(stateDir, counting),
    ]) {
      reads.length = 0;
      const store = create();
      await expect(store.advance(null, first)).resolves.toEqual({ kind: "advanced" });
      expect(reads).toEqual(every);
      reads.length = 0;
      // The same blobs again: this instance verified them, so the advance reads none.
      await expect(store.advance(first, next)).resolves.toEqual({ kind: "advanced" });
      expect(reads).toEqual([]);
    }
    // The next process's store reads every blob again.
    reads.length = 0;
    const restarted = new FsProjectContentAcknowledgementStore(stateDir, counting);
    await expect(restarted.advance(next, next)).resolves.toEqual({ kind: "advanced" });
    expect(reads).toEqual(every);
  });

  test("memory and filesystem stores refuse false source and asset byte authority", async () => {
    const blobs = new MemorySourceBlobStore();
    const valid = await finalAcknowledgement(blobs);
    const pngBlob = valid.assets[0]!.blobRef;
    const disguisedAsset = Object.freeze({
      ...valid.assets[0]!,
      path: "public/disguised.jpg",
      contentId: projectAssetContentIdV1(FINAL_PNG),
      mimeType: "image/jpeg" as const,
      blobRef: pngBlob,
    });
    const assetWorkspace = Object.freeze({
      ...valid.workspace,
      contentId: savedWorkspaceContentIdV2(
        valid.sources.map(({ canonicalPath, contentHash }) => ({ canonicalPath, contentHash })),
        [
          {
            path: disguisedAsset.path,
            contentId: disguisedAsset.contentId,
            byteLength: disguisedAsset.byteLength,
            mimeType: disguisedAsset.mimeType,
          },
        ],
      ),
    });
    const falseAssetAuthority = canonicalProjectContentAcknowledgement({
      ...valid,
      workspace: assetWorkspace,
      assets: [disguisedAsset],
    });
    const memory = new MemoryProjectContentAcknowledgementStore(blobs);
    const filesystem = new FsProjectContentAcknowledgementStore(tempDir(), blobs);

    for (const store of [memory, filesystem]) {
      await expect(store.advance(null, falseAssetAuthority)).resolves.toEqual({
        kind: "unreadable-content",
        population: "asset",
        path: "public/disguised.jpg",
        blobRef: pngBlob,
      });
      await expect(store.load(valid.attachmentId)).resolves.toBeNull();
    }

    const invalidUtf8 = Uint8Array.of(0xc3, 0x28);
    const sourceBlob = await blobs.put(invalidUtf8);
    const invalidSource = Object.freeze({
      canonicalPath: "src/invalid.ts",
      contentHash: await sourceContentHash(invalidUtf8),
      blobRef: sourceBlob.blobRef,
    });
    const sourceWorkspace = Object.freeze({
      ...valid.workspace,
      contentId: savedWorkspaceContentIdV2(
        [
          {
            canonicalPath: invalidSource.canonicalPath,
            contentHash: invalidSource.contentHash,
          },
        ],
        [],
      ),
    });
    const falseSourceAuthority = canonicalProjectContentAcknowledgement({
      ...valid,
      workspace: sourceWorkspace,
      sources: [invalidSource],
      assets: [],
    });
    const sourceStore = new MemoryProjectContentAcknowledgementStore(blobs);
    await expect(sourceStore.advance(null, falseSourceAuthority)).resolves.toEqual({
      kind: "unreadable-content",
      population: "source",
      path: "src/invalid.ts",
      blobRef: sourceBlob.blobRef,
    });
    await expect(sourceStore.load(valid.attachmentId)).resolves.toBeNull();

    // A readable blob whose ref names other content than the row's hash is refused without hashing it.
    const misattributed = Object.freeze({ ...invalidSource, blobRef: valid.sources[0]!.blobRef });
    const falseRefAuthority = canonicalProjectContentAcknowledgement({
      ...valid,
      workspace: sourceWorkspace,
      sources: [misattributed],
      assets: [],
    });
    await expect(sourceStore.advance(null, falseRefAuthority)).resolves.toEqual({
      kind: "unreadable-content",
      population: "source",
      path: "src/invalid.ts",
      blobRef: valid.sources[0]!.blobRef,
    });
  });
});
