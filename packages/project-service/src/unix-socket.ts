import type { Stats } from "node:fs";
import { dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import type { ChannelServer, DuplexChannel } from "@karst/os";
import {
  ProjectDiagnosticError,
  errnoCode,
  errorDetail,
} from "@karst/authoring-surface/project-diagnostic";
import { controlPublicationFailed, projectHostFailed } from "./diagnostics.js";
import { nodeControlFileSystem } from "./node-adapters.js";

export const PROJECT_UNIX_SOCKET_PATH_MAX = process.platform === "darwin" ? 103 : 107;

export interface ControlFileSystem {
  chmod(path: string, mode: number): Promise<void>;
  link(existingPath: string, newPath: string): Promise<void>;
  lstat(path: string): Promise<Stats>;
  mkdir(path: string, options?: { readonly mode?: number }): Promise<string | undefined>;
  readdir(path: string): Promise<string[]>;
  rename(oldPath: string, newPath: string): Promise<void>;
  rmdir(path: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export interface ControlServerDependencies {
  readonly fs: ControlFileSystem;
  readonly channel: DuplexChannel;
  readonly randomToken: () => string;
}

export interface RunningUnixSocket {
  readonly socketPath: string;
  readonly publication?: PublishedUnixSocketIdentity;
  close(): Promise<void>;
}

export interface UnixSocketFileIdentity {
  readonly dev: number;
  readonly ino: number;
}

export interface PublishedUnixSocketIdentity {
  readonly socketIdentity: UnixSocketFileIdentity;
  readonly privateDirectory: string;
  readonly privateDirectoryIdentity: UnixSocketFileIdentity;
  readonly backingPath: string;
  readonly backingIdentity: UnixSocketFileIdentity;
}

function identity(stats: Stats): UnixSocketFileIdentity {
  return Object.freeze({ dev: stats.dev, ino: stats.ino });
}

function sameIdentity(stats: Stats, expected: UnixSocketFileIdentity): boolean {
  return stats.dev === expected.dev && stats.ino === expected.ino;
}

async function lstatIfPresent(fs: ControlFileSystem, path: string): Promise<Stats | undefined> {
  try {
    return await fs.lstat(path);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

async function ensureRealDirectory(
  path: string,
  socketPath: string,
  fs: ControlFileSystem,
  wrongNodeDetail: string,
): Promise<void> {
  try {
    await fs.mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (errnoCode(error) !== "EEXIST") {
      throw projectHostFailed(socketPath, "control-directory-failed", errorDetail(error), error);
    }
  }
  let stats: Stats;
  try {
    stats = await fs.lstat(path);
  } catch (error) {
    throw projectHostFailed(socketPath, "control-directory-failed", errorDetail(error), error);
  }
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw controlPublicationFailed(socketPath, "directory-unavailable", wrongNodeDetail);
  }
}

async function ensureSocketsDirectory(
  socketsDirectory: string,
  socketPath: string,
  fs: ControlFileSystem,
): Promise<void> {
  await ensureRealDirectory(
    dirname(socketsDirectory),
    socketPath,
    fs,
    ".karst must be a real directory",
  );
  await ensureRealDirectory(
    socketsDirectory,
    socketPath,
    fs,
    ".karst/sockets must be a real directory",
  );
}

type SocketProbeResult = "live" | "stale" | "missing";

async function probeSocket(channel: DuplexChannel, path: string): Promise<SocketProbeResult> {
  let connection: Duplex;
  try {
    connection = await channel.connect(path, { timeoutMs: 2_000 });
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ECONNREFUSED") return "stale";
    if (code === "ENOENT") return "missing";
    if (code === "ETIMEDOUT") throw new Error("project socket probe timed out");
    throw error;
  }
  connection.destroy();
  return "live";
}

type ExactRemoval = "removed" | "absent" | "changed";

async function removeSocketIfExact(
  fs: ControlFileSystem,
  path: string,
  quarantinePath: string,
  expected: UnixSocketFileIdentity,
): Promise<ExactRemoval> {
  const current = await lstatIfPresent(fs, path);
  if (current === undefined) return "absent";
  if (current.isSymbolicLink() || !current.isSocket() || !sameIdentity(current, expected)) {
    return "changed";
  }
  if ((await lstatIfPresent(fs, quarantinePath)) !== undefined) {
    throw new Error(`cleanup quarantine is occupied: ${quarantinePath}`);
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
  if (moved.isDirectory()) {
    if ((await lstatIfPresent(fs, path)) === undefined) await fs.rename(quarantinePath, path);
    return "changed";
  }
  try {
    await fs.link(quarantinePath, path);
    await fs.unlink(quarantinePath);
  } catch (error) {
    if (errnoCode(error) !== "EEXIST") throw error;
  }
  return "changed";
}

const MAX_PUBLICATION_CONFLICTS = 8;

async function publishSocket(input: {
  readonly dependencies: ControlServerDependencies;
  readonly backingPath: string;
  readonly socketPath: string;
  readonly cleanupPath: string;
}): Promise<void> {
  let recovered = false;
  let conflicts = 0;
  for (;;) {
    try {
      await input.dependencies.fs.link(input.backingPath, input.socketPath);
      return;
    } catch (error) {
      if (errnoCode(error) !== "EEXIST") throw error;
      conflicts += 1;
      if (conflicts >= MAX_PUBLICATION_CONFLICTS) {
        throw controlPublicationFailed(
          input.socketPath,
          "address-in-use",
          "the socket path did not stabilize during bounded publication",
          { cause: error },
        );
      }
      let occupied: Stats | undefined;
      try {
        occupied = await lstatIfPresent(input.dependencies.fs, input.socketPath);
      } catch (inspectionError) {
        throw projectHostFailed(
          input.socketPath,
          "control-publication-check-failed",
          errorDetail(inspectionError),
          inspectionError,
        );
      }
      if (occupied === undefined) continue;
      if (occupied.isSymbolicLink() || !occupied.isSocket()) {
        throw controlPublicationFailed(input.socketPath, "occupied-path", errorDetail(error), {
          cause: error,
        });
      }
      let probe: SocketProbeResult;
      try {
        probe = await probeSocket(input.dependencies.channel, input.socketPath);
      } catch (probeError) {
        throw projectHostFailed(
          input.socketPath,
          "control-publication-check-failed",
          errorDetail(probeError),
          probeError,
        );
      }
      if (probe === "live") {
        throw controlPublicationFailed(input.socketPath, "address-in-use", errorDetail(error), {
          cause: error,
        });
      }
      if (probe === "missing") continue;
      if (recovered) {
        throw controlPublicationFailed(
          input.socketPath,
          "address-in-use",
          "the socket path conflicted again after stale recovery",
          { cause: error },
        );
      }
      let removal: ExactRemoval;
      try {
        removal = await removeSocketIfExact(
          input.dependencies.fs,
          input.socketPath,
          input.cleanupPath,
          identity(occupied),
        );
      } catch (recoveryError) {
        throw projectHostFailed(
          input.socketPath,
          "control-publication-check-failed",
          errorDetail(recoveryError),
          recoveryError,
        );
      }
      if (removal === "removed") recovered = true;
    }
  }
}

async function quarantineIfExact(
  fs: ControlFileSystem,
  path: string,
  quarantinePath: string,
  expected: UnixSocketFileIdentity,
): Promise<void> {
  if ((await lstatIfPresent(fs, quarantinePath)) !== undefined) {
    throw new Error(`cleanup quarantine is occupied: ${quarantinePath}`);
  }
  try {
    await fs.rename(path, quarantinePath);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return;
    throw error;
  }
  const quarantined = await fs.lstat(quarantinePath);
  if (sameIdentity(quarantined, expected) && quarantined.isSocket()) {
    await fs.unlink(quarantinePath);
    return;
  }
  if (quarantined.isDirectory()) {
    if ((await lstatIfPresent(fs, path)) !== undefined) {
      throw new Error(`cannot restore replaced directory because its path is occupied: ${path}`);
    }
    await fs.rename(quarantinePath, path);
    return;
  }
  await fs.link(quarantinePath, path);
  await fs.unlink(quarantinePath);
}

async function removeDirectoryIfExact(
  fs: ControlFileSystem,
  path: string,
  expected: UnixSocketFileIdentity,
): Promise<void> {
  const current = await lstatIfPresent(fs, path);
  if (current === undefined || !sameIdentity(current, expected) || !current.isDirectory()) return;
  try {
    await fs.rmdir(path);
  } catch (error) {
    if (errnoCode(error) !== "ENOTEMPTY" && errnoCode(error) !== "EEXIST") throw error;
  }
}

export async function removePublishedUnixSocket(input: {
  readonly socketPath: string;
  readonly publication: PublishedUnixSocketIdentity;
  readonly fs?: ControlFileSystem;
}): Promise<void> {
  const fs = input.fs ?? nodeControlFileSystem;
  const privateName = input.publication.privateDirectory.slice(
    dirname(input.publication.privateDirectory).length + 1,
  );
  const publicCleanupPath = join(dirname(input.socketPath), `.x${privateName.slice(1)}`);
  const backingCleanupPath = join(input.publication.privateDirectory, "x");
  let failure: unknown;
  try {
    await quarantineIfExact(
      fs,
      input.socketPath,
      publicCleanupPath,
      input.publication.socketIdentity,
    );
  } catch (error) {
    failure = error;
  }
  const privateStats = await lstatIfPresent(fs, input.publication.privateDirectory).catch(
    (error: unknown) => {
      failure ??= error;
      return undefined;
    },
  );
  if (
    privateStats !== undefined &&
    privateStats.isDirectory() &&
    sameIdentity(privateStats, input.publication.privateDirectoryIdentity)
  ) {
    try {
      await fs.chmod(input.publication.privateDirectory, 0o700);
      await quarantineIfExact(
        fs,
        input.publication.backingPath,
        backingCleanupPath,
        input.publication.backingIdentity,
      );
      await removeDirectoryIfExact(
        fs,
        input.publication.privateDirectory,
        input.publication.privateDirectoryIdentity,
      );
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure !== undefined) throw failure;
}

/**
 * Removes this prefix's private directories whose socket no listener holds. A thread or process
 * that ended without closing its socket (a crashed authoring Worker, a killed service) leaves its
 * directory locked (0500) around the bound socket; publication runs under the project's lease, so
 * no other service owns one. A live socket, and a directory whose socket is not bound yet, stay.
 * One it cannot remove stays too, for the next publication.
 */
async function removeStalePrivateDirectories(
  socketsDirectory: string,
  privatePrefix: string,
  dependencies: ControlServerDependencies,
): Promise<void> {
  const { fs } = dependencies;
  const name = new RegExp(`^\\.${privatePrefix}[0-9a-f]{8}$`, "u");
  for (const entry of await fs.readdir(socketsDirectory).catch(() => [])) {
    if (!name.test(entry)) continue;
    const privateDirectory = join(socketsDirectory, entry);
    const backingPath = join(privateDirectory, "s");
    try {
      const directory = await lstatIfPresent(fs, privateDirectory);
      const backing = await lstatIfPresent(fs, backingPath);
      if (
        directory?.isDirectory() !== true ||
        directory.isSymbolicLink() ||
        backing?.isSocket() !== true ||
        (await probeSocket(dependencies.channel, backingPath)) !== "stale"
      )
        continue;
      await fs.chmod(privateDirectory, 0o700);
      await quarantineIfExact(fs, backingPath, join(privateDirectory, "x"), identity(backing));
      await removeDirectoryIfExact(fs, privateDirectory, identity(directory));
    } catch {
      // Left for the next publication; nothing reads a stale directory.
    }
  }
}

export interface PublishedUnixSocketInput {
  readonly socketsDirectory: string;
  readonly socketPath: string;
  readonly privatePrefix: "c" | "a";
  readonly dependencies: ControlServerDependencies;
  readonly onConnection: (socket: Duplex) => void;
}

export async function startPublishedUnixSocket(
  input: PublishedUnixSocketInput,
): Promise<RunningUnixSocket> {
  const { socketsDirectory, socketPath, dependencies } = input;
  const actual = Buffer.byteLength(socketPath, "utf8");
  if (process.platform !== "win32" && actual > PROJECT_UNIX_SOCKET_PATH_MAX) {
    throw controlPublicationFailed(
      socketPath,
      "path-too-long",
      `socket path is ${actual} bytes; maximum is ${PROJECT_UNIX_SOCKET_PATH_MAX}`,
      { limit: PROJECT_UNIX_SOCKET_PATH_MAX, actual },
    );
  }
  await ensureSocketsDirectory(socketsDirectory, socketPath, dependencies.fs);
  await removeStalePrivateDirectories(socketsDirectory, input.privatePrefix, dependencies);
  const socketsDirectoryMode = (await dependencies.fs.lstat(socketsDirectory)).mode & 0o777;

  let token: string;
  try {
    token = dependencies.randomToken().slice(0, 8);
  } catch (error) {
    throw projectHostFailed(socketPath, "invalid-entropy", errorDetail(error), error);
  }
  if (!/^[0-9a-f]{8}$/u.test(token)) {
    throw projectHostFailed(socketPath, "invalid-entropy", "entropy returned an invalid token");
  }
  const privateDirectory = join(socketsDirectory, `.${input.privatePrefix}${token}`);
  const backingPath = join(privateDirectory, "s");
  const publicCleanupPath = join(socketsDirectory, `.x${input.privatePrefix}${token}`);
  const backingCleanupPath = join(privateDirectory, "x");
  let privateStats: Stats;
  try {
    await dependencies.fs.mkdir(privateDirectory, { mode: 0o700 });
    privateStats = await dependencies.fs.lstat(privateDirectory);
    if (!privateStats.isDirectory() || privateStats.isSymbolicLink()) {
      throw new Error("private socket directory is not a real directory");
    }
  } catch (error) {
    throw projectHostFailed(socketPath, "control-bind-failed", errorDetail(error), error);
  }
  const privateIdentity = identity(privateStats);
  const connections = new Set<Duplex>();
  let server: ChannelServer;
  try {
    // Every published listener (control, agent, PGlite worker) keeps an accepted connection
    // writable after the peer ends its request, so a reply can follow the client's end.
    server = await dependencies.channel.listen(backingPath, { allowHalfOpen: true }, (socket) => {
      connections.add(socket);
      socket.once("close", () => connections.delete(socket));
      input.onConnection(socket);
    });
  } catch (error) {
    await removeDirectoryIfExact(dependencies.fs, privateDirectory, privateIdentity).catch(
      () => undefined,
    );
    if (errnoCode(error) === "EADDRINUSE") {
      throw controlPublicationFailed(socketPath, "address-in-use", errorDetail(error), {
        cause: error,
      });
    }
    throw projectHostFailed(socketPath, "control-bind-failed", errorDetail(error), error);
  }

  const closeListenerWithParentLocks = async (): Promise<void> => {
    let failure: unknown;
    try {
      await dependencies.fs.chmod(privateDirectory, 0o500);
    } catch (error) {
      failure = error;
    }
    try {
      await dependencies.fs.chmod(socketsDirectory, 0o500);
    } catch (error) {
      failure ??= error;
    }
    for (const socket of connections) socket.destroy();
    try {
      await server.close();
    } catch (error) {
      failure ??= error;
    }
    try {
      await dependencies.fs.chmod(socketsDirectory, socketsDirectoryMode);
    } catch (error) {
      failure ??= error;
    }
    try {
      await dependencies.fs.chmod(privateDirectory, 0o700);
    } catch (error) {
      failure ??= error;
    }
    if (failure !== undefined) throw failure;
  };

  let backingIdentity: UnixSocketFileIdentity;
  try {
    const stats = await dependencies.fs.lstat(backingPath);
    if (!stats.isSocket() || stats.isSymbolicLink()) {
      throw new Error("bound backing path is not a socket");
    }
    backingIdentity = identity(stats);
  } catch (error) {
    await closeListenerWithParentLocks().catch(() => undefined);
    try {
      const cleanupStats = await lstatIfPresent(dependencies.fs, backingPath);
      if (cleanupStats?.isSocket() === true && !cleanupStats.isSymbolicLink()) {
        await quarantineIfExact(
          dependencies.fs,
          backingPath,
          backingCleanupPath,
          identity(cleanupStats),
        );
      }
      await removeDirectoryIfExact(dependencies.fs, privateDirectory, privateIdentity);
    } catch {
      // The original startup fault remains authoritative.
    }
    throw projectHostFailed(socketPath, "control-bind-failed", errorDetail(error), error);
  }

  const closeProtectedBacking = async (): Promise<void> => {
    await closeListenerWithParentLocks();
    await quarantineIfExact(dependencies.fs, backingPath, backingCleanupPath, backingIdentity);
    await removeDirectoryIfExact(dependencies.fs, privateDirectory, privateIdentity);
  };

  try {
    await publishSocket({
      dependencies,
      backingPath,
      socketPath,
      cleanupPath: publicCleanupPath,
    });
  } catch (error) {
    await closeProtectedBacking().catch(() => undefined);
    if (error instanceof ProjectDiagnosticError) throw error;
    const code = errnoCode(error);
    let reason: "address-in-use" | "occupied-path" | undefined;
    if (code === "EADDRINUSE") reason = "address-in-use";
    if (code === "EEXIST") {
      const occupied = await lstatIfPresent(dependencies.fs, socketPath).catch(() => undefined);
      reason = occupied?.isSocket() === true ? "address-in-use" : "occupied-path";
    }
    if (reason !== undefined) {
      throw controlPublicationFailed(socketPath, reason, errorDetail(error), { cause: error });
    }
    throw projectHostFailed(socketPath, "control-bind-failed", errorDetail(error), error);
  }

  let publishedStats: Stats;
  try {
    publishedStats = await dependencies.fs.lstat(socketPath);
  } catch (error) {
    await quarantineIfExact(dependencies.fs, socketPath, publicCleanupPath, backingIdentity).catch(
      () => undefined,
    );
    await closeProtectedBacking().catch(() => undefined);
    throw projectHostFailed(
      socketPath,
      "control-publication-check-failed",
      errorDetail(error),
      error,
    );
  }
  if (!publishedStats.isSocket() || !sameIdentity(publishedStats, backingIdentity)) {
    await quarantineIfExact(dependencies.fs, socketPath, publicCleanupPath, backingIdentity).catch(
      () => undefined,
    );
    await closeProtectedBacking().catch(() => undefined);
    throw projectHostFailed(
      socketPath,
      "control-publication-mismatch",
      "published socket does not match the bound socket",
    );
  }
  const publishedIdentity = identity(publishedStats);
  try {
    await dependencies.fs.chmod(privateDirectory, 0o500);
  } catch (error) {
    await quarantineIfExact(
      dependencies.fs,
      socketPath,
      publicCleanupPath,
      publishedIdentity,
    ).catch(() => undefined);
    await closeProtectedBacking().catch(() => undefined);
    throw projectHostFailed(socketPath, "control-cleanup-failed", errorDetail(error), error);
  }

  let closed = false;
  return Object.freeze({
    socketPath,
    publication: Object.freeze({
      socketIdentity: publishedIdentity,
      privateDirectory,
      privateDirectoryIdentity: privateIdentity,
      backingPath,
      backingIdentity,
    }),
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      let failure: unknown;
      try {
        await quarantineIfExact(dependencies.fs, socketPath, publicCleanupPath, publishedIdentity);
      } catch (error) {
        failure = error;
      }
      try {
        await closeProtectedBacking();
      } catch (error) {
        failure ??= error;
      }
      if (failure !== undefined) {
        if (failure instanceof ProjectDiagnosticError) throw failure;
        throw projectHostFailed(
          socketPath,
          "control-cleanup-failed",
          errorDetail(failure),
          failure,
        );
      }
    },
  });
}
