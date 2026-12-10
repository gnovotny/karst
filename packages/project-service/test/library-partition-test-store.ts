/**
 * The test runtime's library partitions, kept on disk across starts and runs. The project-service
 * runtime fixture ships no partition, so without this every start compiled one (3.5-4.4 s, 7.7-9.8 s
 * with the fixture's Helm before it was split as the release splits it). A start loads this module
 * through its runtime authority's `libraryPartitionStore` (`libraryPartitionStoreV1`), takes its
 * candidate as a dependency change takes its predecessor's partition, only while every answer the
 * compile read (file digests, stats, real paths, listings, rejections) is the same, and gives it
 * what it compiles otherwise.
 *
 * An entry is one compile: its encoded partition (`.bin`) and its record (`.json`): the compile's
 * answers with the project root written as `<root>`, so a tree installed the same way under another
 * root reuses it, and the compiler key. A compile that read or answered a path outside its root, or
 * whose partition names the root, is not kept (`rootedOnly`). The compiler key covers what the
 * answers do not: the source of the workspace packages the compile runs (`@karst/client-compiler`
 * and its workspace dependencies), `library-partition-store.ts` and this module, the lockfile,
 * which pins Rolldown, esbuild and Babel, and the Node version. `library-partition-test-store.test.ts`
 * compares stored and cold partitions.
 */
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  decodeLibraryPartition,
  encodeLibraryPartition,
} from "@karst/client-compiler/library-partition";
import { diskFileStore } from "@karst/dependencies/files-node";

import {
  answersUnchanged,
  type CompiledLibraryPartitionV1,
  type LibraryPartitionStoreV1,
} from "../src/library-partition-store.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
/** The store the test runtime's starts use. */
export const LIBRARY_PARTITION_TEST_STORE = join(
  REPO_ROOT,
  ".karst/test-fixtures/library-partitions",
);
const SCHEMA = "karst.test-library-partition.v1";
const ROOT = "<root>";
/** Entries untouched this long are removed; a reuse touches its entry. */
const STALE_MS = 24 * 60 * 60 * 1000;
/** Beyond this many entries the least recently used go, once untouched for `IDLE_MS`. */
const MAX_ENTRIES = 24;
const IDLE_MS = 10 * 60 * 1000;
/** The workspace packages whose code compiles the partition, with their workspace dependencies. */
const COMPILER_PACKAGES = ["@karst/client-compiler", "@karst/dependencies", "@karst/crypto"];
/** Its source rule (`isSourceInput`): a package's tests are not the compiler. */
const SOURCE_RUNTIME_MODULE = join(REPO_ROOT, "packages/karst/scripts/prepare-source-runtime.mjs");
const COMPILER_FILES = [
  "packages/project-service/src/library-partition-store.ts",
  "packages/project-service/test/library-partition-test-store.ts",
  "pnpm-lock.yaml",
];

type Library = Readonly<{ url: string; hash: string }>;
interface StoredRecord {
  readonly schema: string;
  readonly compilerKey: string;
  readonly library: Library;
  /** `op\0path` and answer pairs, with the project root written as `<root>`. */
  readonly reads: readonly (readonly [string, string])[];
}

/** The workspace package directories `COMPILER_PACKAGES` reach through `workspace:` dependencies. */
function compilerPackageDirectories(): readonly string[] {
  const byName = new Map<string, { directory: string; dependencies: Record<string, string> }>();
  for (const directory of readdirSync(join(REPO_ROOT, "packages"))) {
    let manifest: {
      name?: string;
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    try {
      manifest = JSON.parse(
        readFileSync(join(REPO_ROOT, "packages", directory, "package.json"), "utf8"),
      );
    } catch {
      continue;
    }
    if (manifest.name !== undefined)
      byName.set(manifest.name, {
        directory: `packages/${directory}`,
        dependencies: { ...manifest.dependencies, ...manifest.peerDependencies },
      });
  }
  const reached = new Set<string>();
  const pending = [...COMPILER_PACKAGES];
  while (pending.length > 0) {
    const name = pending.pop()!;
    const row = byName.get(name);
    if (row === undefined || reached.has(row.directory)) continue;
    reached.add(row.directory);
    for (const [dependency, range] of Object.entries(row.dependencies)) {
      if (!range.startsWith("workspace:")) continue;
      // `solid-js: workspace:@karst/solid-kernel@*` names the package it aliases.
      const alias = /^workspace:(@?[^@]+)@/u.exec(range)?.[1];
      pending.push(alias ?? dependency);
    }
  }
  return [...reached].sort();
}

/**
 * The repository files the compiler key hashes: the source of `COMPILER_PACKAGES` and their
 * workspace dependencies, and `COMPILER_FILES`.
 */
export async function libraryPartitionCompilerFiles(): Promise<readonly string[]> {
  const { isSourceInput } = (await import(SOURCE_RUNTIME_MODULE)) as {
    isSourceInput(path: string): boolean;
  };
  const paths = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...compilerPackageDirectories(),
    ],
    { cwd: REPO_ROOT, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 },
  )
    .toString("utf8")
    .split("\0")
    .filter((path) => path !== "" && isSourceInput(path));
  return [...new Set([...paths, ...COMPILER_FILES])].sort();
}

/**
 * The compiler's key: a digest of the code that compiles the partition, read once per thread, or
 * `undefined` when a hashed file changed after the thread started. The thread loaded the compiler
 * after it started, so it may run older code than the checkout holds, and the store neither
 * offers nor keeps a partition for it.
 */
export function libraryPartitionCompilerKey(): Promise<string | undefined> {
  return (compilerKey ??= (async () => {
    const hash = createHash("sha256").update(`${SCHEMA}\0${process.version}\n`);
    for (const path of await libraryPartitionCompilerFiles()) {
      let bytes: Buffer;
      try {
        if (statSync(join(REPO_ROOT, path)).mtimeMs > performance.timeOrigin) return undefined;
        bytes = readFileSync(join(REPO_ROOT, path));
      } catch {
        // A tracked file deleted in the working tree.
        continue;
      }
      hash.update(path).update("\0").update(bytes).update("\0");
    }
    return `sha256:${hash.digest("hex")}`;
  })());
}
let compilerKey: Promise<string | undefined> | undefined;

/** `text` with each occurrence of the path `root` (a whole path segment) written as `<root>`. */
function rootless(text: string, root: string): string {
  return text.replace(rootPattern(root), ROOT);
}
const rootPattern = (root: string) =>
  new RegExp(`${root.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?=[/'"]|$)`, "gu");
const rooted = (text: string, root: string): string => text.replaceAll(ROOT, root);

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
/** An entry's file name prefix: its compiler key and base library. */
const entryTag = (key: string, library: Library) =>
  digest(`${key}\0${library.url}\0${library.hash}`).slice(0, 16);

let pruned = false;
/** The store this thread's starts use; a test sets its own and clears it. */
let startStore = LIBRARY_PARTITION_TEST_STORE;
export function useLibraryPartitionTestStore(directory = LIBRARY_PARTITION_TEST_STORE): void {
  startStore = directory;
}

/** Remove entries untouched for `STALE_MS`, and the least recently used beyond `MAX_ENTRIES`. */
async function prune(directory: string): Promise<void> {
  const now = Date.now();
  const names = readdirSync(directory);
  const entries: { name: string; touched: number }[] = [];
  for (const name of names) {
    const path = join(directory, name);
    try {
      const touched = (await stat(path)).mtimeMs;
      if (name.endsWith(".json")) entries.push({ name: name.slice(0, -".json".length), touched });
      // An abandoned temporary file, or a partition whose record went.
      else if (
        now - touched > 60 * 60 * 1000 &&
        !(name.endsWith(".bin") && names.includes(`${name.slice(0, -".bin".length)}.json`))
      )
        await rm(path, { force: true });
    } catch {
      // Another process removed it first.
    }
  }
  entries.sort((left, right) => right.touched - left.touched);
  for (const [index, entry] of entries.entries()) {
    const age = now - entry.touched;
    if (age < STALE_MS && (index < MAX_ENTRIES || age < IDLE_MS)) continue;
    // The record first: a reader lists records, so it never meets a record without its partition.
    await rm(join(directory, `${entry.name}.json`), { force: true });
    await rm(join(directory, `${entry.name}.bin`), { force: true });
  }
}

/** Write `bytes` to `path` through a rename, so a reader sees the old file or the whole new one. */
async function writeAtomically(path: string, bytes: Uint8Array | string): Promise<void> {
  const staging = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(staging, bytes);
    await rename(staging, path);
  } finally {
    await rm(staging, { force: true });
  }
}

/**
 * Whether the compile's record holds no path outside `root`: its reads and the real paths it was
 * answered all lie under the root, and the partition does not name the root. A resolution that
 * missed in the tree asks every ancestor `node_modules` up to `/`; another root has other
 * ancestors, so such a compile stays the tree's own. A refusal names paths relative to the root.
 */
function rootedOnly(compiled: CompiledLibraryPartitionV1, bytes: Uint8Array): boolean {
  const under = (path: string) => path === compiled.root || path.startsWith(`${compiled.root}/`);
  for (const [read, answer] of compiled.reads!) {
    if (!under(read.slice(read.indexOf("\0") + 1))) return false;
    if (answer.startsWith("=") && !under(answer.slice(1))) return false;
  }
  return !Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(compiled.root);
}

/**
 * A partition store in `directory`. Its candidate for a tree is the newest entry whose stats, real
 * paths and listings the tree gives again under its own root (they read no file, and another
 * fixture tree mostly differs there already), and among several, whose file digests the tree gives
 * again where those entries' digests differ. The start then checks every answer. `compilerKey`
 * is the warm = cold test's seam for another compiler.
 */
export function libraryPartitionTestStore(
  options: Readonly<{ directory: string; compilerKey?: string }>,
): LibraryPartitionStoreV1 {
  const { directory } = options;
  const key = async () => options.compilerKey ?? (await libraryPartitionCompilerKey());
  return Object.freeze({
    async candidate(root: string, library: Library) {
      const compiler = await key();
      if (compiler === undefined) return undefined;
      await mkdir(directory, { recursive: true });
      if (!pruned && directory === LIBRARY_PARTITION_TEST_STORE) {
        pruned = true;
        await prune(directory);
      }
      const tag = entryTag(compiler, library);
      const candidates: { name: string; touched: number }[] = [];
      for (const name of readdirSync(directory)) {
        if (!name.startsWith(`${tag}-`) || !name.endsWith(".json")) continue;
        try {
          candidates.push({ name, touched: (await stat(join(directory, name))).mtimeMs });
        } catch {
          // Pruned by another process.
        }
      }
      candidates.sort((left, right) => right.touched - left.touched);
      const files = diskFileStore();
      const matching: { recordPath: string; reads: Map<string, string> }[] = [];
      for (const { name } of candidates) {
        const recordPath = join(directory, name);
        try {
          const record = JSON.parse(await readFile(recordPath, "utf8")) as StoredRecord;
          if (
            record.schema !== SCHEMA ||
            record.compilerKey !== compiler ||
            record.library.url !== library.url ||
            record.library.hash !== library.hash
          )
            continue;
          const reads = new Map(
            record.reads.map(([read, answer]) => [rooted(read, root), rooted(answer, root)]),
          );
          const shallow = new Map([...reads].filter(([read]) => !read.startsWith("readFile\0")));
          if (await answersUnchanged(files, root, shallow)) matching.push({ recordPath, reads });
        } catch (error) {
          // Pruned by another process while read.
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw error;
        }
      }
      // Entries alike in shape differ in file contents: read only the files whose digests differ
      // among them, or that some of them did not read.
      const digests = new Map<string, string[]>();
      for (const { reads } of matching)
        for (const [read, answer] of reads)
          if (read.startsWith("readFile\0"))
            digests.set(read, [...(digests.get(read) ?? []), answer]);
      const differ = (read: string) => {
        const answers = digests.get(read);
        return (
          answers !== undefined && (answers.length < matching.length || new Set(answers).size > 1)
        );
      };
      for (const { recordPath, reads } of matching) {
        const differing = new Map([...reads].filter(([read]) => differ(read)));
        if (matching.length > 1 && !(await answersUnchanged(files, root, differing))) continue;
        try {
          const bytes = await readFile(`${recordPath.slice(0, -".json".length)}.bin`);
          const now = new Date();
          await utimes(recordPath, now, now);
          return Object.freeze({
            partition: decodeLibraryPartition(bytes),
            root,
            library: Object.freeze({ url: library.url, hash: library.hash }),
            reads,
          });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw error;
        }
      }
      return undefined;
    },
    async keep(compiled: CompiledLibraryPartitionV1) {
      const compiler = await key();
      const bytes = encodeLibraryPartition(compiled.partition);
      if (compiler === undefined || !rootedOnly(compiled, bytes)) return;
      const reads = [...compiled.reads!]
        .map(
          ([read, answer]) =>
            [rootless(read, compiled.root), rootless(answer, compiled.root)] as const,
        )
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
      const record: StoredRecord = {
        schema: SCHEMA,
        compilerKey: compiler,
        library: { url: compiled.library.url, hash: compiled.library.hash },
        reads,
      };
      const text = JSON.stringify(record);
      const name = `${entryTag(compiler, compiled.library)}-${digest(text).slice(0, 24)}`;
      await mkdir(directory, { recursive: true });
      // The partition first: a record names a complete entry.
      await writeAtomically(join(directory, `${name}.bin`), bytes);
      await writeAtomically(join(directory, `${name}.json`), text);
    },
  });
}

/** The store the test runtime's starts use (`libraryPartitionStore`), in this thread's directory. */
export const libraryPartitionStore: LibraryPartitionStoreV1 = Object.freeze({
  candidate: (root: string, library: Library) =>
    libraryPartitionTestStore({ directory: startStore }).candidate(root, library),
  keep: (compiled: CompiledLibraryPartitionV1) =>
    libraryPartitionTestStore({ directory: startStore }).keep(compiled),
});
