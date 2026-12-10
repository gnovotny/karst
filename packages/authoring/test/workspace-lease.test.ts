import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import {
  lstat,
  mkdir as fsMkdir,
  open as fsOpen,
  readFile as fsReadFile,
  realpath,
  rename as fsRename,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import type {
  AttachmentMetadata,
  AttachmentMetadataStore,
  CanonicalManagedWorkspaceRoot,
  WorkspaceFileStat,
  WorkspaceLease,
  WorkspaceLeaseManager,
  WorkspaceLeaseResult,
  WorkspaceReadFs,
} from "../src/workspace-environment-contracts.js";
import {
  type AttachmentMetadataFileSystem,
  FsAttachmentMetadataStore,
  MemoryAttachmentMetadataStore,
  WorkspaceLeaseRevokedError,
  createProcessWorkspaceLeaseManager,
} from "../src/workspace-lease.js";

const cleanupPaths: string[] = [];
const acquiredTestLeases = new Set<WorkspaceLease>();

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

type PublicationStage = "write" | "file-fsync" | "rename" | "directory-fsync";

class LoggingAttachmentMetadataFileSystem implements AttachmentMetadataFileSystem {
  readonly operations: PublicationStage[] = [];
  private failOnceAt: PublicationStage | undefined;

  constructor(
    options: {
      readonly failOnceAt?: PublicationStage;
      readonly directorySyncGate?: {
        readonly entered: ReturnType<typeof deferred>;
        readonly release: Promise<void>;
      };
    } = {},
  ) {
    this.failOnceAt = options.failOnceAt;
    this.directorySyncGate = options.directorySyncGate;
  }

  private readonly directorySyncGate:
    | {
        readonly entered: ReturnType<typeof deferred>;
        readonly release: Promise<void>;
      }
    | undefined;

  async mkdir(path: string): Promise<void> {
    await fsMkdir(path, { recursive: true });
  }

  readFile(path: string): Promise<string> {
    return fsReadFile(path, "utf8");
  }

  async open(path: string, flags: "r" | "w") {
    const handle = await fsOpen(path, flags);
    const syncStage: PublicationStage = flags === "w" ? "file-fsync" : "directory-fsync";
    return {
      writeFile: async (data: string): Promise<void> => {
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
    await fsRename(from, to);
  }

  private maybeFail(stage: PublicationStage): void {
    if (this.failOnceAt !== stage) return;
    this.failOnceAt = undefined;
    throw new Error(`injected ${stage} failure`);
  }
}

afterEach(async () => {
  const leases = [...acquiredTestLeases];
  acquiredTestLeases.clear();
  await Promise.all(leases.map((lease) => lease.release()));
  for (const path of cleanupPaths.splice(0).reverse()) {
    rmSync(path, { force: true, recursive: true });
  }
});

const tempDir = (): string => {
  const path = mkdtempSync(join(tmpdir(), "karst-workspace-lease-"));
  cleanupPaths.push(path);
  return path;
};

const directory = (path: string): string => {
  mkdirSync(path, { recursive: true });
  return path;
};

const pathFs = {
  realpath,
  async lstat(path: string): Promise<WorkspaceFileStat> {
    const stat = await lstat(path, { bigint: true });
    return {
      kind: stat.isDirectory()
        ? "directory"
        : stat.isFile()
          ? "regular"
          : stat.isSymbolicLink()
            ? "symlink"
            : "other",
      dev: stat.dev,
      ino: stat.ino,
      size: stat.size,
      mtimeNs: stat.mtimeNs,
      ctimeNs: stat.ctimeNs,
      mode: stat.mode,
    };
  },
};

const manager = (
  metadata: AttachmentMetadataStore = new MemoryAttachmentMetadataStore(),
): WorkspaceLeaseManager => {
  let token = 0;
  return createProcessWorkspaceLeaseManager({
    metadata,
    pathFs,
    mintToken: () => `token-${++token}`,
  });
};

const acquire = (
  leases: WorkspaceLeaseManager,
  attachmentId: string,
  roots: readonly { readonly physicalPath: string; readonly projectPathPrefix: string }[],
  machineOwnedPaths: readonly string[] = [],
): Promise<WorkspaceLeaseResult> =>
  leases.acquire({ attachmentId, roots, machineOwnedPaths }).then((result) => {
    if (result.kind === "acquired") acquiredTestLeases.add(result.lease);
    return result;
  });

const acquired = (result: WorkspaceLeaseResult) => {
  expect(result.kind).toBe("acquired");
  if (result.kind !== "acquired") throw new Error(`lease refused: ${result.reason}`);
  acquiredTestLeases.add(result.lease);
  return result.lease;
};

const expectRefused = (
  result: WorkspaceLeaseResult,
  reason: Extract<WorkspaceLeaseResult, { readonly kind: "refused" }>["reason"],
): void => {
  expect(result).toMatchObject({ kind: "refused", reason });
};

describe("process workspace leases", () => {
  test("acquires one canonical root and copies and freezes the returned root snapshot", async () => {
    const base = tempDir();
    const root = directory(join(base, "root"));
    const inputRoot = { physicalPath: root, projectPathPrefix: "src" };

    const lease = acquired(await acquire(manager(), "attachment-a", [inputRoot]));

    expect(lease.roots).toEqual([{ realPath: realpathSync(root), projectPathPrefix: "src" }]);
    expect(Object.isFrozen(lease.roots)).toBe(true);
    expect(Object.isFrozen(lease.roots[0])).toBe(true);
    inputRoot.projectPathPrefix = "changed";
    expect(lease.roots[0]!.projectPathPrefix).toBe("src");
  });

  test("acquires multiple physically and logically disjoint roots", async () => {
    const base = tempDir();
    const first = directory(join(base, "first"));
    const second = directory(join(base, "second"));

    const lease = acquired(
      await acquire(manager(), "attachment-a", [
        { physicalPath: first, projectPathPrefix: "client" },
        { physicalPath: second, projectPathPrefix: "server" },
      ]),
    );

    expect(lease.roots).toEqual([
      { realPath: realpathSync(first), projectPathPrefix: "client" },
      { realPath: realpathSync(second), projectPathPrefix: "server" },
    ]);
  });

  test("selects one live path authority at manager construction without mixing carrier values", async () => {
    const root = directory(join(tempDir(), "root"));
    let selectedRealpathCalls = 0;
    let selectedLstatCalls = 0;
    let conflictingLstatCalls = 0;
    const selectedPathFs: Pick<WorkspaceReadFs, "realpath" | "lstat"> = {
      async realpath(): Promise<string> {
        throw new Error("selected path authority method was copied at construction");
      },
      async lstat(): Promise<WorkspaceFileStat> {
        throw new Error("selected path authority method was copied at construction");
      },
    };
    const conflictingPathFs: Pick<WorkspaceReadFs, "realpath" | "lstat"> = {
      realpath,
      async lstat(path): Promise<WorkspaceFileStat> {
        conflictingLstatCalls += 1;
        return { ...(await pathFs.lstat(path)), kind: "regular" };
      },
    };
    let pathSelectionReads = 0;
    const carrier = {
      metadata: new MemoryAttachmentMetadataStore(),
      get pathFs(): Pick<WorkspaceReadFs, "realpath" | "lstat"> {
        pathSelectionReads += 1;
        return pathSelectionReads === 1 ? selectedPathFs : conflictingPathFs;
      },
      mintToken: () => "construction-token",
    };
    const leases = createProcessWorkspaceLeaseManager(carrier);

    selectedPathFs.realpath = async (path): Promise<string> => {
      selectedRealpathCalls += 1;
      return pathFs.realpath(path);
    };
    selectedPathFs.lstat = async (path): Promise<WorkspaceFileStat> => {
      selectedLstatCalls += 1;
      return pathFs.lstat(path);
    };

    acquired(
      await acquire(leases, "attachment-a", [{ physicalPath: root, projectPathPrefix: "" }]),
    );
    expect(pathSelectionReads).toBe(1);
    expect(selectedRealpathCalls).toBe(1);
    expect(selectedLstatCalls).toBe(1);
    expect(conflictingLstatCalls).toBe(0);
  });

  test("retains the selected metadata authority across release and reacquire", async () => {
    const root = directory(join(tempDir(), "root"));
    const durable = new MemoryAttachmentMetadataStore();
    const replacement = new MemoryAttachmentMetadataStore();
    let metadataSelection: AttachmentMetadataStore = durable;
    let metadataSelectionReads = 0;
    let token = 0;
    const carrier = {
      get metadata(): AttachmentMetadataStore {
        metadataSelectionReads += 1;
        return metadataSelection;
      },
      set metadata(value: AttachmentMetadataStore) {
        metadataSelection = value;
      },
      pathFs,
      mintToken: () => `construction-token-${++token}`,
    };
    const leases = createProcessWorkspaceLeaseManager(carrier);
    const first = acquired(
      await acquire(leases, "attachment-a", [{ physicalPath: root, projectPathPrefix: "" }]),
    );
    await first.release();

    carrier.metadata = replacement;
    const second = acquired(
      await acquire(leases, "attachment-a", [{ physicalPath: root, projectPathPrefix: "" }]),
    );

    expect(metadataSelectionReads).toBe(1);
    expect(second.bindingIncarnation).toBe(2);
    expect((await durable.load("attachment-a"))?.bindingIncarnation).toBe(2);
    expect(await replacement.load("attachment-a")).toBeNull();
  });

  test("selects the token minter once at manager construction", async () => {
    const root = directory(join(tempDir(), "root"));
    const metadata = new MemoryAttachmentMetadataStore();
    let constructionComplete = false;
    let mintSelectionReads = 0;
    let constructionTokens = 0;
    let lateTokens = 0;
    const carrier = {
      metadata,
      pathFs,
      get mintToken(): () => string {
        mintSelectionReads += 1;
        return constructionComplete
          ? () => `late-token-${++lateTokens}`
          : () => `construction-token-${++constructionTokens}`;
      },
    };
    const leases = createProcessWorkspaceLeaseManager(carrier);
    constructionComplete = true;

    const first = acquired(
      await acquire(leases, "attachment-a", [{ physicalPath: root, projectPathPrefix: "" }]),
    );
    await first.release();
    const second = acquired(
      await acquire(leases, "attachment-a", [{ physicalPath: root, projectPathPrefix: "" }]),
    );

    expect(mintSelectionReads).toBe(1);
    expect(first.token).toBe("construction-token-1");
    expect(second.token).toBe("construction-token-2");
    expect(lateTokens).toBe(0);
  });

  test.each(["metadata", "pathFs", "mintToken"] as const)(
    "reads a hostile %s selection getter synchronously at manager construction",
    (selection) => {
      const injectedFailure = new Error(`hostile ${selection} selection`);
      const carrier = {
        metadata: new MemoryAttachmentMetadataStore(),
        pathFs,
        mintToken: () => "unused-token",
      };
      Object.defineProperty(carrier, selection, {
        configurable: true,
        enumerable: true,
        get() {
          throw injectedFailure;
        },
      });

      expect(() => createProcessWorkspaceLeaseManager(carrier)).toThrow(injectedFailure);
    },
  );

  test("refuses nested roots in one request", async () => {
    const base = tempDir();
    const root = directory(join(base, "root"));
    const child = directory(join(root, "child"));

    expectRefused(
      await acquire(manager(), "attachment-a", [
        { physicalPath: root, projectPathPrefix: "root" },
        { physicalPath: child, projectPathPrefix: "child" },
      ]),
      "overlapping-root",
    );
  });

  test("refuses overlap with an active lease", async () => {
    const base = tempDir();
    const root = directory(join(base, "root"));
    const child = directory(join(root, "child"));
    const leases = manager();
    acquired(
      await acquire(leases, "attachment-a", [{ physicalPath: root, projectPathPrefix: "" }]),
    );

    expectRefused(
      await acquire(leases, "attachment-b", [{ physicalPath: child, projectPathPrefix: "" }]),
      "overlapping-root",
    );
  });

  test.each([
    { label: "the same attachment", contenderAttachmentId: "attachment-a" },
    { label: "a different attachment", contenderAttachmentId: "attachment-b" },
  ])(
    "refuses cross-manager root overlap for $label without advancing metadata",
    async ({ contenderAttachmentId }) => {
      const root = directory(join(tempDir(), "root"));
      const durable = new MemoryAttachmentMetadataStore();
      let beginCalls = 0;
      const metadata: AttachmentMetadataStore = {
        load: (attachmentId) => durable.load(attachmentId),
        async beginIncarnation(attachmentId, roots) {
          beginCalls += 1;
          return durable.beginIncarnation(attachmentId, roots);
        },
      };
      const firstManager = manager(metadata);
      const secondManager = manager(metadata);

      acquired(
        await acquire(firstManager, "attachment-a", [
          { physicalPath: root, projectPathPrefix: "" },
        ]),
      );
      expectRefused(
        await acquire(secondManager, contenderAttachmentId, [
          { physicalPath: root, projectPathPrefix: "" },
        ]),
        "overlapping-root",
      );

      expect(beginCalls).toBe(1);
      expect((await durable.load("attachment-a"))?.bindingIncarnation).toBe(1);
      if (contenderAttachmentId !== "attachment-a") {
        expect(await durable.load(contenderAttachmentId)).toBeNull();
      }
    },
  );

  test("serializes simultaneous overlapping acquisitions across managers", async () => {
    const root = directory(join(tempDir(), "root"));
    const durable = new MemoryAttachmentMetadataStore();
    let beginCalls = 0;
    const metadata: AttachmentMetadataStore = {
      load: (attachmentId) => durable.load(attachmentId),
      async beginIncarnation(attachmentId, roots) {
        beginCalls += 1;
        return durable.beginIncarnation(attachmentId, roots);
      },
    };

    const results = await Promise.all([
      acquire(manager(metadata), "attachment-a", [{ physicalPath: root, projectPathPrefix: "" }]),
      acquire(manager(metadata), "attachment-b", [{ physicalPath: root, projectPathPrefix: "" }]),
    ]);

    expect(results.filter((result) => result.kind === "acquired")).toHaveLength(1);
    expect(results.filter((result) => result.kind === "refused")).toEqual([
      expect.objectContaining({ reason: "overlapping-root" }),
    ]);
    expect(beginCalls).toBe(1);
  });

  test("release permits another manager to reacquire incarnation two and revokes the old capability", async () => {
    const root = directory(join(tempDir(), "root"));
    const metadata = new MemoryAttachmentMetadataStore();
    const first = acquired(
      await acquire(manager(metadata), "attachment-a", [
        { physicalPath: root, projectPathPrefix: "" },
      ]),
    );

    expect(first.bindingIncarnation).toBe(1);
    expect(first.nextGeneration()).toBe(1);
    await first.release();
    expect(() => first.nextGeneration()).toThrow(WorkspaceLeaseRevokedError);

    const second = acquired(
      await acquire(manager(metadata), "attachment-a", [
        { physicalPath: root, projectPathPrefix: "" },
      ]),
    );
    expect(second.bindingIncarnation).toBe(2);

    await first.release();
    expectRefused(
      await acquire(manager(metadata), "attachment-b", [
        { physicalPath: root, projectPathPrefix: "" },
      ]),
      "overlapping-root",
    );
  });

  test("protects an active manager's root from another manager's machine-owned path", async () => {
    const base = tempDir();
    const activeRoot = directory(join(base, "active"));
    const requestedRoot = directory(join(base, "requested"));
    acquired(
      await acquire(manager(), "attachment-a", [
        { physicalPath: activeRoot, projectPathPrefix: "" },
      ]),
    );

    expectRefused(
      await acquire(
        manager(),
        "attachment-b",
        [{ physicalPath: requestedRoot, projectPathPrefix: "" }],
        [join(activeRoot, "generated.js")],
      ),
      "machine-output-inside-managed-root",
    );
  });

  test("protects an active manager's machine-owned path from another manager's root", async () => {
    const base = tempDir();
    const activeRoot = directory(join(base, "active"));
    const reservedPath = directory(join(base, "reserved"));
    acquired(
      await acquire(
        manager(),
        "attachment-a",
        [{ physicalPath: activeRoot, projectPathPrefix: "" }],
        [reservedPath],
      ),
    );

    expectRefused(
      await acquire(manager(), "attachment-b", [
        { physicalPath: reservedPath, projectPathPrefix: "" },
      ]),
      "machine-output-inside-managed-root",
    );
  });

  test("uses path-segment ancestry rather than string prefixes", async () => {
    const base = tempDir();
    const a = directory(join(base, "a"));
    const ab = directory(join(base, "ab"));
    const leases = manager();

    acquired(await acquire(leases, "attachment-a", [{ physicalPath: a, projectPathPrefix: "" }]));
    const second = await acquire(leases, "attachment-b", [
      { physicalPath: ab, projectPathPrefix: "" },
    ]);

    expect(second.kind).toBe("acquired");
  });

  test("two symlink spellings of one real root collide", async () => {
    const base = tempDir();
    const root = directory(join(base, "root"));
    const firstAlias = join(base, "alias-one");
    const secondAlias = join(base, "alias-two");
    symlinkSync(root, firstAlias, "dir");
    symlinkSync(root, secondAlias, "dir");

    expectRefused(
      await acquire(manager(), "attachment-a", [
        { physicalPath: firstAlias, projectPathPrefix: "one" },
        { physicalPath: secondAlias, projectPathPrefix: "two" },
      ]),
      "overlapping-root",
    );
  });

  test.each(["/absolute", "../escape", "a/../b", "a\\b", "a//b", "a/"])(
    "refuses invalid logical prefix %j",
    async (projectPathPrefix) => {
      const root = directory(join(tempDir(), "root"));

      expectRefused(
        await acquire(manager(), "attachment-a", [{ physicalPath: root, projectPathPrefix }]),
        "project-path-collision",
      );
    },
  );

  test("refuses duplicate logical prefixes", async () => {
    const base = tempDir();
    const first = directory(join(base, "first"));
    const second = directory(join(base, "second"));

    expectRefused(
      await acquire(manager(), "attachment-a", [
        { physicalPath: first, projectPathPrefix: "src" },
        { physicalPath: second, projectPathPrefix: "src" },
      ]),
      "duplicate-project-prefix",
    );
  });

  test("refuses strict ancestor and descendant logical prefixes across roots", async () => {
    const base = tempDir();
    const first = directory(join(base, "first"));
    const second = directory(join(base, "second"));

    expectRefused(
      await acquire(manager(), "attachment-a", [
        { physicalPath: first, projectPathPrefix: "src" },
        { physicalPath: second, projectPathPrefix: "src/lib" },
      ]),
      "project-path-collision",
    );
  });

  test.each(["equal", "below", "contains"] as const)(
    "refuses a machine-owned path that is %s relative to a managed root",
    async (relation) => {
      const base = tempDir();
      const root = directory(join(base, "managed", "root"));
      const machinePath =
        relation === "equal"
          ? root
          : relation === "below"
            ? join(root, "generated.ts")
            : dirname(dirname(root));

      expectRefused(
        await acquire(
          manager(),
          "attachment-a",
          [{ physicalPath: root, projectPathPrefix: "" }],
          [machinePath],
        ),
        "machine-output-inside-managed-root",
      );
    },
  );

  test("accepts an absent machine-owned output when its immediate parent exists", async () => {
    const base = tempDir();
    const root = directory(join(base, "managed"));
    const outputParent = directory(join(base, "generated"));

    const result = await acquire(
      manager(),
      "attachment-a",
      [{ physicalPath: root, projectPathPrefix: "" }],
      [join(outputParent, "output.js")],
    );

    expect(result.kind).toBe("acquired");
  });

  test("refuses a machine-owned path that overlaps another active lease's root", async () => {
    const base = tempDir();
    const activeRoot = directory(join(base, "active"));
    const requestedRoot = directory(join(base, "requested"));
    const leases = manager();
    acquired(
      await acquire(leases, "attachment-a", [{ physicalPath: activeRoot, projectPathPrefix: "" }]),
    );

    expectRefused(
      await acquire(
        leases,
        "attachment-b",
        [{ physicalPath: requestedRoot, projectPathPrefix: "" }],
        [join(activeRoot, "generated.js")],
      ),
      "machine-output-inside-managed-root",
    );
  });

  test.each(["equal", "ancestor", "descendant"] as const)(
    "refuses a requested managed root %s to another active lease's machine-owned path",
    async (relation) => {
      const base = tempDir();
      const activeRoot = directory(join(base, "managed-a"));
      const reservedParent = directory(join(base, "reserved"));
      const reservedPath = directory(join(reservedParent, "output"));
      const requestedRoot =
        relation === "equal"
          ? reservedPath
          : relation === "ancestor"
            ? reservedParent
            : directory(join(reservedPath, "nested"));
      const leases = manager();
      acquired(
        await acquire(
          leases,
          "attachment-a",
          [{ physicalPath: activeRoot, projectPathPrefix: "" }],
          [reservedPath],
        ),
      );

      expectRefused(
        await acquire(leases, "attachment-b", [
          { physicalPath: requestedRoot, projectPathPrefix: "" },
        ]),
        "machine-output-inside-managed-root",
      );
    },
  );

  test("refuses an absent machine-owned output when its immediate parent is absent", async () => {
    const base = tempDir();
    const root = directory(join(base, "managed"));

    expectRefused(
      await acquire(
        manager(),
        "attachment-a",
        [{ physicalPath: root, projectPathPrefix: "" }],
        [join(base, "absent", "output.js")],
      ),
      "invalid-machine-output",
    );
  });

  test("refuses an empty attachment id and missing or non-directory roots", async () => {
    const base = tempDir();
    const root = directory(join(base, "root"));
    const missing = join(base, "missing");
    const file = join(base, "file");
    writeFileSync(file, "not a directory\n");
    const leases = manager();

    expectRefused(
      await acquire(leases, "", [{ physicalPath: root, projectPathPrefix: "" }]),
      "invalid-attachment",
    );
    expectRefused(
      await acquire(leases, "missing", [{ physicalPath: missing, projectPathPrefix: "" }]),
      "missing-root",
    );
    expectRefused(
      await acquire(leases, "file", [{ physicalPath: file, projectPathPrefix: "" }]),
      "missing-root",
    );
  });

  test("a stale release token cannot remove a reacquired lease", async () => {
    const root = directory(join(tempDir(), "root"));
    const leases = manager();
    const first = acquired(
      await acquire(leases, "attachment-a", [{ physicalPath: root, projectPathPrefix: "" }]),
    );
    await first.release();
    const second = acquired(
      await acquire(leases, "attachment-a", [{ physicalPath: root, projectPathPrefix: "" }]),
    );

    await first.release();

    expectRefused(
      await acquire(leases, "attachment-b", [{ physicalPath: root, projectPathPrefix: "" }]),
      "overlapping-root",
    );
    expect(second.nextGeneration()).toBe(1);
  });

  test("one lease shares a unique monotonic generation allocator and revokes it on release", async () => {
    const root = directory(join(tempDir(), "root"));
    const lease = acquired(
      await acquire(manager(), "attachment-a", [{ physicalPath: root, projectPathPrefix: "" }]),
    );
    const firstConsumer = () => lease.nextGeneration();
    const secondConsumer = () => lease.nextGeneration();

    expect([firstConsumer(), secondConsumer(), firstConsumer()]).toEqual([1, 2, 3]);
    await lease.release();
    expect(() => secondConsumer()).toThrow(WorkspaceLeaseRevokedError);
  });

  test("captures each injected metadata property once into owned primitives", async () => {
    const root = directory(join(tempDir(), "root"));
    const canonicalRoot = realpathSync(root);
    const reads = new Map<string, number>();
    const read = <T>(property: string, value: T): T => {
      reads.set(property, (reads.get(property) ?? 0) + 1);
      return value;
    };
    const rootCarrier = Object.defineProperties(
      {},
      {
        realPath: {
          enumerable: true,
          get: () => read("root.realPath", canonicalRoot),
        },
        projectPathPrefix: {
          enumerable: true,
          get: () => read("root.projectPathPrefix", ""),
        },
      },
    );
    const rootsCarrier = new Proxy([rootCarrier], {
      get(target, property, receiver) {
        if (property === "length") read("roots.length", undefined);
        if (property === "0") read("roots[0]", undefined);
        return Reflect.get(target, property, receiver);
      },
    });
    let bindingReads = 0;
    const metadataCarrier = Object.defineProperties(
      {},
      {
        revision: {
          enumerable: true,
          get: () => read("metadata.revision", 1),
        },
        attachmentId: {
          enumerable: true,
          get: () => read("metadata.attachmentId", "attachment-a"),
        },
        bindingIncarnation: {
          enumerable: true,
          get: () => {
            bindingReads += 1;
            reads.set("metadata.bindingIncarnation", bindingReads);
            return bindingReads <= 2 ? 1 : "poison";
          },
        },
        roots: {
          enumerable: true,
          get: () => read("metadata.roots", rootsCarrier),
        },
      },
    );
    const metadata: AttachmentMetadataStore = {
      async load() {
        return null;
      },
      async beginIncarnation() {
        return metadataCarrier as AttachmentMetadata;
      },
    };

    const lease = acquired(
      await acquire(manager(metadata), "attachment-a", [
        { physicalPath: root, projectPathPrefix: "" },
      ]),
    );

    expect(lease.bindingIncarnation).toBe(1);
    expect(Object.fromEntries(reads)).toEqual({
      "metadata.revision": 1,
      "metadata.attachmentId": 1,
      "metadata.bindingIncarnation": 1,
      "metadata.roots": 1,
      "roots.length": 1,
      "roots[0]": 1,
      "root.realPath": 1,
      "root.projectPathPrefix": 1,
    });
  });

  test("a throwing injected metadata carrier publishes no active lease", async () => {
    const root = directory(join(tempDir(), "root"));
    const injectedFailure = new Error("injected metadata getter failure");
    const metadataCarrier = Object.defineProperties(
      {},
      {
        revision: { enumerable: true, value: 1 },
        attachmentId: { enumerable: true, value: "attachment-a" },
        bindingIncarnation: {
          enumerable: true,
          get() {
            throw injectedFailure;
          },
        },
        roots: {
          enumerable: true,
          value: [{ realPath: realpathSync(root), projectPathPrefix: "" }],
        },
      },
    );
    const hostileMetadata: AttachmentMetadataStore = {
      async load() {
        return null;
      },
      async beginIncarnation() {
        return metadataCarrier as AttachmentMetadata;
      },
    };

    await expect(
      acquire(manager(hostileMetadata), "attachment-a", [
        { physicalPath: root, projectPathPrefix: "" },
      ]),
    ).rejects.toBe(injectedFailure);

    const healthy = acquired(
      await acquire(manager(), "attachment-b", [{ physicalPath: root, projectPathPrefix: "" }]),
    );
    expect(healthy.bindingIncarnation).toBe(1);
  });

  test("a failed metadata publication leaves no active lease and burns a late incarnation", async () => {
    const root = directory(join(tempDir(), "root"));
    const durable = new MemoryAttachmentMetadataStore();
    let failOnce = true;
    const failingStore: AttachmentMetadataStore = {
      load: (attachmentId) => durable.load(attachmentId),
      async beginIncarnation(attachmentId, roots) {
        const metadata = await durable.beginIncarnation(attachmentId, roots);
        if (failOnce) {
          failOnce = false;
          throw new Error("publication failed after persistence");
        }
        return metadata;
      },
    };
    const leases = manager(failingStore);

    await expect(
      acquire(leases, "attachment-a", [{ physicalPath: root, projectPathPrefix: "" }]),
    ).rejects.toThrow("publication failed");

    const retried = acquired(
      await acquire(leases, "attachment-a", [{ physicalPath: root, projectPathPrefix: "" }]),
    );
    expect(retried.bindingIncarnation).toBe(2);
  });

  test("concurrent overlapping acquisitions serialize and at most one wins", async () => {
    const root = directory(join(tempDir(), "root"));
    const leases = manager();

    const results = await Promise.all([
      acquire(leases, "attachment-a", [{ physicalPath: root, projectPathPrefix: "" }]),
      acquire(leases, "attachment-b", [{ physicalPath: root, projectPathPrefix: "" }]),
    ]);

    expect(results.filter((result) => result.kind === "acquired")).toHaveLength(1);
    expect(results.filter((result) => result.kind === "refused")).toEqual([
      expect.objectContaining({ reason: "overlapping-root" }),
    ]);
  });

  test("snapshots the complete request synchronously before queued acquisition work", async () => {
    const base = tempDir();
    const firstRoot = directory(join(base, "first"));
    const secondRoot = directory(join(base, "second"));
    const machineParent = directory(join(base, "generated"));
    const durable = new MemoryAttachmentMetadataStore();
    const entered = deferred();
    const release = deferred();
    let blockFirst = true;
    const gatedMetadata: AttachmentMetadataStore = {
      load: (attachmentId) => durable.load(attachmentId),
      async beginIncarnation(attachmentId, roots) {
        if (blockFirst) {
          blockFirst = false;
          entered.resolve();
          await release.promise;
        }
        return durable.beginIncarnation(attachmentId, roots);
      },
    };
    const leases = manager(gatedMetadata);
    const firstAcquisition = acquire(leases, "attachment-a", [
      { physicalPath: firstRoot, projectPathPrefix: "" },
    ]);
    await entered.promise;

    const rootRow = { physicalPath: secondRoot, projectPathPrefix: "src" };
    const rootRows = [rootRow];
    const machinePaths = [join(machineParent, "output.js")];
    const queuedRequest = {
      attachmentId: "attachment-b",
      roots: rootRows,
      machineOwnedPaths: machinePaths,
    };
    const queuedAcquisition = leases.acquire(queuedRequest);

    queuedRequest.attachmentId = "mutated-attachment";
    rootRow.physicalPath = firstRoot;
    rootRow.projectPathPrefix = "../mutated";
    rootRows.splice(0, 1);
    machinePaths[0] = join(firstRoot, "mutated-output.js");
    release.resolve();

    acquired(await firstAcquisition);
    const queuedLease = acquired(await queuedAcquisition);
    expect(queuedLease.attachmentId).toBe("attachment-b");
    expect(queuedLease.roots).toEqual([
      { realPath: realpathSync(secondRoot), projectPathPrefix: "src" },
    ]);
  });

  test.each([
    {
      label: "null outer request",
      input: () => null,
      reason: "invalid-attachment" as const,
    },
    {
      label: "hostile attachment value",
      input: () => ({
        attachmentId: {
          toString(): string {
            throw new Error("hostile attachment coercion");
          },
        },
        roots: [],
        machineOwnedPaths: [],
      }),
      reason: "invalid-attachment" as const,
    },
    {
      label: "non-array roots",
      input: () => ({ attachmentId: "attachment-a", roots: null, machineOwnedPaths: [] }),
      reason: "missing-root" as const,
    },
    {
      label: "null root row",
      input: () => ({ attachmentId: "attachment-a", roots: [null], machineOwnedPaths: [] }),
      reason: "missing-root" as const,
    },
    {
      label: "non-array machine paths",
      input: () => ({
        attachmentId: "attachment-a",
        roots: [{ physicalPath: "/unused", projectPathPrefix: "" }],
        machineOwnedPaths: null,
      }),
      reason: "invalid-machine-output" as const,
    },
  ])("returns an owned closed refusal without throwing for $label", async ({ input, reason }) => {
    const leases = manager();
    const unsafeAcquire = leases.acquire as unknown as (
      request: unknown,
    ) => Promise<WorkspaceLeaseResult>;
    let pending!: Promise<WorkspaceLeaseResult>;

    expect(() => {
      pending = unsafeAcquire(input());
    }).not.toThrow();
    await expect(pending).resolves.toMatchObject({ kind: "refused", reason });
    const result = await pending;
    if (result.kind !== "refused") throw new Error("expected hostile input refusal");
    expect(Object.isFrozen(result.paths)).toBe(true);
    expect(result.paths.every((path) => typeof path === "string")).toBe(true);
  });
});

describe("attachment metadata stores", () => {
  const roots = (root: string): readonly CanonicalManagedWorkspaceRoot[] => [
    { realPath: realpathSync(root), projectPathPrefix: "src" },
  ];

  test("memory metadata increments across relocation and preserves logical roots", async () => {
    const base = tempDir();
    const root = directory(join(base, "root"));
    const other = directory(join(base, "other"));
    const store = new MemoryAttachmentMetadataStore();

    expect((await store.beginIncarnation("attachment-a", roots(root))).bindingIncarnation).toBe(1);
    expect((await store.beginIncarnation("attachment-a", roots(root))).bindingIncarnation).toBe(2);
    expect((await store.beginIncarnation("attachment-a", roots(other))).bindingIncarnation).toBe(3);
    await expect(
      store.beginIncarnation("attachment-a", [{ realPath: other, projectPathPrefix: "different" }]),
    ).rejects.toThrow();
  });

  test("memory metadata serializes concurrent incarnations into unique monotonic values", async () => {
    const root = directory(join(tempDir(), "root"));
    const store = new MemoryAttachmentMetadataStore();
    const start = deferred();
    const pending = [
      start.promise.then(() => store.beginIncarnation("attachment-a", roots(root))),
      start.promise.then(() => store.beginIncarnation("attachment-a", roots(root))),
    ];

    start.resolve();

    expect((await Promise.all(pending)).map((metadata) => metadata.bindingIncarnation)).toEqual([
      1, 2,
    ]);
  });

  test("filesystem metadata writes canonical newline-terminated JSON and reopens at the next incarnation", async () => {
    const base = tempDir();
    const root = directory(join(base, "root"));
    const stateDir = join(base, "state");
    const canonicalRoots = roots(root);
    const store = new FsAttachmentMetadataStore(stateDir);

    const first = await store.beginIncarnation("attachment/a", canonicalRoots);
    expect(first.bindingIncarnation).toBe(1);
    const recordPath = join(stateDir, "attachments", "attachment%2Fa.json");
    expect(readFileSync(recordPath, "utf8")).toBe(
      `${JSON.stringify({
        ...first,
        roots: [{ realPath: "../../root", projectPathPrefix: "src" }],
      })}\n`,
    );

    const reopened = new FsAttachmentMetadataStore(stateDir);
    expect((await reopened.load("attachment/a"))?.bindingIncarnation).toBe(1);
    expect(
      (await reopened.beginIncarnation("attachment/a", canonicalRoots)).bindingIncarnation,
    ).toBe(2);
  });

  test("filesystem metadata publishes through write, file fsync, rename, then directory fsync", async () => {
    const base = tempDir();
    const root = directory(join(base, "root"));
    const fileSystem = new LoggingAttachmentMetadataFileSystem();

    await new FsAttachmentMetadataStore(join(base, "state"), fileSystem).beginIncarnation(
      "attachment-a",
      roots(root),
    );

    expect(fileSystem.operations).toEqual(["write", "file-fsync", "rename", "directory-fsync"]);
  });

  test.each(["write", "file-fsync", "rename"] as const)(
    "a %s failure preserves the old final record and publishes no active lease",
    async (stage) => {
      const base = tempDir();
      const root = directory(join(base, "root"));
      const stateDir = join(base, "state");
      const canonicalRoots = roots(root);
      await new FsAttachmentMetadataStore(stateDir).beginIncarnation(
        "attachment-a",
        canonicalRoots,
      );
      const fileSystem = new LoggingAttachmentMetadataFileSystem({ failOnceAt: stage });
      const leases = manager(new FsAttachmentMetadataStore(stateDir, fileSystem));

      await expect(
        acquire(leases, "attachment-a", [{ physicalPath: root, projectPathPrefix: "src" }]),
      ).rejects.toThrow(`injected ${stage} failure`);
      expect(
        (await new FsAttachmentMetadataStore(stateDir).load("attachment-a"))?.bindingIncarnation,
      ).toBe(1);

      const retried = acquired(
        await acquire(leases, "attachment-a", [{ physicalPath: root, projectPathPrefix: "src" }]),
      );
      expect(retried.bindingIncarnation).toBe(2);
    },
  );

  test("directory fsync failure publishes no lease and a retry advances beyond the visible record", async () => {
    const base = tempDir();
    const root = directory(join(base, "root"));
    const stateDir = join(base, "state");
    const canonicalRoots = roots(root);
    await new FsAttachmentMetadataStore(stateDir).beginIncarnation("attachment-a", canonicalRoots);
    const fileSystem = new LoggingAttachmentMetadataFileSystem({
      failOnceAt: "directory-fsync",
    });
    const leases = manager(new FsAttachmentMetadataStore(stateDir, fileSystem));

    await expect(
      acquire(leases, "attachment-a", [{ physicalPath: root, projectPathPrefix: "src" }]),
    ).rejects.toThrow("injected directory-fsync failure");
    expect(
      (await new FsAttachmentMetadataStore(stateDir).load("attachment-a"))?.bindingIncarnation,
    ).toBe(2);

    const retried = acquired(
      await acquire(leases, "attachment-a", [{ physicalPath: root, projectPathPrefix: "src" }]),
    );
    expect(retried.bindingIncarnation).toBe(3);
  });

  test("acquire does not return a capability before directory fsync completes", async () => {
    const base = tempDir();
    const root = directory(join(base, "root"));
    const entered = deferred();
    const release = deferred();
    const fileSystem = new LoggingAttachmentMetadataFileSystem({
      directorySyncGate: { entered, release: release.promise },
    });
    const leases = manager(new FsAttachmentMetadataStore(join(base, "state"), fileSystem));
    let settled = false;
    const acquisition = acquire(leases, "attachment-a", [
      { physicalPath: root, projectPathPrefix: "src" },
    ]).then((result) => {
      settled = true;
      return result;
    });

    await entered.promise;
    try {
      expect(settled).toBe(false);
    } finally {
      release.resolve();
    }
    expect(acquired(await acquisition).bindingIncarnation).toBe(1);
  });

  test("filesystem metadata ignores interrupted tmp siblings but throws for malformed final files", async () => {
    const base = tempDir();
    const stateDir = directory(join(base, "state", "attachments"));
    const finalPath = join(stateDir, "attachment-a.json");
    writeFileSync(`${finalPath}.tmp`, "not json\n");
    const store = new FsAttachmentMetadataStore(dirname(stateDir));

    expect(await store.load("attachment-a")).toBeNull();

    writeFileSync(finalPath, "not json\n");
    await expect(store.load("attachment-a")).rejects.toThrow();
  });

  test("filesystem metadata resolves roots from a moved project", async () => {
    const base = tempDir();
    const original = directory(join(base, "original"));
    const root = directory(join(original, "src"));
    await new FsAttachmentMetadataStore(join(original, ".karst/state/source")).beginIncarnation(
      "attachment-a",
      roots(root),
    );
    const moved = join(base, "moved");
    renameSync(original, moved);
    const store = new FsAttachmentMetadataStore(join(moved, ".karst/state/source"));
    expect((await store.load("attachment-a"))?.roots).toEqual(roots(join(moved, "src")));
    expect(
      (await store.beginIncarnation("attachment-a", roots(join(moved, "src")))).bindingIncarnation,
    ).toBe(2);
  });

  test("filesystem metadata treats a structurally invalid final record as corruption", async () => {
    const base = tempDir();
    const attachments = directory(join(base, "state", "attachments"));
    writeFileSync(
      join(attachments, "attachment-a.json"),
      '{"revision":1,"attachmentId":"attachment-a","bindingIncarnation":-1,"roots":[]}\n',
    );

    await expect(
      new FsAttachmentMetadataStore(dirname(attachments)).load("attachment-a"),
    ).rejects.toThrow();
  });
});
