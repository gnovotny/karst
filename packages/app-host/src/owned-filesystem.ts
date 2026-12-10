import { constants, type Stats } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  rename,
  rmdir,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { resolve } from "node:path";
import { nodeOwnedDirectory } from "@karst/os/node";

export interface OwnedFileIdentity {
  readonly dev: number;
  readonly ino: number;
  readonly mode: number;
}

export function ownedFileIdentity(stats: Pick<Stats, "dev" | "ino" | "mode">): OwnedFileIdentity {
  return Object.freeze({ dev: stats.dev, ino: stats.ino, mode: stats.mode & constants.S_IFMT });
}

export function sameOwnedFile(
  left: OwnedFileIdentity,
  right: Pick<Stats, "dev" | "ino" | "mode">,
): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.mode === (right.mode & constants.S_IFMT)
  );
}

export function ownedFilesystemFault(message: string, cause?: unknown): Error {
  return Object.assign(
    new Error(
      `KST_SERVER_ACTIVATION_HANDOFF_REFUSED: ${message}`,
      cause === undefined ? undefined : { cause },
    ),
    {
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED" as const,
      fault: "system" as const,
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({
          component: "project-host-activation-handoff" as const,
          reason: "artifact-path-refused" as const,
        }),
      }),
    },
  );
}

async function retainedDirectoryPath(directory: FileHandle): Promise<string> {
  const path = nodeOwnedDirectory.directoryPath(directory);
  // Node resolves its descriptor link; the sandbox port already returns the retained path.
  try {
    return await readlink(path);
  } catch (error) {
    if ((error as { code?: unknown }).code === "EINVAL") return path;
    throw error;
  }
}

/** `durable: false` skips the parent fsync after creating a directory; see `writeOwnedImmutableFile`. */
export async function openOwnedDirectory(
  path: string,
  create = false,
  durable = true,
): Promise<FileHandle> {
  if (!nodeOwnedDirectory.resolvesThroughDescriptor) {
    // A path-retaining port (the browser runtime) does not verify ancestors after opening, so
    // walking them costs one open and one close per component and proves nothing lasting.
    try {
      return await nodeOwnedDirectory.openPath(
        resolve(path),
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
    } catch (error) {
      if (!create || (error as { code?: unknown }).code !== "ENOENT") throw error;
    }
  }
  let directory = await nodeOwnedDirectory.openPath(
    "/",
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
    for (const name of resolve(path).split("/").filter(Boolean)) {
      // Existing components are opened, not re-created: a mount root (the browser runtime's
      // `/workspace`) refuses `mkdir` with EPERM rather than EEXIST.
      let child: FileHandle;
      try {
        child = await nodeOwnedDirectory.open(directory, name, flags);
      } catch (error) {
        if (!create || (error as { code?: unknown }).code !== "ENOENT") throw error;
        try {
          await mkdir(nodeOwnedDirectory.pathWithin(directory, name), { mode: 0o700 });
          if (durable) await directory.sync();
        } catch (created) {
          if ((created as { code?: unknown }).code !== "EEXIST") throw created;
        }
        child = await nodeOwnedDirectory.open(directory, name, flags);
      }
      await directory.close();
      directory = child;
    }
    return directory;
  } catch (error) {
    await directory.close();
    throw error;
  }
}

export async function openOwnedChildDirectory(
  parent: FileHandle,
  name: string,
  create = false,
  durable = true,
): Promise<FileHandle> {
  if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
    throw ownedFilesystemFault("owned directory name is not one exact component");
  }
  if (create) {
    try {
      await mkdir(nodeOwnedDirectory.pathWithin(parent, name), { mode: 0o700 });
      if (durable) await parent.sync();
    } catch (error) {
      if ((error as { code?: unknown }).code !== "EEXIST") throw error;
    }
  }
  return nodeOwnedDirectory.open(
    parent,
    name,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
}

export interface OwnedRemovalOptions {
  readonly expected?: OwnedFileIdentity;
  readonly missing?: "ignore";
  /** Deterministic fault boundary immediately before the atomic ownership move. */
  readonly beforeQuarantine?: (name: string) => Promise<void>;
  /** The public name is already detached; replacement there must survive. */
  readonly beforeDelete?: (name: string) => Promise<void>;
  readonly expectedChildren?: Readonly<Record<string, OwnedFileIdentity>>;
  /** `false` skips the directory fsyncs; see `writeOwnedImmutableFile`. */
  readonly durable?: boolean;
}

/**
 * Detach first, then validate/delete only the detached identity. The private
 * unpredictable operation directory is not an address accepted by any writer.
 * A replaced source is retained there with a coded repair, never recursively
 * deleted or restored over a separately checked destination. Nested entries
 * use the same move/validate boundary; a new entry left at the old name makes
 * final rmdir refuse instead of widening deletion authority.
 */
export async function removeOwnedEntry(
  parent: FileHandle,
  name: string,
  options: OwnedRemovalOptions = {},
): Promise<void> {
  if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
    throw ownedFilesystemFault("removal target is not one exact component");
  }
  const source = nodeOwnedDirectory.pathWithin(parent, name);
  let observed: Stats;
  try {
    observed = await lstat(source);
  } catch (error) {
    if (options.missing === "ignore" && (error as { code?: unknown }).code === "ENOENT") return;
    throw error;
  }
  const expected = options.expected ?? ownedFileIdentity(observed);
  if (
    !sameOwnedFile(expected, observed) ||
    (!observed.isFile() && !observed.isDirectory() && !observed.isSymbolicLink())
  ) {
    throw ownedFilesystemFault("removal target no longer has its owned inode and type");
  }
  const quarantinePath = await mkdtemp(nodeOwnedDirectory.pathWithin(parent, ".karst-discard-"));
  const quarantine = await nodeOwnedDirectory.openPath(
    quarantinePath,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  const target = nodeOwnedDirectory.pathWithin(quarantine, "entry");
  let detached = false;
  try {
    await options.beforeQuarantine?.(name);
    await rename(source, target);
    detached = true;
    if (options.durable !== false) {
      await parent.sync();
      await quarantine.sync();
    }
    if (!sameOwnedFile(expected, await lstat(target))) {
      throw ownedFilesystemFault(
        `removal target changed; detached data retained at ${await retainedDirectoryPath(quarantine)}/entry`,
      );
    }
    await options.beforeDelete?.(name);
    if (observed.isDirectory()) {
      const child = await nodeOwnedDirectory.openPath(
        target,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      try {
        if (!sameOwnedFile(expected, await child.stat()))
          throw ownedFilesystemFault("detached directory identity changed");
        const members = await readdir(nodeOwnedDirectory.directoryPath(child));
        if (
          options.expectedChildren !== undefined &&
          members.sort().join("\0") !== Object.keys(options.expectedChildren).sort().join("\0")
        ) {
          throw ownedFilesystemFault(
            "owned directory contains unexpected entries; detached data retained",
          );
        }
        // The detached directory has no public name, so syncing its members' removal protects no
        // reader: a crash leaves the private operation directory either way.
        for (const member of members)
          await removeOwnedEntry(child, member, {
            ...(options.expectedChildren?.[member] === undefined
              ? {}
              : { expected: options.expectedChildren[member] }),
            ...(options.beforeQuarantine === undefined
              ? {}
              : { beforeQuarantine: options.beforeQuarantine }),
            ...(options.beforeDelete === undefined ? {} : { beforeDelete: options.beforeDelete }),
            durable: false,
          });
        await rmdir(target);
      } finally {
        await child.close();
      }
    } else {
      await unlink(target);
    }
    if (options.durable !== false) await quarantine.sync();
    await rmdir(quarantinePath);
    if (options.durable !== false) await parent.sync();
  } catch (error) {
    if (!detached) await rmdir(quarantinePath).catch(() => {});
    if ((error as { code?: unknown }).code === "KST_SERVER_ACTIVATION_HANDOFF_REFUSED") throw error;
    throw ownedFilesystemFault(
      `owned removal refused; any detached data is retained at ${await retainedDirectoryPath(quarantine)}`,
      error,
    );
  } finally {
    await quarantine.close();
  }
}

export async function readOwnedRegularFile(directory: FileHandle, name: string): Promise<Buffer> {
  if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
    throw ownedFilesystemFault("file name is not one exact component");
  }
  const file = await nodeOwnedDirectory.open(
    directory,
    name,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!(await file.stat()).isFile()) throw ownedFilesystemFault("input is not a regular file");
    return await file.readFile();
  } finally {
    await file.close();
  }
}

const IMMUTABLE_CONFLICTS = new WeakSet<object>();

/** True for the refusal of an immutable write whose name already holds other bytes. */
export function isOwnedImmutableConflict(error: unknown): boolean {
  return typeof error === "object" && error !== null && IMMUTABLE_CONFLICTS.has(error);
}

async function assertImmutableBytes(
  directory: FileHandle,
  name: string,
  bytes: string | Uint8Array,
): Promise<void> {
  if (Buffer.from(bytes).equals(await readOwnedRegularFile(directory, name))) return;
  const fault = ownedFilesystemFault("immutable destination already holds different bytes");
  IMMUTABLE_CONFLICTS.add(fault);
  throw fault;
}

/**
 * Complete bytes become visible once, without replacing any leaf. They are fsynced unless
 * `durable: false`, which is for a root that nothing reads after its process ends. A present
 * name must already hold exactly `bytes`; the result says which happened.
 */
export async function writeOwnedImmutableFile(
  directory: FileHandle,
  name: string,
  bytes: string | Uint8Array,
  options: { readonly durable?: boolean } = {},
): Promise<"written" | "present"> {
  const durable = options.durable !== false;
  if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
    throw ownedFilesystemFault("file name is not one exact component");
  }
  // Karst is the only writer of its owned folders, and no writer accepts this random name.
  const candidateName = `.karst-write-${globalThis.crypto.randomUUID()}`;
  const file = await nodeOwnedDirectory.open(
    directory,
    candidateName,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  let publication: "linked" | "moved" | undefined;
  try {
    await file.writeFile(bytes);
    if (durable) await file.sync();
    try {
      publication = await nodeOwnedDirectory.publishNoReplace(directory, candidateName, name);
      if (durable) await directory.sync();
    } catch (error) {
      if ((error as { code?: unknown }).code !== "EEXIST") throw error;
      await assertImmutableBytes(directory, name, bytes);
      return "present";
    }
    return "written";
  } finally {
    await file.close();
    // The candidate name is a second link to the published bytes, or an unpublished file. A
    // process crash before this removal leaves it either way, so syncing the removal protects
    // no reader.
    if (publication !== "moved")
      await unlink(nodeOwnedDirectory.pathWithin(directory, candidateName));
  }
}

/**
 * One exclusive create, for a root in memory whose readers find the file only through a record
 * written after it: a torn file cannot outlive its process. The name is visible while its bytes
 * are written, and a write that fails part way leaves it torn. A present name must already hold
 * exactly `bytes`; the result says which happened.
 */
export async function createOwnedImmutableFile(
  directory: FileHandle,
  name: string,
  bytes: string | Uint8Array,
): Promise<"written" | "present"> {
  if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
    throw ownedFilesystemFault("file name is not one exact component");
  }
  let file: FileHandle;
  try {
    file = await nodeOwnedDirectory.open(
      directory,
      name,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
  } catch (error) {
    if ((error as { code?: unknown }).code !== "EEXIST") throw error;
    await assertImmutableBytes(directory, name, bytes);
    return "present";
  }
  try {
    await file.writeFile(bytes);
  } finally {
    await file.close();
  }
  return "written";
}
