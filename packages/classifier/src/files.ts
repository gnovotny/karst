// Small file helpers shared by the classifier stores: strict reads and owner-only atomic replacement, as
// `agent-provider-preferences.ts` does them.
//
// Directory handling differs from that store on purpose: it requires an existing real directory
// (`.karst/state` or the profile), while these helpers create a missing directory (mode 0700) and
// accept a symlinked one. The Pi agent directory (`~/.pi/agent`) may not exist before first login
// and users commonly symlink it; the file itself must still be a regular, non-symlink file.
import { randomToken } from "@karst/crypto";
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

/** Where one classifier file lives: a directory and the file inside it. */
export interface ClassifierFileLocation {
  readonly path: string;
  /**
   * The directory is in Edge's in-memory namespace (the browser runtime), whose directory fsync
   * fails with EISDIR after the rename has landed. The file bytes are synced before the rename.
   */
  readonly browserDirectory?: boolean;
}

export type ClassifierStoreErrorReason =
  | "malformed"
  | "not-a-regular-file"
  | "too-many-session-routes"
  | "invalid-setting"
  | "invalid-key";

/** A store refused to read or write; the message never carries a key. */
export class ClassifierStoreError extends Error {
  constructor(
    readonly reason: ClassifierStoreErrorReason,
    message: string,
  ) {
    super(message);
    this.name = "ClassifierStoreError";
  }
}

const queues = new Map<string, Promise<unknown>>();

/** Run `task` after every earlier task for the same path in this process; one failure does not block the next. */
export function serializeByPath<T>(path: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(path) ?? Promise.resolve()).then(task);
  const tail = run.catch(() => undefined);
  queues.set(path, tail);
  void tail.then(() => {
    if (queues.get(path) === tail) queues.delete(path);
  });
  return run;
}

async function syncDirectory(location: ClassifierFileLocation): Promise<void> {
  const directory = await open(dirname(location.path), "r");
  try {
    await directory.sync();
  } catch (error) {
    if (location.browserDirectory !== true || (error as NodeJS.ErrnoException).code !== "EISDIR")
      throw error;
  } finally {
    await directory.close();
  }
}

export function exactKeys(
  value: unknown,
  expected: readonly string[],
): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}

/** The file's text, or null when absent. Refuses a symlink, a non-file, an oversized or unframed file. */
export async function readFramedFile(
  location: ClassifierFileLocation,
  label: string,
  maxBytes: number,
): Promise<string | null> {
  let stats;
  try {
    stats = await lstat(location.path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (!stats.isFile() || stats.isSymbolicLink())
    throw new ClassifierStoreError("not-a-regular-file", `${label} must be a regular file`);
  const source = await readFile(location.path, "utf8");
  if (
    Buffer.byteLength(source, "utf8") > maxBytes ||
    !source.endsWith("\n") ||
    source.slice(0, -1).includes("\n")
  )
    throw new ClassifierStoreError("malformed", `${label} has invalid framing`);
  return source;
}

export function parseJson(source: string, label: string): unknown {
  try {
    return JSON.parse(source) as unknown;
  } catch {
    throw new ClassifierStoreError("malformed", `${label} is not valid JSON`);
  }
}

/** Replace `location.path` with `text`: owner-only temporary file, fsync, rename, directory fsync. */
export async function replaceOwnerOnly(
  location: ClassifierFileLocation,
  text: string,
): Promise<void> {
  const directoryPath = dirname(location.path);
  await mkdir(directoryPath, { recursive: true, mode: 0o700 });
  const temporary = `${location.path}.${randomToken(8, "hex")}.tmp`;
  const file = await open(temporary, "wx", 0o600);
  let closed = false;
  let renamed = false;
  try {
    await file.writeFile(text, "utf8");
    await file.sync();
    await file.close();
    closed = true;
    await rename(temporary, location.path);
    renamed = true;
    await syncDirectory(location);
  } finally {
    if (!closed) await file.close().catch(() => undefined);
    if (!renamed) await unlink(temporary).catch(() => undefined);
  }
}
