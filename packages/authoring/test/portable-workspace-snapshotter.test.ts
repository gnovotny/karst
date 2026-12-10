import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { PROJECT_ASSET_LIMITS_V2 } from "@karst/nf-transform/project-asset-roster";

import type { NativeWorkspaceCaptureAttemptV2 } from "../src/native-workspace-binding-contracts.js";
import {
  resetSavedSourceCacheForTests,
  type SavedWorkspaceRevisionV2,
} from "../src/project-preparation-foundation.js";
import type {
  CanonicalManagedWorkspaceRoot,
  WorkspaceFileStat,
  WorkspaceLease,
  WorkspaceReadFs,
} from "../src/workspace-environment-contracts.js";
import { WorkspaceLeaseRevokedError } from "../src/workspace-lease.js";

const hashControl = vi.hoisted(() => ({
  sourceGate: undefined as
    | undefined
    | {
        readonly entered: () => void;
        readonly release: Promise<void>;
      },
}));

// Mock the LEAF module the source imports `sourceContentHash` from (336270356
// retargeted consumers to leaf subpaths; a root mock no longer intercepts).
vi.mock("@karst/nf-transform/project-correspondence", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@karst/nf-transform/project-correspondence")>();
  return {
    ...actual,
    async sourceContentHash(bytes: Uint8Array) {
      const gate = hashControl.sourceGate;
      if (gate !== undefined) {
        hashControl.sourceGate = undefined;
        gate.entered();
        await gate.release;
      }
      return actual.sourceContentHash(bytes);
    },
  };
});

import {
  createPortableSavedWorkspaceSnapshotterV2,
  createPortableSavedWorkspaceSnapshotterV2WithFs,
  nodeWorkspaceReadFs,
} from "../src/portable-workspace-snapshotter.js";

const cleanupPaths: string[] = [];

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

afterEach(() => {
  hashControl.sourceGate = undefined;
  vi.restoreAllMocks();
  for (const path of cleanupPaths.splice(0).reverse()) {
    rmSync(path, { force: true, recursive: true });
  }
});

const tempDir = (): string => {
  const path = mkdtempSync(join(tmpdir(), "karst-portable-snapshot-"));
  cleanupPaths.push(path);
  return path;
};

const directory = (path: string): string => {
  mkdirSync(path, { recursive: true });
  return path;
};

const file = (path: string, text: string): string => {
  directory(join(path, ".."));
  writeFileSync(path, text);
  return path;
};

class TestLease implements WorkspaceLease {
  readonly roots: readonly CanonicalManagedWorkspaceRoot[];
  readonly token: string;
  generationCalls = 0;
  private generation = 0;
  private revoked = false;

  constructor(
    readonly attachmentId: string,
    readonly bindingIncarnation: number,
    roots: readonly CanonicalManagedWorkspaceRoot[],
  ) {
    this.token = `token:${attachmentId}:${bindingIncarnation}`;
    this.roots = Object.freeze(roots.map((root) => Object.freeze({ ...root })));
  }

  nextGeneration(): number {
    this.generationCalls += 1;
    if (this.revoked) throw new WorkspaceLeaseRevokedError();
    this.generation += 1;
    return this.generation;
  }

  async release(): Promise<void> {
    this.revoked = true;
  }
}

type FsOperation = "realpath" | "readDirectory" | "lstat" | "readFile";
type OperationPhase = "before" | "after";

interface ScriptedAction {
  readonly operation: FsOperation;
  readonly path: string;
  readonly occurrence: number | "every";
  readonly phase: OperationPhase;
  readonly run: () => void | Promise<void>;
}

class ScriptedWorkspaceReadFs implements WorkspaceReadFs {
  readonly returnedReadBuffers: Uint8Array[] = [];
  readonly operations: { readonly operation: FsOperation; readonly path: string }[] = [];
  readonly kindOverrides = new Map<string, WorkspaceFileStat["kind"]>();
  readonly directoryEntryOverrides = new Map<string, readonly string[]>();
  private readonly counts = new Map<string, number>();

  constructor(
    readonly actions: ScriptedAction[] = [],
    private readonly base: WorkspaceReadFs = nodeWorkspaceReadFs,
  ) {}

  count(operation: FsOperation, path: string): number {
    return this.counts.get(this.key(operation, path)) ?? 0;
  }

  realpath(path: string): Promise<string> {
    return this.perform("realpath", path, () => this.base.realpath(path));
  }

  readDirectory(path: string): Promise<readonly string[]> {
    return this.perform("readDirectory", path, async () => {
      const override = this.directoryEntryOverrides.get(path);
      return override === undefined ? this.base.readDirectory(path) : [...override];
    });
  }

  lstat(path: string): Promise<WorkspaceFileStat> {
    return this.perform("lstat", path, async () => {
      const stat = await this.base.lstat(path);
      const kind = this.kindOverrides.get(path);
      return kind === undefined ? stat : { ...stat, kind };
    });
  }

  readFile(path: string): Promise<Uint8Array> {
    return this.perform("readFile", path, async () => {
      const bytes = await this.base.readFile(path);
      this.returnedReadBuffers.push(bytes);
      return bytes;
    });
  }

  private async perform<T>(
    operation: FsOperation,
    path: string,
    invoke: () => Promise<T>,
  ): Promise<T> {
    const key = this.key(operation, path);
    const occurrence = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, occurrence);
    this.operations.push({ operation, path });
    await this.runActions(operation, path, occurrence, "before");
    const result = await invoke();
    await this.runActions(operation, path, occurrence, "after");
    return result;
  }

  private async runActions(
    operation: FsOperation,
    path: string,
    occurrence: number,
    phase: OperationPhase,
  ): Promise<void> {
    for (const action of this.actions) {
      if (
        action.operation === operation &&
        action.path === path &&
        action.phase === phase &&
        (action.occurrence === "every" || action.occurrence === occurrence)
      ) {
        await action.run();
      }
    }
  }

  private key(operation: FsOperation, path: string): string {
    return `${operation}\0${path}`;
  }
}

const leaseFor = (
  roots: readonly { readonly realPath: string; readonly projectPathPrefix: string }[],
  incarnation = 1,
  attachmentId = "attachment-a",
): TestLease => new TestLease(attachmentId, incarnation, roots);

const capture = (
  lease: WorkspaceLease,
  fs: WorkspaceReadFs = nodeWorkspaceReadFs,
  maxAttempts?: number,
  signal: AbortSignal = new AbortController().signal,
): Promise<NativeWorkspaceCaptureAttemptV2["outcome"]> =>
  createPortableSavedWorkspaceSnapshotterV2WithFs({
    lease,
    fs,
    ...(maxAttempts === undefined ? {} : { maxAttempts }),
  })
    .captureSavedRevision(signal)
    .then((attempt) => attempt.outcome);

const revisionOf = (
  result: NativeWorkspaceCaptureAttemptV2["outcome"],
): SavedWorkspaceRevisionV2 => {
  if (result.kind === "captured") return result.revision;
  if (result.kind === "observation-gap") return result.current;
  throw new Error(`capture did not produce a revision: ${result.kind}`);
};

const textOf = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

const WORK_SINK = "__karstWorkSinkV1";

/** The `authoring.workspace-scan.*` counts `run` reports, by suffix. */
const scanWork = async <T>(
  run: () => Promise<T>,
): Promise<{ readonly result: T; readonly counts: Readonly<Record<string, number>> }> => {
  const counts: Record<string, number> = {};
  const global = globalThis as { [WORK_SINK]?: unknown };
  global[WORK_SINK] = {
    count(name: string, amount: number) {
      const prefix = "authoring.workspace-scan.";
      if (name.startsWith(prefix)) {
        const key = name.slice(prefix.length);
        counts[key] = (counts[key] ?? 0) + amount;
      }
    },
    span() {},
    mark() {},
  };
  try {
    return { result: await run(), counts };
  } finally {
    delete global[WORK_SINK];
  }
};

/**
 * The Node port, reporting the files in `aged` with mtime and ctime ten seconds in the past, so
 * they are outside the timestamp ambiguity window while the others stay recent.
 */
const agedFs = (aged: Set<string>): WorkspaceReadFs => ({
  ...nodeWorkspaceReadFs,
  async lstat(path) {
    const stat = await nodeWorkspaceReadFs.lstat(path);
    return aged.has(path)
      ? {
          ...stat,
          mtimeNs: stat.mtimeNs - 10_000_000_000n,
          ctimeNs: stat.ctimeNs - 10_000_000_000n,
        }
      : stat;
  },
});

describe("portable stat-scan workspace snapshotter", () => {
  test("the public factory fixes the Node adapter and ignores a structurally smuggled filesystem port", async () => {
    const root = directory(join(tempDir(), "root"));
    file(join(root, "app.ts"), "export const value = 1;\n");
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
    const poisonedLstat = vi.fn(async () => {
      throw new Error("caller filesystem must not run");
    });
    const options = {
      lease,
      fs: { ...nodeWorkspaceReadFs, lstat: poisonedLstat },
    } as Parameters<typeof createPortableSavedWorkspaceSnapshotterV2>[0];

    const attempt = await createPortableSavedWorkspaceSnapshotterV2(options).captureSavedRevision(
      new AbortController().signal,
    );

    expect(attempt.outcome.kind).toBe("captured");
    expect(poisonedLstat).not.toHaveBeenCalled();
  });

  test("reads a file larger than one read chunk whole", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-read-to-end-"));
    try {
      const path = join(root, "large.ts");
      const bytes = new Uint8Array(200_000).map((_, index) => 97 + (index % 26));
      writeFileSync(path, bytes);
      expect(await nodeWorkspaceReadFs.readFile(path)).toEqual(bytes);
      writeFileSync(path, "");
      expect(await nodeWorkspaceReadFs.readFile(path)).toEqual(new Uint8Array());
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("captures multiple roots in canonical UTF-8-bytewise path order with logical prefixes", async () => {
    const base = tempDir();
    const zRoot = directory(join(base, "z-root"));
    const aRoot = directory(join(base, "a-root"));
    file(join(zRoot, "z.ts"), "export const z = 1;\n");
    file(join(aRoot, "ä.ts"), "export const umlaut = 1;\n");
    file(join(aRoot, "a.tsx"), "export const a = <div />;\n");
    const lease = leaseFor([
      { realPath: zRoot, projectPathPrefix: "z" },
      { realPath: aRoot, projectPathPrefix: "a" },
    ]);

    const result = await capture(lease);

    expect(result.kind).toBe("captured");
    const revision = revisionOf(result);
    expect(revision.sources.map((saved) => saved.canonicalPath)).toEqual([
      "a/a.tsx",
      "a/ä.ts",
      "z/z.ts",
    ]);
    expect(revision.ref).toMatchObject({
      attachmentId: "attachment-a",
      bindingIncarnation: 1,
      generation: 1,
    });
    expect(revision.watchCursors).toEqual([
      {
        adapter: "portable-stat-scan-v2",
        cursor: "portable-stat-scan-v2:1:1",
      },
    ]);
    expect(Object.isFrozen(revision)).toBe(true);
    expect(Object.isFrozen(revision.sources)).toBe(true);
    expect(Object.isFrozen(revision.ref)).toBe(true);
  });

  test("includes only .ts and .tsx regular files while retaining empty and comment-only sources", async () => {
    const root = directory(join(tempDir(), "root"));
    file(join(root, "empty.ts"), "");
    file(join(root, "comment.tsx"), "// comment only\n");
    file(join(root, "ignored.js"), "throw new Error('ignored');\n");
    file(join(root, "ignored.md"), "# ignored\n");

    const revision = revisionOf(
      await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }])),
    );

    expect(revision.sources.map((saved) => [saved.canonicalPath, textOf(saved.bytes)])).toEqual([
      ["comment.tsx", "// comment only\n"],
      ["empty.ts", ""],
    ]);
  });

  test("captures selected global CSS under the same fence as TSX and keeps CSS Modules out", async () => {
    const root = directory(join(tempDir(), "root"));
    file(
      join(root, "App.tsx"),
      'import "./App.css";\nexport default function App() { return <main />;\n}\n',
    );
    file(join(root, "App.css"), ".app { color: red; }\n");
    file(join(root, "unused.css"), ".unused { color: blue; }\n");
    file(join(root, "App.module.css"), ".scoped { color: green; }\n");
    file(join(root, "notes.md"), "# ignored\n");

    const revision = revisionOf(
      await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }])),
    );

    expect(revision.sources.map((saved) => saved.canonicalPath)).toEqual([
      "App.css",
      "App.tsx",
      "unused.css",
    ]);
    expect(textOf(revision.sources.find((saved) => saved.canonicalPath === "App.css")!.bytes)).toBe(
      ".app { color: red; }\n",
    );
  });

  test("retries when selected CSS mutates between the two scans of one observation", async () => {
    const root = directory(join(tempDir(), "root"));
    const moduleText = 'import "./App.css";\nexport default function App() { return <main />;\n}\n';
    const redCss = ".app { color: red; }\n";
    const blueCss = ".app { color: blue; }\n";
    file(join(root, "App.tsx"), moduleText);
    const cssPath = file(join(root, "App.css"), redCss);
    const fs = new ScriptedWorkspaceReadFs([
      {
        operation: "readFile",
        path: cssPath,
        occurrence: 1,
        phase: "after",
        run: () => writeFileSync(cssPath, blueCss),
      },
    ]);
    const attempt = await createPortableSavedWorkspaceSnapshotterV2WithFs({
      lease: leaseFor([{ realPath: root, projectPathPrefix: "" }]),
      fs,
    }).captureSavedRevision(new AbortController().signal);
    const revision = revisionOf(attempt.outcome);

    expect(revision.sources.map((saved) => [saved.canonicalPath, textOf(saved.bytes)])).toEqual([
      ["App.css", blueCss],
      ["App.tsx", moduleText],
    ]);
    expect(fs.count("readFile", cssPath)).toBe(4);
    const measuredBytes = moduleText.length * 4 + redCss.length + blueCss.length * 3;
    expect(attempt.work.filesystem).toMatchObject({
      sourceFilesEnumerated: 8,
      sourceBytesEnumerated: measuredBytes,
      sourceFilesRead: 8,
      sourceBytesRead: measuredBytes,
      sourceFilesHashed: 8,
      sourceBytesHashed: measuredBytes,
    });
  });

  test("retries a same-size guest write when every reported stat field stays fixed", async () => {
    const root = directory(join(tempDir(), "root"));
    const source = file(join(root, "app.ts"), "export const n = 1;\n");
    const before = "export const n = 1;\n";
    const after = "export const n = 2;\n";
    const fixedStats = new Map([
      [root, await nodeWorkspaceReadFs.lstat(root)],
      [source, await nodeWorkspaceReadFs.lstat(source)],
    ]);
    let reads = 0;
    const fs: WorkspaceReadFs = {
      ...nodeWorkspaceReadFs,
      async lstat(path) {
        const stat = fixedStats.get(path);
        if (stat === undefined) throw new Error(`unexpected stat ${path}`);
        return stat;
      },
      async readFile(path) {
        const bytes = await nodeWorkspaceReadFs.readFile(path);
        reads += 1;
        if (reads === 1) writeFileSync(source, after);
        return bytes;
      },
    };
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
    const attempt = await createPortableSavedWorkspaceSnapshotterV2WithFs({
      lease,
      fs,
    }).captureSavedRevision(new AbortController().signal);

    expect(before.length).toBe(after.length);
    expect(reads).toBe(4);
    expect(attempt.work.filesystem.attemptsStarted).toBe(2);
    expect(textOf(revisionOf(attempt.outcome).sources[0]!.bytes)).toBe(after);
    expect(lease.generationCalls).toBe(1);
  });

  test("retries when a selected file is created during enumeration", async () => {
    const root = directory(join(tempDir(), "root"));
    const created = join(root, "created.ts");
    const fs = new ScriptedWorkspaceReadFs([
      {
        operation: "readDirectory",
        path: root,
        occurrence: 1,
        phase: "after",
        run: () => writeFileSync(created, "export const created = true;\n"),
      },
    ]);

    const revision = revisionOf(
      await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }]), fs),
    );

    expect(revision.sources.map((saved) => saved.canonicalPath)).toEqual(["created.ts"]);
    expect(fs.count("readDirectory", root)).toBeGreaterThanOrEqual(4);
  });

  test("retries when a selected file is deleted during read", async () => {
    const root = directory(join(tempDir(), "root"));
    const deleted = file(join(root, "deleted.ts"), "export const deleted = true;\n");
    const fs = new ScriptedWorkspaceReadFs([
      {
        operation: "readFile",
        path: deleted,
        occurrence: 1,
        phase: "after",
        run: () => unlinkSync(deleted),
      },
    ]);

    const revision = revisionOf(
      await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }]), fs),
    );

    expect(revision.sources).toEqual([]);
    expect(fs.count("readDirectory", root)).toBeGreaterThanOrEqual(3);
  });

  test("retries when a selected file is renamed during read", async () => {
    const root = directory(join(tempDir(), "root"));
    const before = file(join(root, "before.ts"), "export const renamed = true;\n");
    const after = join(root, "after.ts");
    const fs = new ScriptedWorkspaceReadFs([
      {
        operation: "readFile",
        path: before,
        occurrence: 1,
        phase: "after",
        run: () => renameSync(before, after),
      },
    ]);

    const revision = revisionOf(
      await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }]), fs),
    );

    expect(revision.sources.map((saved) => saved.canonicalPath)).toEqual(["after.ts"]);
    expect(fs.count("readDirectory", root)).toBeGreaterThanOrEqual(3);
  });

  test("retries on chmod fingerprint change even when bytes are unchanged", async () => {
    const root = directory(join(tempDir(), "root"));
    const changed = file(join(root, "mode.ts"), "export const mode = true;\n");
    chmodSync(changed, 0o644);
    const fs = new ScriptedWorkspaceReadFs([
      {
        operation: "readFile",
        path: changed,
        occurrence: 1,
        phase: "after",
        run: () => chmodSync(changed, 0o600),
      },
    ]);

    const revision = revisionOf(
      await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }]), fs),
    );

    expect(textOf(revision.sources[0]!.bytes)).toBe("export const mode = true;\n");
    expect(fs.count("readDirectory", root)).toBeGreaterThanOrEqual(4);
  });

  test("retries a file-to-directory type change before refusing the stable selected non-file", async () => {
    const root = directory(join(tempDir(), "root"));
    const changed = file(join(root, "type.ts"), "export const type = true;\n");
    const fs = new ScriptedWorkspaceReadFs([
      {
        operation: "readFile",
        path: changed,
        occurrence: 1,
        phase: "after",
        run: () => {
          unlinkSync(changed);
          mkdirSync(changed);
        },
      },
    ]);

    const result = await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }]), fs);

    expect(result).toEqual({ kind: "transient-failure", reason: "file-io" });
    expect(fs.count("readDirectory", root)).toBeGreaterThanOrEqual(4);
  });

  // Entry stats are issued in batches of 64; results past a batch boundary keep their entry order,
  // and a file deleted after enumeration fails its stat and the capture retries.
  test("captures a directory larger than one stat batch, retrying a mid-batch deletion", async () => {
    const root = directory(join(tempDir(), "root"));
    const names = Array.from({ length: 70 }, (_, index) => `m${String(index).padStart(2, "0")}.ts`);
    for (const name of names) file(join(root, name), `export const ${name.slice(0, 3)} = 1;\n`);
    const deleted = join(root, "m66.ts");
    const fs = new ScriptedWorkspaceReadFs([
      {
        operation: "lstat",
        path: deleted,
        occurrence: 1,
        phase: "before",
        run: () => rmSync(deleted),
      },
    ]);

    const revision = revisionOf(
      await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }]), fs),
    );

    expect(revision.sources.map((source) => source.canonicalPath)).toEqual(
      names.filter((name) => name !== "m66.ts"),
    );
    expect(fs.count("readDirectory", root)).toBeGreaterThanOrEqual(2);
  });

  test("detects A to B to A saves from stat fingerprints rather than accepting content alone", async () => {
    const root = directory(join(tempDir(), "root"));
    const changed = file(join(root, "aba.ts"), "export const value = 'A';\n");
    const fs = new ScriptedWorkspaceReadFs([
      {
        operation: "readFile",
        path: changed,
        occurrence: 1,
        phase: "after",
        run: () => writeFileSync(changed, "export const value = 'B';\n"),
      },
      {
        operation: "lstat",
        path: changed,
        occurrence: 2,
        phase: "before",
        run: () => writeFileSync(changed, "export const value = 'A';\n"),
      },
    ]);

    const revision = revisionOf(
      await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }]), fs),
    );

    expect(textOf(revision.sources[0]!.bytes)).toBe("export const value = 'A';\n");
    expect(fs.count("readDirectory", root)).toBeGreaterThanOrEqual(4);
  });

  test("repeated identical captures advance generation without changing content id", async () => {
    const root = directory(join(tempDir(), "root"));
    file(join(root, "same.ts"), "export const same = true;\n");
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2({ lease });

    const first = revisionOf(
      (await snapshotter.captureSavedRevision(new AbortController().signal)).outcome,
    );
    const repeated = await snapshotter.captureSavedRevision(new AbortController().signal);
    const second = revisionOf(repeated.outcome);

    expect([first.ref.generation, second.ref.generation]).toEqual([1, 2]);
    expect(second.ref.contentId).toBe(first.ref.contentId);
    // A capture has no expected scan: it reads the file twice even when an equal capture is retained.
    expect(repeated.work.filesystem).toMatchObject({ attemptsStarted: 1, sourceFilesRead: 2 });
  });

  test("retains old unchanged files while listing every directory and detecting additions and removals", async () => {
    const root = directory(join(tempDir(), "root"));
    const unchanged = file(join(root, "unchanged.ts"), "export const unchanged = 1;\n");
    const changed = file(join(root, "changed.ts"), "export const changed = 1;\n");
    const fs = new ScriptedWorkspaceReadFs();
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2WithFs({ lease, fs });
    // Advance only the observation clock: both files are outside the timestamp ambiguity window.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10_000);
    const first = await snapshotter.captureSavedRevision(new AbortController().signal);
    expect(first.work.filesystem.sourceFilesHashed).toBe(2);
    const repeated = await snapshotter.captureSavedRevision(new AbortController().signal);
    expect(repeated.work.filesystem).toMatchObject({
      directoriesRead: 2,
      sourceFilesRead: 0,
      sourceFilesHashed: 0,
    });
    expect(revisionOf(repeated.outcome).ref.contentId).toBe(
      revisionOf(first.outcome).ref.contentId,
    );
    writeFileSync(changed, "export const changed = 2;\n");
    file(join(root, "added.ts"), "export const added = 1;\n");
    const edited = await snapshotter.captureSavedRevision(new AbortController().signal);
    expect(edited.work.filesystem.sourceFilesHashed).toBe(2);
    expect(fs.count("readFile", unchanged)).toBe(1);
    expect(
      textOf(
        revisionOf(edited.outcome).sources.find((row) => row.canonicalPath === "changed.ts")!.bytes,
      ),
    ).toBe("export const changed = 2;\n");
    unlinkSync(changed);
    const removed = await snapshotter.captureSavedRevision(new AbortController().signal);
    expect(revisionOf(removed.outcome).sources.map((row) => row.canonicalPath)).toEqual([
      "added.ts",
      "unchanged.ts",
    ]);
    expect(removed.work.filesystem.sourceFilesHashed).toBe(0);
  });

  test("compares the bytes of re-read files only, not of files a scan reused", async () => {
    const root = directory(join(tempDir(), "root"));
    const paths = ["a.ts", "b.ts", "c.tsx"].map((name) =>
      file(join(root, name), `export const ${name[0]} = ${"1".repeat(200)};\n`),
    );
    const aged = new Set(paths);
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2WithFs({
      lease: leaseFor([{ realPath: root, projectPathPrefix: "" }]),
      fs: agedFs(aged),
    });
    await snapshotter.captureSavedRevision(new AbortController().signal);
    const edited = paths[1]!;
    const editedText = "export const b = 2;\n";
    writeFileSync(edited, editedText);
    aged.delete(edited);

    const capture = await scanWork(() =>
      snapshotter.captureSavedRevision(new AbortController().signal),
    );
    // The edited file is recent, so both passes read it and compare it; the others are reused.
    expect(capture.counts).toMatchObject({ "bytes-compared": editedText.length, "file-reads": 2 });
    const verification = await scanWork(() =>
      snapshotter.verifyCurrent(revisionOf(capture.result.outcome), new AbortController().signal),
    );
    expect(verification.result.outcome).toEqual({ kind: "current" });
    expect(verification.counts).toMatchObject({
      passes: 1,
      "bytes-compared": editedText.length,
      "file-reads": 1,
    });
  });

  test("a capture canonicalizes only the sources that changed and equals a fresh capture", async () => {
    const root = directory(join(tempDir(), "root"));
    const paths = ["a.ts", "b.ts", "c.tsx"].map((name) =>
      file(join(root, name), `export const ${name[0]} = 1;\n`),
    );
    const aged = new Set(paths);
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2WithFs({
      lease,
      fs: agedFs(aged),
    });
    resetSavedSourceCacheForTests();
    const first = await snapshotter.captureSavedRevision(new AbortController().signal);
    const perFile = {
      sourceUnitsCopied: first.work.canonicalization.sourceUnitsCopied / 3,
      sourceUnitsHashed: first.work.canonicalization.sourceUnitsHashed / 3,
    };
    expect(perFile.sourceUnitsHashed).toBeGreaterThan(0);
    writeFileSync(paths[1]!, "export const b = 22;\n");
    aged.delete(paths[1]!);

    const second = await snapshotter.captureSavedRevision(new AbortController().signal);
    expect(second.work.canonicalization).toMatchObject(perFile);
    const revision = revisionOf(second.outcome);
    const unchanged = revisionOf(first.outcome).sources;
    expect([revision.sources[0], revision.sources[2]]).toEqual([unchanged[0], unchanged[2]]);
    expect(revision.sources[0]).toBe(unchanged[0]);
    const fresh = revisionOf(
      (
        await createPortableSavedWorkspaceSnapshotterV2WithFs({
          lease: leaseFor([{ realPath: root, projectPathPrefix: "" }]),
          fs: nodeWorkspaceReadFs,
        }).captureSavedRevision(new AbortController().signal)
      ).outcome,
    );
    expect(revision.ref.contentId).toBe(fresh.ref.contentId);
    expect(
      revision.sources.map((source) => [
        source.canonicalPath,
        source.contentHash,
        textOf(source.bytes),
      ]),
    ).toEqual(
      fresh.sources.map((source) => [
        source.canonicalPath,
        source.contentHash,
        textOf(source.bytes),
      ]),
    );
  });

  test("a capture lstats each entry once per pass, and a matching verification once", async () => {
    const root = directory(join(tempDir(), "root"));
    const paths = [
      root,
      file(join(root, "a.ts"), "export const a = 1;\n"),
      file(join(root, "notes.md"), "# notes\n"),
      directory(join(root, "lib")),
      file(join(root, "lib/b.ts"), "export const b = 1;\n"),
    ];
    const fs = new ScriptedWorkspaceReadFs();
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2WithFs({
      lease: leaseFor([{ realPath: root, projectPathPrefix: "" }]),
      fs,
    });

    const captured = await scanWork(() =>
      snapshotter.captureSavedRevision(new AbortController().signal),
    );
    expect(paths.map((path) => fs.count("lstat", path))).toEqual([2, 2, 2, 2, 2]);
    expect(captured.counts).toMatchObject({ passes: 2, lstat: 10, readdir: 4 });

    const verified = await scanWork(() =>
      snapshotter.verifyCurrent(revisionOf(captured.result.outcome), new AbortController().signal),
    );
    expect(verified.result.outcome).toEqual({ kind: "current" });
    expect(paths.map((path) => fs.count("lstat", path))).toEqual([3, 3, 3, 3, 3]);
    expect(verified.counts).toMatchObject({ passes: 1, lstat: 5, readdir: 2 });
  });

  test("a write after a file's second-pass observation is the next capture's, not this one's", async () => {
    const root = directory(join(tempDir(), "root"));
    const source = file(join(root, "app.ts"), "export const n = 1;\n");
    const fs = new ScriptedWorkspaceReadFs([
      {
        operation: "readFile",
        path: source,
        occurrence: 2,
        phase: "after",
        run: () => writeFileSync(source, "export const n = 22;\n"),
      },
    ]);
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2WithFs({
      lease: leaseFor([{ realPath: root, projectPathPrefix: "" }]),
      fs,
    });

    // The folder held the first bytes at the boundary between the passes.
    const first = await snapshotter.captureSavedRevision(new AbortController().signal);
    expect(first.work.filesystem.attemptsStarted).toBe(1);
    expect(textOf(revisionOf(first.outcome).sources[0]!.bytes)).toBe("export const n = 1;\n");
    const next = await snapshotter.captureSavedRevision(new AbortController().signal);
    expect(textOf(revisionOf(next.outcome).sources[0]!.bytes)).toBe("export const n = 22;\n");
  });

  test("a write after a file's observation in a verification is the next verification's change", async () => {
    const root = directory(join(tempDir(), "root"));
    const source = file(join(root, "app.ts"), "export const n = 1;\n");
    const fs = new ScriptedWorkspaceReadFs([
      {
        operation: "readFile",
        path: source,
        occurrence: 3,
        phase: "after",
        run: () => writeFileSync(source, "export const n = 22;\n"),
      },
    ]);
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2WithFs({
      lease: leaseFor([{ realPath: root, projectPathPrefix: "" }]),
      fs,
    });
    const captured = revisionOf(
      (await snapshotter.captureSavedRevision(new AbortController().signal)).outcome,
    );

    // The folder equalled the capture when the verification began.
    const during = await snapshotter.verifyCurrent(captured, new AbortController().signal);
    expect(during.outcome).toEqual({ kind: "current" });
    expect(fs.count("readFile", source)).toBe(3);
    const after = await snapshotter.verifyCurrent(captured, new AbortController().signal);
    expect(after.outcome).toEqual({ kind: "changed" });
  });

  test("rehashes recent files on verification even when a same-length write has the same fingerprint", async () => {
    const root = directory(join(tempDir(), "root"));
    const source = file(join(root, "app.ts"), "export const n = 1;\n");
    const original = await nodeWorkspaceReadFs.lstat(source);
    const fs: WorkspaceReadFs = {
      ...nodeWorkspaceReadFs,
      lstat: (path) =>
        path === source ? Promise.resolve(original) : nodeWorkspaceReadFs.lstat(path),
    };
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2WithFs({
      lease: leaseFor([{ realPath: root, projectPathPrefix: "" }]),
      fs,
    });
    const captured = revisionOf(
      (await snapshotter.captureSavedRevision(new AbortController().signal)).outcome,
    );
    writeFileSync(source, "export const n = 2;\n");
    const result = await snapshotter.verifyCurrent(captured, new AbortController().signal);
    expect(result.outcome.kind).toBe("changed");
    expect(result.work.filesystem.sourceFilesHashed).toBe(2);
  });

  test("two snapshotters sharing one lease mint distinct generations", async () => {
    const root = directory(join(tempDir(), "root"));
    file(join(root, "same.ts"), "export const same = true;\n");
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
    const first = createPortableSavedWorkspaceSnapshotterV2({ lease });
    const second = createPortableSavedWorkspaceSnapshotterV2({ lease });

    const results = await Promise.all([
      first.captureSavedRevision(new AbortController().signal),
      second.captureSavedRevision(new AbortController().signal),
    ]);

    expect(results.map((result) => revisionOf(result.outcome).ref.generation).sort()).toEqual([
      1, 2,
    ]);
  });

  test("identical content under a new incarnation has a distinct revision identity", async () => {
    const root = directory(join(tempDir(), "root"));
    file(join(root, "same.ts"), "export const same = true;\n");
    const first = revisionOf(
      await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }], 1)),
    );
    const recovered = await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }], 2));
    const second = revisionOf(recovered);

    expect(recovered).toMatchObject({ kind: "observation-gap", reason: "cursor-lost" });
    expect(second.ref.contentId).toBe(first.ref.contentId);
    expect(second.ref).not.toEqual(first.ref);
  });

  test.each(["file", "directory"] as const)("refuses a symlink %s", async (targetKind) => {
    const root = directory(join(tempDir(), "root"));
    const target =
      targetKind === "file"
        ? file(join(root, "target.ts"), "export const target = true;\n")
        : directory(join(root, "target-directory"));
    symlinkSync(
      target,
      join(root, targetKind === "file" ? "link.ts" : "link"),
      targetKind === "file" ? "file" : "dir",
    );

    const result = await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }]));

    expect(result).toEqual({ kind: "transient-failure", reason: "file-io" });
  });

  test("refuses every special entry, including unsupported extensions", async () => {
    const root = directory(join(tempDir(), "root"));
    const special = file(join(root, "special.bin"), "bytes");
    const fs = new ScriptedWorkspaceReadFs();
    fs.kindOverrides.set(special, "other");

    const result = await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }]), fs);

    expect(result).toEqual({ kind: "transient-failure", reason: "file-io" });
  });

  test("refuses a stable selected extension that is not a regular file", async () => {
    const root = directory(join(tempDir(), "root"));
    directory(join(root, "directory.ts"));

    const result = await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }]));

    expect(result).toEqual({ kind: "transient-failure", reason: "file-io" });
  });

  test("defensively refuses a logical canonical-path collision across roots", async () => {
    const base = tempDir();
    const first = directory(join(base, "first"));
    const second = directory(join(base, "second"));
    file(join(first, "same.ts"), "export const first = true;\n");
    file(join(second, "same.ts"), "export const second = true;\n");

    const result = await capture(
      leaseFor([
        { realPath: first, projectPathPrefix: "src" },
        { realPath: second, projectPathPrefix: "src" },
      ]),
    );

    expect(result).toEqual({ kind: "transient-failure", reason: "file-io" });
  });

  test.each(["enumeration", "read", "the second pass"] as const)(
    "cancels during %s without minting a generation",
    async (boundary) => {
      const root = directory(join(tempDir(), "root"));
      const source = file(join(root, "source.ts"), "export const source = true;\n");
      const controller = new AbortController();
      const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
      const fs = new ScriptedWorkspaceReadFs([
        {
          operation:
            boundary === "read"
              ? "readFile"
              : boundary === "the second pass"
                ? "lstat"
                : "readDirectory",
          path: boundary === "read" ? source : root,
          occurrence: boundary === "the second pass" ? 2 : 1,
          phase: "after",
          run: () => controller.abort(),
        },
      ]);

      const result = await capture(lease, fs, undefined, controller.signal);

      expect(result).toEqual({ kind: "cancelled" });
      expect(lease.generationCalls).toBe(0);
      if (boundary === "the second pass") {
        expect(fs.count("lstat", root)).toBe(2);
        expect(fs.count("readDirectory", root)).toBe(1);
      }
    },
  );

  test("cancels while the public source hash promise is pending", async () => {
    const root = directory(join(tempDir(), "root"));
    file(join(root, "source.ts"), "export const source = true;\n");
    const entered = deferred();
    const release = deferred();
    hashControl.sourceGate = { entered: entered.resolve, release: release.promise };
    const controller = new AbortController();
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
    const pending = capture(lease, nodeWorkspaceReadFs, undefined, controller.signal);

    await entered.promise;
    controller.abort();
    release.resolve();

    expect(await pending).toEqual({ kind: "cancelled" });
    expect(lease.generationCalls).toBe(0);
  });

  test("maps typed lease revocation before generation mint to cancellation", async () => {
    const root = directory(join(tempDir(), "root"));
    file(join(root, "source.ts"), "export const source = true;\n");
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
    const fs = new ScriptedWorkspaceReadFs([
      {
        operation: "readDirectory",
        path: root,
        occurrence: 1,
        phase: "after",
        run: () => void lease.release(),
      },
    ]);

    expect(await capture(lease, fs)).toEqual({ kind: "cancelled" });
  });

  test("retains an arbitrary generation allocator defect as a held diagnostic", async () => {
    const root = directory(join(tempDir(), "root"));
    file(join(root, "source.ts"), "export const source = true;\n");
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
    lease.nextGeneration = () => {
      throw new Error("allocator defect");
    };

    expect(await capture(lease)).toEqual({
      kind: "held",
      diagnostics: [expect.objectContaining({ message: "allocator defect" })],
    });
  });

  test("maps filesystem exceptions to transient file-io", async () => {
    const root = directory(join(tempDir(), "root"));
    const source = file(join(root, "source.ts"), "export const source = true;\n");
    const fs = new ScriptedWorkspaceReadFs([
      {
        operation: "readFile",
        path: source,
        occurrence: 1,
        phase: "before",
        run: () => {
          throw new Error("injected read failure");
        },
      },
    ]);

    expect(await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }]), fs)).toEqual({
      kind: "transient-failure",
      reason: "file-io",
    });
  });

  test("returns unstable-snapshot after bounded retries without burning a generation", async () => {
    const root = directory(join(tempDir(), "root"));
    const source = file(join(root, "source.ts"), "A");
    let next = "B";
    const fs = new ScriptedWorkspaceReadFs([
      {
        operation: "readFile",
        path: source,
        occurrence: "every",
        phase: "after",
        run: () => {
          writeFileSync(source, next);
          next = next === "A" ? "B" : "A";
        },
      },
    ]);
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);

    expect(await capture(lease, fs, 2)).toEqual({
      kind: "transient-failure",
      reason: "unstable-snapshot",
    });
    expect(lease.generationCalls).toBe(0);
  });

  test("owns one lease selected at construction when an options getter flips after stable scans", async () => {
    const base = tempDir();
    const firstRoot = directory(join(base, "first"));
    const secondRoot = directory(join(base, "second"));
    const firstSource = file(join(firstRoot, "from-first.ts"), "export const fromFirst = true;\n");
    file(join(secondRoot, "from-second.ts"), "export const fromSecond = true;\n");
    const firstLease = leaseFor(
      [{ realPath: firstRoot, projectPathPrefix: "first" }],
      1,
      "attachment-first",
    );
    const secondLease = leaseFor(
      [{ realPath: secondRoot, projectPathPrefix: "second" }],
      9,
      "attachment-second",
    );
    let selectedLease: WorkspaceLease = firstLease;
    let leaseReads = 0;
    const fs = new ScriptedWorkspaceReadFs([
      {
        operation: "lstat",
        path: firstSource,
        occurrence: 4,
        phase: "after",
        run: () => {
          selectedLease = secondLease;
        },
      },
    ]);
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2WithFs({
      get lease(): WorkspaceLease {
        leaseReads += 1;
        return selectedLease;
      },
      fs,
      maxAttempts: 1,
    });

    const result = await snapshotter.captureSavedRevision(new AbortController().signal);
    const revision = revisionOf(result.outcome);

    expect(revision.ref).toMatchObject({
      attachmentId: "attachment-first",
      bindingIncarnation: 1,
      generation: 1,
    });
    expect(result.outcome.kind).toBe("captured");
    expect(revision.sources.map((saved) => saved.canonicalPath)).toEqual(["first/from-first.ts"]);
    expect(leaseReads).toBe(1);
    expect(firstLease.generationCalls).toBe(1);
    expect(secondLease.generationCalls).toBe(0);
  });

  test("reads a hostile options lease getter synchronously at construction", () => {
    const sentinel = new Error("hostile lease getter");

    expect(() =>
      createPortableSavedWorkspaceSnapshotterV2({
        get lease(): WorkspaceLease {
          throw sentinel;
        },
      }),
    ).toThrow(sentinel);
  });

  test("only the first lease-wide recovered-incarnation generation reports cursor-lost", async () => {
    const root = directory(join(tempDir(), "root"));
    file(join(root, "source.ts"), "export const source = true;\n");
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }], 2);
    const firstSnapshotter = createPortableSavedWorkspaceSnapshotterV2({ lease });
    const secondSnapshotter = createPortableSavedWorkspaceSnapshotterV2({ lease });

    const first = await firstSnapshotter.captureSavedRevision(new AbortController().signal);
    const second = await secondSnapshotter.captureSavedRevision(new AbortController().signal);

    expect(first.outcome).toMatchObject({
      kind: "observation-gap",
      reason: "cursor-lost",
      current: { ref: { bindingIncarnation: 2, generation: 1 } },
    });
    expect(second.outcome).toMatchObject({
      kind: "captured",
      revision: { ref: { bindingIncarnation: 2, generation: 2 } },
    });
  });

  test("saved bytes and script snapshots stay owned when exposed and ingress buffers mutate", async () => {
    const root = directory(join(tempDir(), "root"));
    const sourceText = "export const owned = true;\n";
    file(join(root, "owned.ts"), sourceText);
    const fs = new ScriptedWorkspaceReadFs();
    const revision = revisionOf(
      await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }]), fs),
    );
    const saved = revision.sources[0]!;
    const originalHash = saved.contentHash;

    for (const ingress of fs.returnedReadBuffers) ingress.fill(0);
    const exposed = saved.bytes;
    exposed.fill(0);

    expect(textOf(saved.bytes)).toBe(sourceText);
    expect(saved.contentHash).toBe(originalHash);
    expect(saved.scriptSnapshot.getText(0, saved.scriptSnapshot.getLength())).toBe(sourceText);
    expect(Object.isFrozen(saved)).toBe(true);
  });

  test("refuses malicious directory entry names that could escape a root", async () => {
    const root = directory(join(tempDir(), "root"));
    const fs = new ScriptedWorkspaceReadFs();
    fs.directoryEntryOverrides.set(root, ["../escape.ts"]);

    expect(await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }]), fs)).toEqual({
      kind: "transient-failure",
      reason: "file-io",
    });
  });

  test("refuses a non-string directory entry from a hostile runtime port", async () => {
    const root = directory(join(tempDir(), "root"));
    const fs = new ScriptedWorkspaceReadFs();
    fs.directoryEntryOverrides.set(root, [42] as unknown as readonly string[]);

    expect(await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }]), fs)).toEqual({
      kind: "transient-failure",
      reason: "file-io",
    });
  });

  test("refuses a non-array directory carrier without minting a generation", async () => {
    const root = directory(join(tempDir(), "root"));
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
    const fs: WorkspaceReadFs = {
      ...nodeWorkspaceReadFs,
      async readDirectory() {
        return { 0: "source.ts", length: 1 } as unknown as readonly string[];
      },
    };

    expect(await capture(lease, fs)).toEqual({
      kind: "transient-failure",
      reason: "file-io",
    });
    expect(lease.generationCalls).toBe(0);
  });

  test.each([
    ["non-record", null],
    [
      "unknown kind",
      {
        kind: "socket",
        dev: 1n,
        ino: 2n,
        size: 3n,
        mtimeNs: 4n,
        ctimeNs: 5n,
        mode: 6n,
      },
    ],
    [
      "non-bigint field",
      {
        kind: "directory",
        dev: 1,
        ino: 2n,
        size: 3n,
        mtimeNs: 4n,
        ctimeNs: 5n,
        mode: 6n,
      },
    ],
  ] as const)(
    "refuses a %s stat carrier without minting a generation",
    async (_label, hostileStat) => {
      const root = directory(join(tempDir(), "root"));
      const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
      const fs: WorkspaceReadFs = {
        ...nodeWorkspaceReadFs,
        async lstat() {
          return hostileStat as unknown as WorkspaceFileStat;
        },
      };

      expect(await capture(lease, fs)).toEqual({
        kind: "transient-failure",
        reason: "file-io",
      });
      expect(lease.generationCalls).toBe(0);
    },
  );

  test("refuses a non-Uint8Array byte carrier without minting a generation", async () => {
    const root = directory(join(tempDir(), "root"));
    file(join(root, "source.ts"), "export const source = true;\n");
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
    const fs: WorkspaceReadFs = {
      ...nodeWorkspaceReadFs,
      async readFile() {
        return { 0: 65, length: 1 } as unknown as Uint8Array;
      },
    };

    expect(await capture(lease, fs)).toEqual({
      kind: "transient-failure",
      reason: "file-io",
    });
    expect(lease.generationCalls).toBe(0);
  });

  test("refuses a DataView with a spoofed Uint8Array tag without minting a generation", async () => {
    const root = directory(join(tempDir(), "root"));
    file(join(root, "source.ts"), "export const source = true;\n");
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
    const hostileBytes = new DataView(new ArrayBuffer(1));
    Object.defineProperty(hostileBytes, Symbol.toStringTag, { value: "Uint8Array" });
    const fs: WorkspaceReadFs = {
      ...nodeWorkspaceReadFs,
      async readFile() {
        return hostileBytes as unknown as Uint8Array;
      },
    };

    expect(await capture(lease, fs)).toEqual({
      kind: "transient-failure",
      reason: "file-io",
    });
    expect(lease.generationCalls).toBe(0);
  });

  test("snapshots valid directory, stat, and byte carriers before later port mutation", async () => {
    const root = directory(join(tempDir(), "root"));
    const source = file(join(root, "source.ts"), "export const source = true;\n");
    const entries = ["source.ts"];
    type MutableStat = {
      -readonly [Key in keyof WorkspaceFileStat]: WorkspaceFileStat[Key];
    };
    const rootStat = { ...(await nodeWorkspaceReadFs.lstat(root)) } as MutableStat;
    const sourceStat = { ...(await nodeWorkspaceReadFs.lstat(source)) } as MutableStat;
    const sourceBytes = await nodeWorkspaceReadFs.readFile(source);
    const originalBytes = new Uint8Array(sourceBytes);
    const counts = new Map<string, number>();
    const fs: WorkspaceReadFs = {
      realpath: nodeWorkspaceReadFs.realpath,
      async readDirectory() {
        sourceStat.kind = "other";
        rootStat.kind = "other";
        entries[0] = "source.ts";
        return entries;
      },
      async lstat(path) {
        const occurrence = (counts.get(path) ?? 0) + 1;
        counts.set(path, occurrence);
        if (path === root) {
          rootStat.kind = "directory";
          return rootStat;
        }
        sourceStat.kind = "regular";
        if (occurrence % 2 === 1) entries[0] = "mutated.ts";
        else sourceBytes.fill(0);
        return sourceStat;
      },
      async readFile() {
        sourceStat.kind = "other";
        sourceBytes.set(originalBytes);
        return sourceBytes;
      },
    };

    const result = await capture(leaseFor([{ realPath: root, projectPathPrefix: "" }]), fs);

    expect(revisionOf(result).sources.map((saved) => saved.canonicalPath)).toEqual(["source.ts"]);
    expect(textOf(revisionOf(result).sources[0]!.bytes)).toBe("export const source = true;\n");
  });

  test("refuses an oversized root collection before filesystem observation", async () => {
    const root = Object.freeze({ realPath: "/unused", projectPathPrefix: "" });
    const roots = Object.freeze(new Array<CanonicalManagedWorkspaceRoot>(100_001).fill(root));
    let generationCalls = 0;
    const lease: WorkspaceLease = {
      attachmentId: "attachment-a",
      bindingIncarnation: 1,
      roots,
      token: "token:attachment-a:1",
      nextGeneration() {
        generationCalls += 1;
        return generationCalls;
      },
      async release() {},
    };
    const lstat = vi.fn(nodeWorkspaceReadFs.lstat);

    expect(await capture(lease, { ...nodeWorkspaceReadFs, lstat })).toEqual({
      kind: "transient-failure",
      reason: "file-io",
    });
    expect(lstat).not.toHaveBeenCalled();
    expect(generationCalls).toBe(0);
  });

  test("refuses an oversized directory collection before iterating or copying it", async () => {
    const root = directory(join(tempDir(), "root"));
    const sparseEntries: string[] = [];
    sparseEntries.length = 100_000;
    const entries = new Proxy(sparseEntries, {
      get(target, property, receiver) {
        if (property === Symbol.iterator) {
          throw new Error("oversized directory carrier was iterated");
        }
        return Reflect.get(target, property, receiver);
      },
    });
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
    const fs: WorkspaceReadFs = {
      ...nodeWorkspaceReadFs,
      async readDirectory() {
        return entries;
      },
    };

    expect(await capture(lease, fs)).toEqual({
      kind: "transient-failure",
      reason: "file-io",
    });
    expect(lease.generationCalls).toBe(0);
  });

  test("captures every asset type under public/ and only style-reachable ones under src/", async () => {
    const root = directory(join(tempDir(), "root"));
    file(join(root, "src/app.ts"), "export const app = true;\n");
    file(join(root, "src/data.json"), '{"ignored":true}');
    file(join(root, "public/data.json"), '{"a":1}');
    writeFileSync(join(root, "public/engine.ogg"), Uint8Array.of(0x4f, 0x67, 0x67, 0x53, 0, 2));
    const lease = leaseFor([
      { realPath: join(root, "src"), projectPathPrefix: "src" },
      { realPath: join(root, "public"), projectPathPrefix: "public" },
    ]);
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2WithFs({
      lease,
      fs: nodeWorkspaceReadFs,
    });

    const attempt = await snapshotter.captureSavedRevision(new AbortController().signal);

    if (attempt.outcome.kind !== "captured") throw new Error(JSON.stringify(attempt.outcome));
    expect(attempt.outcome.revision.assets.map((asset) => [asset.path, asset.mimeType])).toEqual([
      ["public/data.json", "application/json"],
      ["public/engine.ogg", "audio/ogg"],
    ]);
  });

  test("captures no .DS_Store, so one Finder writes into src/ or public/ changes no content", async () => {
    const root = directory(join(tempDir(), "root"));
    file(join(root, "src/app.ts"), "export const app = true;\n");
    file(join(root, "public/data.json"), '{"a":1}');
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2WithFs({
      lease: leaseFor([
        { realPath: join(root, "src"), projectPathPrefix: "src" },
        { realPath: join(root, "public"), projectPathPrefix: "public" },
      ]),
      fs: nodeWorkspaceReadFs,
    });
    const captured = async () =>
      revisionOf((await snapshotter.captureSavedRevision(new AbortController().signal)).outcome);
    const before = await captured();
    for (const path of ["src/.DS_Store", "src/routes/.DS_Store", "public/.DS_Store"])
      file(join(root, path), "Bud1\0finder");

    const after = await captured();

    expect(after.ref.contentId).toBe(before.ref.contentId);
    expect(after.sources.map((saved) => saved.canonicalPath)).toEqual(["src/app.ts"]);
    expect(after.assets.map((asset) => asset.path)).toEqual(["public/data.json"]);
  });

  test("holds capture on an asset one byte over the per-file limit, naming it", async () => {
    const root = directory(join(tempDir(), "root"));
    const { fileBytes } = PROJECT_ASSET_LIMITS_V2;
    directory(join(root, "public"));
    writeFileSync(join(root, "public/big.txt"), new Uint8Array(fileBytes + 1).fill(0x61));
    const lease = leaseFor([{ realPath: join(root, "public"), projectPathPrefix: "public" }]);
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2WithFs({
      lease,
      fs: nodeWorkspaceReadFs,
    });

    const attempt = await snapshotter.captureSavedRevision(new AbortController().signal);

    expect(attempt.outcome).toMatchObject({
      kind: "held",
      diagnostics: [
        expect.objectContaining({
          message: `public/big.txt: ${fileBytes + 1} bytes exceed the ${fileBytes}-byte limit for one asset`,
        }),
      ],
    });
  });

  test("captures final source and asset populations with separate physical and canonical work", async () => {
    const root = directory(join(tempDir(), "root"));
    const sourcePath = file(join(root, "src/app.ts"), "export const app = true;\n");
    const png = Uint8Array.of(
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
    directory(join(root, "public"));
    writeFileSync(join(root, "public/logo.png"), png);
    file(join(root, "public/ignored.bmp"), "BM");
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "project" }]);
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2WithFs({
      lease,
      fs: nodeWorkspaceReadFs,
    });

    const attempt = await snapshotter.captureSavedRevision(new AbortController().signal);

    if (attempt.outcome.kind === "held") throw attempt.outcome.diagnostics[0];
    expect(attempt.outcome.kind).toBe("captured");
    if (attempt.outcome.kind !== "captured") throw new Error("expected final capture");
    expect(attempt.outcome.revision.sources.map((source) => source.canonicalPath)).toEqual([
      "project/src/app.ts",
    ]);
    expect(attempt.outcome.revision.assets.map((asset) => [asset.path, asset.mimeType])).toEqual([
      ["project/public/logo.png", "image/png"],
    ]);
    expect(attempt.work.filesystem).toMatchObject({
      attemptsStarted: 1,
      sourceFilesRead: 2,
      sourceFilesHashed: 2,
      assetFilesRead: 2,
      assetFilesHashed: 2,
    });
    expect(attempt.work.canonicalization).toMatchObject({
      sourceUnitsEnumerated: 1,
      assetUnitsEnumerated: 1,
      rootSourceUnitsRead: 2,
      rootAssetUnitsRead: 2,
      rootHashes: 2,
    });
    expect(Object.isFrozen(attempt.work.filesystem)).toBe(true);
    expect(Object.isFrozen(attempt.work.canonicalization)).toBe(true);
    const exposed = attempt.outcome.revision.assets[0]!.bytes;
    exposed.fill(0);
    expect(attempt.outcome.revision.assets[0]!.bytes[0]).toBe(0x89);

    const verified = await snapshotter.verifyCurrent(
      attempt.outcome.revision,
      new AbortController().signal,
    );
    expect(verified.outcome).toEqual({ kind: "current" });
    // One scan equal to the expected capture is the answer; each file is read once.
    expect(verified.work.filesystem).toMatchObject({
      attemptsStarted: 1,
      sourceFilesRead: 1,
      assetFilesRead: 1,
    });
    expect(lease.generationCalls).toBe(1);

    writeFileSync(sourcePath, "export const app = true;\n");
    utimesSync(sourcePath, new Date("2030-01-01T00:00:00Z"), new Date("2030-01-01T00:00:00Z"));
    const changed = await snapshotter.verifyCurrent(
      attempt.outcome.revision,
      new AbortController().signal,
    );
    expect(changed.outcome).toEqual({ kind: "changed" });
    // A scan that differs from the expected capture is confirmed by a second scan, as a capture is.
    expect(changed.work.filesystem).toMatchObject({
      attemptsStarted: 1,
      sourceFilesRead: 2,
      assetFilesRead: 2,
    });
    expect(lease.generationCalls).toBe(1);
  });

  test("retains partial final capture work when an asset signature contradicts its suffix", async () => {
    const root = directory(join(tempDir(), "root"));
    directory(join(root, "public"));
    writeFileSync(
      join(root, "public/disguised.jpg"),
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
    const lease = leaseFor([{ realPath: root, projectPathPrefix: "" }]);
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2WithFs({
      lease,
      fs: nodeWorkspaceReadFs,
    });

    const attempt = await snapshotter.captureSavedRevision(new AbortController().signal);

    expect(attempt.outcome.kind).toBe("held");
    expect(attempt.work.filesystem).toMatchObject({
      attemptsStarted: 1,
      assetFilesEnumerated: 1,
      assetFilesRead: 1,
      assetFilesHashed: 0,
    });
    expect(lease.generationCalls).toBe(0);
  });
});
