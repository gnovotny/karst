import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { canonicalBytewiseCompare } from "@karst/crypto";
import {
  ACCEPTED_DEPENDENCY_FILE_LIMITS_V1,
  type CompleteCanonicalProjectSourceV1,
  type ProjectDependencyFileV1,
  projectSourceContentId,
  type ProjectSourceContentId,
} from "@karst/atlas";
import { VENDOR_DIRECTORY } from "@karst/dependencies/vendor";
import { errorDetail } from "@karst/authoring-surface/project-diagnostic";
import { dependencyFilesUnreadable } from "./diagnostics.js";

const ROOT_DEPENDENCY_FILES = ["package.json", "package-lock.json", "pnpm-lock.yaml"] as const;

async function entryKind(path: string): Promise<"file" | "directory" | "other" | "absent"> {
  try {
    const entry = await lstat(path);
    return entry.isFile() ? "file" : entry.isDirectory() ? "directory" : "other";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    throw error;
  }
}

const LIMITS = ACCEPTED_DEPENDENCY_FILE_LIMITS_V1;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * The project's accepted dependency files: root `package.json`, each
 * lockfile present, and every file under `.karst/vendor/`, with their exact bytes. A file
 * accepted history cannot record refuses with KST_DEPENDENCY_FILE_UNUSABLE naming it, rather than being skipped: a
 * symlink or other non-regular entry, a read failure, bytes that are not UTF-8, or the accepted
 * dependency-file limits (`ACCEPTED_DEPENDENCY_FILE_LIMITS_V1`).
 */
export async function readProjectDependencyFiles(
  root: string,
): Promise<readonly ProjectDependencyFileV1[]> {
  const files: ProjectDependencyFileV1[] = [];
  let total = 0;
  const add = async (path: string): Promise<void> => {
    if (files.length === LIMITS.maxFiles) {
      throw dependencyFilesUnreadable(
        path,
        "too-many-files",
        `at most ${String(LIMITS.maxFiles)} dependency files are recorded`,
      );
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(join(root, ...path.split("/"))));
    } catch (error) {
      throw dependencyFilesUnreadable(path, "unreadable", errorDetail(error), error);
    }
    if (bytes.byteLength > LIMITS.maxFileBytes) {
      throw dependencyFilesUnreadable(
        path,
        "too-large",
        `a dependency file holds at most ${String(LIMITS.maxFileBytes)} bytes`,
      );
    }
    total += bytes.byteLength;
    if (total > LIMITS.maxAggregateBytes) {
      throw dependencyFilesUnreadable(
        path,
        "total-too-large",
        `dependency files hold at most ${String(LIMITS.maxAggregateBytes)} bytes in all`,
      );
    }
    try {
      utf8.decode(bytes);
    } catch {
      throw dependencyFilesUnreadable(
        path,
        "not-utf8",
        "accepted history records dependency files as UTF-8 text",
      );
    }
    files.push(Object.freeze({ path, kind: "dependency" as const, bytes }));
  };
  const kindOf = async (path: string) => {
    try {
      return await entryKind(join(root, ...path.split("/")));
    } catch (error) {
      throw dependencyFilesUnreadable(path, "unreadable", errorDetail(error), error);
    }
  };
  for (const name of ROOT_DEPENDENCY_FILES) {
    const kind = await kindOf(name);
    if (kind === "absent") continue;
    if (kind !== "file")
      throw dependencyFilesUnreadable(
        name,
        "not-regular",
        "a dependency file must be a regular file",
      );
    await add(name);
  }
  const walk = async (directory: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(join(root, ...directory.split("/")), { withFileTypes: true });
    } catch (error) {
      throw dependencyFilesUnreadable(directory, "unreadable", errorDetail(error), error);
    }
    for (const entry of entries) {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) await add(path);
      else
        throw dependencyFilesUnreadable(
          path,
          "not-regular",
          "a vendored dependency must be a regular file",
        );
    }
  };
  const vendor = await kindOf(VENDOR_DIRECTORY);
  if (vendor === "directory") await walk(VENDOR_DIRECTORY);
  else if (vendor !== "absent")
    throw dependencyFilesUnreadable(
      VENDOR_DIRECTORY,
      "not-regular",
      `${VENDOR_DIRECTORY} must be a directory`,
    );
  files.sort((left, right) => canonicalBytewiseCompare(left.path, right.path));
  return Object.freeze(files);
}

/**
 * Write `files` as the project's dependency files, removing a root file or vendored file they omit.
 * `current` is the folder's files when the caller just read them; otherwise they are read here.
 */
export async function writeProjectDependencyFiles(
  root: string,
  files: readonly ProjectDependencyFileV1[],
  current?: readonly ProjectDependencyFileV1[],
): Promise<void> {
  current ??= await readProjectDependencyFiles(root).catch(
    () => [] as readonly ProjectDependencyFileV1[],
  );
  const wanted = new Set(files.map((file) => file.path));
  for (const file of files) {
    const target = join(root, ...file.path.split("/"));
    const existing = current.find((row) => row.path === file.path);
    if (existing !== undefined && sameBytes(existing.bytes, file.bytes)) continue;
    await mkdir(dirname(target), { recursive: true });
    // Replace by rename, so a reader never sees a partly written lockfile.
    const temporary = `${target}.karst-write-${String(process.pid)}`;
    await writeFile(temporary, file.bytes);
    await rename(temporary, target);
  }
  for (const file of current) {
    if (!wanted.has(file.path)) await rm(join(root, ...file.path.split("/")), { force: true });
  }
}

/** `source` with its dependency files replaced by the ones in the project folder. */
export async function withProjectDependencyFiles(
  root: string,
  source: CompleteCanonicalProjectSourceV1,
): Promise<CompleteCanonicalProjectSourceV1> {
  return Object.freeze({
    revision: 1 as const,
    files: source.files,
    dependencies: await readProjectDependencyFiles(root),
  });
}

/** Whether two dependency-file rosters hold the same paths and bytes. */
/** Whether two byte arrays hold the same bytes; `Buffer.compare` reads both without a copy. */
function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left === right || (left.byteLength === right.byteLength && Buffer.compare(left, right) === 0)
  );
}

export function sameProjectDependencyFiles(
  left: readonly ProjectDependencyFileV1[],
  right: readonly ProjectDependencyFileV1[],
): boolean {
  return (
    left.length === right.length &&
    left.every((file, index) => {
      const other = right[index]!;
      return other.path === file.path && sameBytes(other.bytes, file.bytes);
    })
  );
}

/** Dependency files with each file's content id (`projectSourceContentId`) by path. */
export interface IdentifiedDependencyFilesV1 {
  readonly files: readonly ProjectDependencyFileV1[];
  readonly contentIds: ReadonlyMap<string, ProjectSourceContentId>;
}

/**
 * `files` with their content ids. A file whose path and bytes equal a file of `known` takes that
 * file's id; any other file, or one `known` names no id for, is hashed, once. When every file
 * equals one of `known` and `known` has no other, the answer's `files` is `known.files` (and the
 * answer is `known` itself when it named every id), so a caller compares rosters by identity.
 */
export async function identifyDependencyFiles(
  files: readonly ProjectDependencyFileV1[],
  known: IdentifiedDependencyFilesV1 | null = null,
): Promise<IdentifiedDependencyFilesV1> {
  const knownBytes = new Map(known?.files.map((file) => [file.path, file.bytes]));
  const contentIds = new Map<string, ProjectSourceContentId>();
  let same = known !== null && known.files.length === files.length;
  let complete = same;
  for (const file of files) {
    const bytes = knownBytes.get(file.path);
    const equal = bytes !== undefined && sameBytes(bytes, file.bytes);
    if (!equal) same = false;
    const id = equal ? known!.contentIds.get(file.path) : undefined;
    if (id === undefined) complete = false;
    contentIds.set(file.path, id ?? (await projectSourceContentId(file.bytes)));
  }
  if (same && complete) return known!;
  return Object.freeze({ files: same ? known!.files : files, contentIds });
}

/**
 * Content ids of dependency files by path, each with the bytes it names. A lookup of the same
 * bytes (the same array, or equal bytes) answers the kept id; other bytes are hashed once and their
 * id replaces the path's.
 */
export interface DependencyContentIds {
  idOf(path: string, bytes: Uint8Array): Promise<string>;
  /** Keep the ids of `files` (their own ids, for exactly these bytes). */
  remember(files: DependencyContentIdSeed): void;
}

export type DependencyContentIdSeed = Readonly<{
  files: readonly Readonly<{ path: string; bytes: Uint8Array }>[];
  contentIds: ReadonlyMap<string, string>;
}>;

/** Ids kept per path: a transaction alternates between its kept and candidate files. */
const CONTENT_IDS_PER_PATH = 4;

export function dependencyContentIds(seed?: DependencyContentIdSeed | null): DependencyContentIds {
  const rows = new Map<string, { readonly bytes: Uint8Array; readonly id: string }[]>();
  const keep = (path: string, bytes: Uint8Array, id: string) => {
    const kept = (rows.get(path) ?? []).filter((row) => row.bytes !== bytes);
    rows.set(path, [{ bytes, id }, ...kept].slice(0, CONTENT_IDS_PER_PATH));
  };
  const remember = (files: DependencyContentIdSeed) => {
    for (const file of files.files) {
      const id = files.contentIds.get(file.path);
      if (id !== undefined) keep(file.path, file.bytes, id);
    }
  };
  if (seed !== undefined && seed !== null) remember(seed);
  return Object.freeze({
    remember,
    async idOf(path: string, bytes: Uint8Array) {
      const row = rows.get(path)?.find((candidate) => sameBytes(candidate.bytes, bytes));
      if (row !== undefined) return row.id;
      const id = await projectSourceContentId(bytes);
      keep(path, bytes, id);
      return id;
    },
  });
}
