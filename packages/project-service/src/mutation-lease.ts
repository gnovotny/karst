import type { Stats } from "node:fs";
import { chmod, link, lstat, mkdir, readdir, rename, rmdir, unlink } from "node:fs/promises";
import { sha256Hex } from "@karst/crypto";
import { dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import type { ChannelServer, DuplexChannel } from "@karst/os";
import { nodeDuplexChannel, nodeProcessLocks } from "@karst/os/node";
import { PROJECT_IPC_SOCKET_PATH_MAX, projectIpcPaths } from "./project-ipc-paths.js";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";
import {
  acquireLockedProjectMutationLease,
  aliasLockedProjectMutationLease,
  isLockedProjectMutationLease,
  LOCKED_MUTATION_LEASE_WAIT_MS,
  verifyLockedProjectMutationLease,
} from "./locked-mutation-lease.js";
import {
  ProjectDiagnosticError,
  errnoCode,
  errorDetail,
} from "@karst/authoring-surface/project-diagnostic";
import { mutationLeaseHostFailed, mutationLeaseRefused } from "./diagnostics.js";

export const PROJECT_MUTATION_SOCKET_PATH_MAX = PROJECT_IPC_SOCKET_PATH_MAX;

export interface ProjectMutationLeaseRoot {
  readonly root: string;
  readonly karstDirectory: string;
}

export interface ProjectMutationLeaseIdentity {
  readonly dev: number;
  readonly ino: number;
}

export interface MutationLeaseFileSystem {
  chmod(path: string, mode: number): Promise<void>;
  link(existingPath: string, newPath: string): Promise<void>;
  lstat(path: string): Promise<Stats>;
  mkdir(path: string, options?: { readonly mode?: number }): Promise<string | undefined>;
  readdir(path: string): Promise<string[]>;
  rename(oldPath: string, newPath: string): Promise<void>;
  rmdir(path: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export interface ProjectMutationLeaseDependencies {
  readonly fs: MutationLeaseFileSystem;
  readonly channel: DuplexChannel;
  readonly randomToken: () => string;
}

export interface ProjectMutationLease {
  readonly root: string;
  readonly socketPath: string;
  readonly identity: ProjectMutationLeaseIdentity;
  /** Exact live acquisition identity; optional only for legacy structural test holders. */
  readonly ownershipToken?: string;
  /**
   * Terminal even when it rejects: after close starts, this lease must never
   * authorize another mutation. Rejection reports incomplete cleanup, not
   * continued ownership.
   */
  close(): Promise<void>;
}

const mutationLeaseTails = new Map<string, Promise<void>>();

function exactMutationLeaseAuthorityKey(namespace: string, lease: ProjectMutationLease): string {
  return JSON.stringify([
    namespace,
    lease.root,
    lease.socketPath,
    lease.identity.dev,
    lease.identity.ino,
  ]);
}

/**
 * Serialize one durable store's writes against the exact lease authority that
 * admits them.
 *
 * `namespace` names the store, and each namespace owns its own queue. Two
 * stores writing different records under one lease do not need a shared queue:
 * each compare-and-replace re-reads its own record inside this queue, and
 * cross-process exclusion is the lease itself. A shared queue would buy no
 * atomicity across records and would make a nested call — store A writing
 * inside store B's operation — wait on a gate only the outer frame can
 * release, which is a silent permanent hang. Nesting two calls in the same
 * namespace still deadlocks; this helper is not reentrant.
 */
export async function underExactMutationLease<T>(
  namespace: string,
  lease: ProjectMutationLease,
  operation: () => Promise<T>,
): Promise<T> {
  const authorityKey = exactMutationLeaseAuthorityKey(namespace, lease);
  const prior = mutationLeaseTails.get(authorityKey) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prior.then(() => gate);
  mutationLeaseTails.set(authorityKey, tail);
  await prior;
  try {
    return await operation();
  } finally {
    release();
    if (mutationLeaseTails.get(authorityKey) === tail) mutationLeaseTails.delete(authorityKey);
  }
}

/**
 * The same lease, whose `close` first awaits `beforeRelease`: a resource opened under the lease
 * closes before any release path frees it. When `beforeRelease` rejects, the lease is kept (that
 * resource is not proven closed) and `close` rejects with its error; process exit is the final
 * release.
 */
export function projectMutationLeaseReleasedAfter(
  lease: ProjectMutationLease,
  beforeRelease: () => Promise<void>,
): ProjectMutationLease {
  let closePromise: Promise<void> | undefined;
  const released: ProjectMutationLease = Object.freeze({
    root: lease.root,
    socketPath: lease.socketPath,
    identity: lease.identity,
    ...(lease.ownershipToken === undefined ? {} : { ownershipToken: lease.ownershipToken }),
    close(): Promise<void> {
      closePromise ??= beforeRelease().then(() => lease.close());
      return closePromise;
    },
  });
  aliasLockedProjectMutationLease(released, lease);
  return released;
}

/**
 * Re-observe the exact public socket before treating a lease as authority. A locked lease has no
 * socket: it is checked against its own hold.
 */
export async function verifyProjectMutationLease(
  project: ProjectMutationLeaseRoot,
  lease: ProjectMutationLease,
  dependencies: ProjectMutationLeaseDependencies = nodeProjectMutationLeaseDependencies,
): Promise<void> {
  if (isLockedProjectMutationLease(lease)) {
    verifyLockedProjectMutationLease(project, lease);
    return;
  }
  const expectedPath = projectIpcPaths(project).mutationSocketPath;
  if (lease.root !== project.root || lease.socketPath !== expectedPath) {
    throw mutationLeaseHostFailed(
      expectedPath,
      "publication-mismatch",
      "acquired mutation lease does not match the validated project root",
    );
  }
  let observed: Stats;
  try {
    observed = await dependencies.fs.lstat(expectedPath);
  } catch (error) {
    throw mutationLeaseHostFailed(
      expectedPath,
      "publication-check-failed",
      errorDetail(error),
      error,
    );
  }
  if (
    observed.isSymbolicLink() ||
    !observed.isSocket() ||
    !sameIdentity(observed, lease.identity)
  ) {
    throw mutationLeaseHostFailed(
      expectedPath,
      "publication-mismatch",
      "public mutation lease node no longer matches its acquired identity",
    );
  }
}

export const nodeMutationLeaseFileSystem: MutationLeaseFileSystem = Object.freeze({
  chmod,
  link,
  lstat,
  mkdir,
  readdir,
  rename,
  rmdir,
  unlink,
});

export const nodeProjectMutationLeaseDependencies: ProjectMutationLeaseDependencies = Object.freeze(
  {
    fs: nodeMutationLeaseFileSystem,
    channel: nodeDuplexChannel,
    randomToken: () => globalThis.crypto.randomUUID().replaceAll("-", ""),
  },
);

function identity(stats: Stats): ProjectMutationLeaseIdentity {
  return Object.freeze({ dev: stats.dev, ino: stats.ino });
}

/** Linux abstract name bound to this exact canonical root path and root inode. */
function abstractGuardName(root: string, stats: Stats): string {
  const digest = sha256Hex(`${root}\0${stats.dev}:${stats.ino}`);
  return "\0karst.ml." + digest;
}

function sameIdentity(stats: Stats, expected: ProjectMutationLeaseIdentity): boolean {
  return stats.dev === expected.dev && stats.ino === expected.ino;
}

async function lstatIfPresent(
  fs: MutationLeaseFileSystem,
  path: string,
): Promise<Stats | undefined> {
  try {
    return await fs.lstat(path);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

type ProbeResult = "live" | "stale" | "missing";

async function probeSocket(channel: DuplexChannel, path: string): Promise<ProbeResult> {
  let connection: Duplex;
  try {
    connection = await channel.connect(path, { timeoutMs: 2_000 });
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ECONNREFUSED") return "stale";
    if (code === "ENOENT") return "missing";
    if (code === "ETIMEDOUT") throw new Error("mutation lease probe timed out");
    throw error;
  }
  connection.destroy();
  return "live";
}

/** Mutation-lease listeners accept only to refuse: every connection is destroyed on arrival. */
function refuseConnection(connection: Duplex): void {
  connection.destroy();
}

async function probeForLiveOwner(
  dependencies: ProjectMutationLeaseDependencies,
  claimsDirectory: string,
  socketPath: string,
): Promise<void> {
  const publicNode = await lstatIfPresent(dependencies.fs, socketPath);
  if (publicNode !== undefined) {
    if (publicNode.isSymbolicLink() || !publicNode.isSocket()) {
      throw mutationLeaseRefused(
        socketPath,
        "occupied-path",
        "the lease path is not a real Unix socket",
      );
    }
    let result: ProbeResult;
    try {
      result = await probeSocket(dependencies.channel, socketPath);
    } catch (error) {
      throw mutationLeaseHostFailed(socketPath, "probe-failed", errorDetail(error), error);
    }
    if (result === "live") {
      throw mutationLeaseRefused(
        socketPath,
        "held",
        "another live project service owns this canonical root",
      );
    }
  }

  // The public hard link is normally undeletable because claims is read-only.
  // If an operator changed the managed mode and removed it, the retained
  // private listener is still authoritative and prevents a second writer.
  let entries: string[];
  try {
    entries = await dependencies.fs.readdir(claimsDirectory);
  } catch (error) {
    throw mutationLeaseHostFailed(socketPath, "directory-failed", errorDetail(error), error);
  }
  for (const entry of entries) {
    if (!/^\.m[0-9a-f]{8}$/u.test(entry)) continue;
    const privateDirectory = join(claimsDirectory, entry);
    const backingPath = join(privateDirectory, "s");
    let directory: Stats | undefined;
    let backing: Stats | undefined;
    try {
      directory = await lstatIfPresent(dependencies.fs, privateDirectory);
      backing = await lstatIfPresent(dependencies.fs, backingPath);
    } catch (error) {
      throw mutationLeaseHostFailed(socketPath, "recovery-failed", errorDetail(error), error);
    }
    if (
      directory === undefined ||
      directory.isSymbolicLink() ||
      !directory.isDirectory() ||
      backing === undefined ||
      backing.isSymbolicLink() ||
      !backing.isSocket()
    ) {
      continue;
    }
    let result: ProbeResult;
    try {
      result = await probeSocket(dependencies.channel, backingPath);
    } catch (error) {
      throw mutationLeaseHostFailed(socketPath, "probe-failed", errorDetail(error), error);
    }
    if (result === "live") {
      throw mutationLeaseRefused(
        socketPath,
        "held",
        "another live project service retains this canonical root",
      );
    }
  }
}

async function ensureClaimsDirectory(
  fs: MutationLeaseFileSystem,
  claimsDirectory: string,
  socketPath: string,
  projectKarstDirectory: string,
): Promise<{ readonly identity: ProjectMutationLeaseIdentity; readonly mode: number }> {
  for (const karstDirectory of new Set([projectKarstDirectory, dirname(claimsDirectory)])) {
    try {
      await fs.mkdir(karstDirectory, { mode: 0o700 });
    } catch (error) {
      if (errnoCode(error) !== "EEXIST") {
        throw mutationLeaseHostFailed(socketPath, "directory-failed", errorDetail(error), error);
      }
    }
    let karstStats: Stats;
    try {
      karstStats = await fs.lstat(karstDirectory);
    } catch (error) {
      throw mutationLeaseHostFailed(socketPath, "directory-failed", errorDetail(error), error);
    }
    if (!karstStats.isDirectory() || karstStats.isSymbolicLink()) {
      throw mutationLeaseRefused(socketPath, "occupied-path", ".karst must be a real directory");
    }
    if (
      karstDirectory !== projectKarstDirectory &&
      (karstStats.uid !== process.getuid!() || (karstStats.mode & 0o077) !== 0)
    ) {
      throw mutationLeaseRefused(
        socketPath,
        "occupied-path",
        "compact IPC directory must be private and owned by the current user",
      );
    }
  }
  try {
    await fs.mkdir(claimsDirectory, { mode: 0o700 });
  } catch (error) {
    if (errnoCode(error) !== "EEXIST") {
      throw mutationLeaseHostFailed(socketPath, "directory-failed", errorDetail(error), error);
    }
  }
  let stats: Stats;
  try {
    stats = await fs.lstat(claimsDirectory);
  } catch (error) {
    throw mutationLeaseHostFailed(socketPath, "directory-failed", errorDetail(error), error);
  }
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw mutationLeaseRefused(
      socketPath,
      "occupied-path",
      ".karst/claims must be a real directory",
    );
  }
  return Object.freeze({ identity: identity(stats), mode: stats.mode & 0o777 });
}

async function removeDirectoryIfExact(
  fs: MutationLeaseFileSystem,
  path: string,
  expected: ProjectMutationLeaseIdentity,
): Promise<void> {
  const current = await lstatIfPresent(fs, path);
  if (current === undefined || !current.isDirectory() || !sameIdentity(current, expected)) return;
  try {
    await fs.rmdir(path);
  } catch (error) {
    if (errnoCode(error) !== "ENOTEMPTY" && errnoCode(error) !== "EEXIST") throw error;
  }
}

type ExactRemoval = "removed" | "absent" | "changed";

const MAX_PUBLICATION_CONFLICTS = 8;

async function removeSocketIfExact(
  fs: MutationLeaseFileSystem,
  path: string,
  quarantinePath: string,
  expected: ProjectMutationLeaseIdentity,
): Promise<ExactRemoval> {
  const current = await lstatIfPresent(fs, path);
  if (current === undefined) return "absent";
  if (current.isSymbolicLink() || !current.isSocket() || !sameIdentity(current, expected)) {
    return "changed";
  }
  if ((await lstatIfPresent(fs, quarantinePath)) !== undefined) {
    throw new Error("cleanup quarantine is occupied: " + quarantinePath);
  }
  try {
    await fs.rename(path, quarantinePath);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return "absent";
    throw error;
  }
  const moved = await fs.lstat(quarantinePath);
  if (moved.isSocket() && !moved.isSymbolicLink() && sameIdentity(moved, expected)) {
    await fs.unlink(quarantinePath);
    return "removed";
  }

  // A raced directory cannot be hard-linked. Restore it when the stable path
  // is still absent so operator data is not stranded under the private
  // quarantine name. A newer stable-path occupant always wins.
  if (moved.isDirectory()) {
    if ((await lstatIfPresent(fs, path)) === undefined) {
      await fs.rename(quarantinePath, path);
    }
    return "changed";
  }

  // Restore other node types with a no-clobber hard link. A plain rename back
  // could overwrite a replacement that appears after an absence check.
  try {
    await fs.link(quarantinePath, path);
    await fs.unlink(quarantinePath);
  } catch (error) {
    if (errnoCode(error) !== "EEXIST") throw error;
  }
  return "changed";
}

async function recoverStalePublicSocket(
  dependencies: ProjectMutationLeaseDependencies,
  socketPath: string,
  cleanupPath: string,
  observed: Stats,
): Promise<"removed" | "missing"> {
  let confirmed: Stats | undefined;
  try {
    confirmed = await lstatIfPresent(dependencies.fs, socketPath);
  } catch (error) {
    throw mutationLeaseHostFailed(socketPath, "recovery-failed", errorDetail(error), error);
  }
  if (confirmed === undefined) return "missing";
  if (
    confirmed.isSymbolicLink() ||
    !confirmed.isSocket() ||
    !sameIdentity(confirmed, identity(observed))
  ) {
    throw mutationLeaseRefused(
      socketPath,
      "identity-changed",
      "the stale lease node changed while recovery was checking it",
    );
  }
  let removed: ExactRemoval;
  try {
    removed = await removeSocketIfExact(
      dependencies.fs,
      socketPath,
      cleanupPath,
      identity(confirmed),
    );
  } catch (error) {
    throw mutationLeaseHostFailed(socketPath, "recovery-failed", errorDetail(error), error);
  }
  if (removed === "changed") {
    throw mutationLeaseRefused(
      socketPath,
      "identity-changed",
      "the stale lease node was replaced before exact removal",
    );
  }
  return removed === "absent" ? "missing" : "removed";
}

async function recoverStalePrivateSockets(
  dependencies: ProjectMutationLeaseDependencies,
  claimsDirectory: string,
  socketPath: string,
): Promise<void> {
  const entries = await dependencies.fs.readdir(claimsDirectory);
  for (const entry of entries) {
    if (!/^\.m[0-9a-f]{8}$/u.test(entry)) continue;
    const privateDirectory = join(claimsDirectory, entry);
    const backingPath = join(privateDirectory, "s");
    const cleanupPath = join(privateDirectory, "x");
    const directory = await lstatIfPresent(dependencies.fs, privateDirectory);
    const backing = await lstatIfPresent(dependencies.fs, backingPath);
    if (
      directory === undefined ||
      directory.isSymbolicLink() ||
      !directory.isDirectory() ||
      backing === undefined ||
      backing.isSymbolicLink() ||
      !backing.isSocket()
    ) {
      throw mutationLeaseRefused(
        socketPath,
        "occupied-path",
        "a private mutation lease owner has an ambiguous identity",
      );
    }
    let probe: ProbeResult;
    try {
      probe = await probeSocket(dependencies.channel, backingPath);
    } catch (error) {
      throw mutationLeaseHostFailed(socketPath, "probe-failed", errorDetail(error), error);
    }
    if (probe === "live") {
      throw mutationLeaseRefused(
        socketPath,
        "held",
        "another live project service retains this canonical root",
      );
    }
    const directoryIdentity = identity(directory);
    try {
      await dependencies.fs.chmod(privateDirectory, 0o700);
      const writable = await dependencies.fs.lstat(privateDirectory);
      if (
        !writable.isDirectory() ||
        writable.isSymbolicLink() ||
        !sameIdentity(writable, directoryIdentity)
      ) {
        throw new Error("private mutation lease directory identity changed during stale recovery");
      }
      const removed = await removeSocketIfExact(
        dependencies.fs,
        backingPath,
        cleanupPath,
        identity(backing),
      );
      if (removed === "changed") {
        throw mutationLeaseRefused(
          socketPath,
          "identity-changed",
          "the stale private mutation lease changed during exact recovery",
        );
      }
      await removeDirectoryIfExact(dependencies.fs, privateDirectory, directoryIdentity);
      if ((await lstatIfPresent(dependencies.fs, privateDirectory)) !== undefined) {
        throw mutationLeaseRefused(
          socketPath,
          "occupied-path",
          "the stale private mutation lease directory contains unproved state",
        );
      }
    } catch (error) {
      await dependencies.fs.chmod(privateDirectory, 0o500).catch(() => undefined);
      if (error instanceof ProjectDiagnosticError) throw error;
      throw mutationLeaseHostFailed(socketPath, "recovery-failed", errorDetail(error), error);
    }
  }
}

async function publishLease(
  dependencies: ProjectMutationLeaseDependencies,
  backingPath: string,
  socketPath: string,
  cleanupPath: string,
  backingIdentity: ProjectMutationLeaseIdentity,
): Promise<ProjectMutationLeaseIdentity> {
  let recovered = false;
  let conflicts = 0;
  for (;;) {
    try {
      await dependencies.fs.link(backingPath, socketPath);
    } catch (error) {
      if (errnoCode(error) !== "EEXIST") {
        throw mutationLeaseHostFailed(socketPath, "bind-failed", errorDetail(error), error);
      }
      conflicts += 1;
      if (conflicts >= MAX_PUBLICATION_CONFLICTS) {
        throw mutationLeaseRefused(
          socketPath,
          "identity-changed",
          "the lease path did not stabilize during bounded publication",
          { cause: error },
        );
      }
      let occupied: Stats | undefined;
      try {
        occupied = await lstatIfPresent(dependencies.fs, socketPath);
      } catch (inspectionError) {
        throw mutationLeaseHostFailed(
          socketPath,
          "recovery-failed",
          errorDetail(inspectionError),
          inspectionError,
        );
      }
      if (occupied === undefined) continue;
      if (occupied.isSymbolicLink() || !occupied.isSocket()) {
        throw mutationLeaseRefused(
          socketPath,
          "occupied-path",
          "the lease path is not a real Unix socket",
          { cause: error },
        );
      }
      let probe: ProbeResult;
      try {
        probe = await probeSocket(dependencies.channel, socketPath);
      } catch (probeError) {
        throw mutationLeaseHostFailed(
          socketPath,
          "probe-failed",
          errorDetail(probeError),
          probeError,
        );
      }
      if (probe === "live") {
        throw mutationLeaseRefused(
          socketPath,
          "held",
          "another live project service owns this canonical root",
          { cause: error },
        );
      }
      if (probe === "missing") continue;
      if (recovered) {
        throw mutationLeaseRefused(
          socketPath,
          "identity-changed",
          "the lease path conflicted again after one stale recovery",
          { cause: error },
        );
      }
      await recoverStalePublicSocket(dependencies, socketPath, cleanupPath, occupied);
      recovered = true;
      continue;
    }

    let published: Stats;
    try {
      published = await dependencies.fs.lstat(socketPath);
    } catch (error) {
      await removeSocketIfExact(dependencies.fs, socketPath, cleanupPath, backingIdentity).catch(
        () => undefined,
      );
      throw mutationLeaseHostFailed(
        socketPath,
        "publication-check-failed",
        errorDetail(error),
        error,
      );
    }
    if (
      published.isSymbolicLink() ||
      !published.isSocket() ||
      !sameIdentity(published, backingIdentity)
    ) {
      await removeSocketIfExact(dependencies.fs, socketPath, cleanupPath, backingIdentity).catch(
        () => undefined,
      );
      throw mutationLeaseHostFailed(
        socketPath,
        "publication-mismatch",
        "published socket does not match the bound mutation lease",
      );
    }
    return identity(published);
  }
}

/**
 * Linux binds the abstract-socket lease below. The browser profile and macOS take the process
 * lock instead (`locked-mutation-lease.ts`): Web Locks in the browser, `O_EXLOCK` files on macOS.
 * macOS refuses a held lock at once, as the socket lease does; only Web Locks need the wait.
 */
export async function acquireProjectMutationLease(
  project: ProjectMutationLeaseRoot,
  dependencies: ProjectMutationLeaseDependencies = nodeProjectMutationLeaseDependencies,
  browserProfile?: BrowserRuntimeProfile,
  platform: NodeJS.Platform = process.platform,
): Promise<ProjectMutationLease> {
  if (browserProfile !== undefined)
    return acquireLockedProjectMutationLease(
      project,
      nodeProcessLocks,
      LOCKED_MUTATION_LEASE_WAIT_MS,
      browserProfile,
    );
  if (platform === "darwin") return acquireLockedProjectMutationLease(project, nodeProcessLocks, 0);
  if (platform !== "linux") {
    throw mutationLeaseHostFailed(
      join(project.karstDirectory, "claims", "mutation.sock"),
      "bind-failed",
      "the project mutation lease requires Linux or macOS",
    );
  }
  const { claimsDirectory, mutationSocketPath: socketPath } = projectIpcPaths(project);
  const actual = Buffer.byteLength(socketPath, "utf8");
  if (actual > PROJECT_MUTATION_SOCKET_PATH_MAX) {
    throw mutationLeaseRefused(
      socketPath,
      "path-too-long",
      "socket path is " + actual + " bytes; maximum is " + PROJECT_MUTATION_SOCKET_PATH_MAX,
      { limit: PROJECT_MUTATION_SOCKET_PATH_MAX, actual },
    );
  }

  let rootStats: Stats;
  try {
    rootStats = await dependencies.fs.lstat(project.root);
  } catch (error) {
    throw mutationLeaseHostFailed(socketPath, "bind-failed", errorDetail(error), error);
  }
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    throw mutationLeaseHostFailed(
      socketPath,
      "bind-failed",
      "canonical project root is not a real directory",
    );
  }
  const abstractName = abstractGuardName(project.root, rootStats);
  let abstractServer: ChannelServer;
  try {
    abstractServer = await dependencies.channel.listen(abstractName, {}, refuseConnection);
  } catch (error) {
    if (errnoCode(error) === "EADDRINUSE") {
      throw mutationLeaseRefused(
        socketPath,
        "held",
        "another live project service owns this canonical root",
        { cause: error },
      );
    }
    throw mutationLeaseHostFailed(socketPath, "bind-failed", errorDetail(error), error);
  }

  let abstractReleased = false;
  const releaseAbstractGuard = async (): Promise<void> => {
    if (abstractReleased) return;
    await abstractServer.close();
    abstractReleased = true;
  };

  try {
    const claims = await ensureClaimsDirectory(
      dependencies.fs,
      claimsDirectory,
      socketPath,
      project.karstDirectory,
    );
    await probeForLiveOwner(dependencies, claimsDirectory, socketPath);
    try {
      if (claims.mode !== 0o700) await dependencies.fs.chmod(claimsDirectory, 0o700);
      const writableClaims = await dependencies.fs.lstat(claimsDirectory);
      if (
        !writableClaims.isDirectory() ||
        writableClaims.isSymbolicLink() ||
        !sameIdentity(writableClaims, claims.identity)
      ) {
        throw new Error("claims directory identity changed before lease acquisition");
      }
      await recoverStalePrivateSockets(dependencies, claimsDirectory, socketPath);
    } catch (error) {
      throw mutationLeaseHostFailed(socketPath, "directory-failed", errorDetail(error), error);
    }

    let token: string;
    try {
      token = dependencies.randomToken().slice(0, 8);
    } catch (error) {
      throw mutationLeaseHostFailed(socketPath, "invalid-entropy", errorDetail(error), error);
    }
    if (!/^[0-9a-f]{8}$/u.test(token)) {
      throw mutationLeaseHostFailed(
        socketPath,
        "invalid-entropy",
        "entropy returned an invalid token",
      );
    }
    const privateDirectory = join(claimsDirectory, ".m" + token);
    const backingPath = join(privateDirectory, "s");
    const publicCleanupPath = join(claimsDirectory, ".x" + token);
    const backingCleanupPath = join(privateDirectory, "x");

    let privateStats: Stats;
    try {
      await dependencies.fs.mkdir(privateDirectory, { mode: 0o700 });
      privateStats = await dependencies.fs.lstat(privateDirectory);
      if (!privateStats.isDirectory() || privateStats.isSymbolicLink()) {
        throw new Error("private mutation-lease directory is not a real directory");
      }
    } catch (error) {
      throw mutationLeaseHostFailed(socketPath, "bind-failed", errorDetail(error), error);
    }
    const privateIdentity = identity(privateStats);
    let server: ChannelServer;
    try {
      server = await dependencies.channel.listen(backingPath, {}, refuseConnection);
    } catch (error) {
      await removeDirectoryIfExact(dependencies.fs, privateDirectory, privateIdentity).catch(
        () => undefined,
      );
      throw mutationLeaseHostFailed(socketPath, "bind-failed", errorDetail(error), error);
    }

    const chmodIfPresent = async (path: string, mode: number): Promise<void> => {
      try {
        await dependencies.fs.chmod(path, mode);
      } catch (error) {
        if (errnoCode(error) !== "ENOENT") throw error;
      }
    };

    const closeListenerWithParentLocks = async (lockClaimsDirectory: boolean): Promise<void> => {
      let failure: unknown;
      try {
        await chmodIfPresent(privateDirectory, 0o500);
      } catch (error) {
        failure = error;
      }
      if (lockClaimsDirectory) {
        try {
          await chmodIfPresent(claimsDirectory, 0o500);
        } catch (error) {
          failure ??= error;
        }
      }
      try {
        await server.close();
      } catch (error) {
        failure ??= error;
      }
      if (lockClaimsDirectory) {
        try {
          await chmodIfPresent(claimsDirectory, 0o700);
        } catch (error) {
          failure ??= error;
        }
      }
      try {
        await chmodIfPresent(privateDirectory, 0o700);
      } catch (error) {
        failure ??= error;
      }
      if (failure !== undefined) throw failure;
    };

    let backingIdentity: ProjectMutationLeaseIdentity;
    try {
      const observed = await dependencies.fs.lstat(backingPath);
      if (!observed.isSocket() || observed.isSymbolicLink()) {
        throw new Error("bound mutation-lease path is not a real socket");
      }
      backingIdentity = identity(observed);
      await dependencies.fs.chmod(backingPath, 0o600);
      const confirmed = await dependencies.fs.lstat(backingPath);
      if (
        !confirmed.isSocket() ||
        confirmed.isSymbolicLink() ||
        !sameIdentity(confirmed, backingIdentity)
      ) {
        throw new Error("bound mutation-lease identity changed during permission hardening");
      }
    } catch (error) {
      await closeListenerWithParentLocks(false).catch(() => undefined);
      const cleanup = await lstatIfPresent(dependencies.fs, backingPath).catch(() => undefined);
      if (cleanup?.isSocket() === true && !cleanup.isSymbolicLink()) {
        await removeSocketIfExact(
          dependencies.fs,
          backingPath,
          backingCleanupPath,
          identity(cleanup),
        ).catch(() => undefined);
      }
      await removeDirectoryIfExact(dependencies.fs, privateDirectory, privateIdentity).catch(
        () => undefined,
      );
      throw mutationLeaseHostFailed(socketPath, "bind-failed", errorDetail(error), error);
    }

    const closeProtectedBacking = async (lockClaimsDirectory: boolean): Promise<void> => {
      await closeListenerWithParentLocks(lockClaimsDirectory);
      const removed = await removeSocketIfExact(
        dependencies.fs,
        backingPath,
        backingCleanupPath,
        backingIdentity,
      );
      if (removed === "changed") {
        throw new Error("private mutation-lease socket identity changed during cleanup");
      }
      await removeDirectoryIfExact(dependencies.fs, privateDirectory, privateIdentity);
    };

    let publishedIdentity: ProjectMutationLeaseIdentity;
    let ownsPublicPath = false;
    try {
      publishedIdentity = await publishLease(
        dependencies,
        backingPath,
        socketPath,
        publicCleanupPath,
        backingIdentity,
      );
      ownsPublicPath = true;
      await dependencies.fs.chmod(privateDirectory, 0o500);
      await dependencies.fs.chmod(claimsDirectory, 0o500);
    } catch (error) {
      await removeSocketIfExact(
        dependencies.fs,
        socketPath,
        publicCleanupPath,
        backingIdentity,
      ).catch(() => undefined);
      await closeProtectedBacking(ownsPublicPath).catch(() => undefined);
      if (error instanceof ProjectDiagnosticError) throw error;
      throw mutationLeaseHostFailed(socketPath, "bind-failed", errorDetail(error), error);
    }

    let closePromise: Promise<void> | undefined;
    return Object.freeze({
      root: project.root,
      socketPath,
      identity: publishedIdentity,
      ownershipToken: token,
      close(): Promise<void> {
        closePromise ??= (async () => {
          let failure: unknown;
          try {
            // The mutable state is already quiescent. Stop the listener before
            // restoring write access to the claims directory, so a successor
            // can never overlap a live owner.
            await closeProtectedBacking(true);
          } catch (error) {
            failure = error;
          }
          try {
            const removed = await removeSocketIfExact(
              dependencies.fs,
              socketPath,
              publicCleanupPath,
              publishedIdentity,
            );
            if (removed === "changed") {
              throw new Error("public mutation-lease socket identity changed during cleanup");
            }
          } catch (error) {
            failure ??= error;
          }
          try {
            await releaseAbstractGuard();
          } catch (error) {
            failure ??= error;
          }
          if (failure !== undefined) {
            throw mutationLeaseHostFailed(
              socketPath,
              "cleanup-failed",
              errorDetail(failure),
              failure,
            );
          }
        })();
        return closePromise;
      },
    });
  } catch (error) {
    await releaseAbstractGuard().catch(() => undefined);
    throw error;
  }
}
