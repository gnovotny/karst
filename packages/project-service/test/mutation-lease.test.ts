import { afterEach, describe, expect, it } from "vitest";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acquireProjectMutationLease as acquireProjectMutationLeaseUntracked,
  nodeMutationLeaseFileSystem,
  verifyProjectMutationLease,
  type ProjectMutationLease,
  type ProjectMutationLeaseDependencies,
  type ProjectMutationLeaseRoot,
} from "../src/index.js";
import { projectMutationLeaseReleasedAfter } from "../src/mutation-lease.js";
import { SqliteAcceptedHistoryStore } from "../../authoring/src/accepted-project-history/sqlite-store.js";
import { openProjectAcceptedHistoryReadOnly } from "../src/accepted-history-read-only.js";
import type { ValidatedProjectRoot } from "../src/project-root.js";
import { nodeDuplexChannel } from "@karst/os/node";

const roots: string[] = [];
const leases: ProjectMutationLease[] = [];

afterEach(async () => {
  for (const lease of leases.splice(0).reverse()) {
    await lease.close().catch(() => undefined);
  }
  for (const root of roots) {
    const karst = join(root, ".karst");
    let names: string[] = [];
    try {
      names = await readdir(karst);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    for (const name of names) {
      if (name !== "claims" && !name.startsWith("claims.")) continue;
      const directory = join(karst, name);
      await chmod(directory, 0o700).catch(() => undefined);
      for (const entry of await readdir(directory).catch(() => [])) {
        if (entry.startsWith("."))
          await chmod(join(directory, entry), 0o700).catch(() => undefined);
      }
    }
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function projectRoot(prefix = "karst-mutation-lease-"): Promise<ProjectMutationLeaseRoot> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  const karstDirectory = join(root, ".karst");
  await mkdir(karstDirectory);
  return Object.freeze({ root, karstDirectory });
}

function dependencies(
  token: string,
  overrides: Partial<ProjectMutationLeaseDependencies> = {},
): ProjectMutationLeaseDependencies {
  return {
    fs: overrides.fs ?? nodeMutationLeaseFileSystem,
    channel: overrides.channel ?? nodeDuplexChannel,
    randomToken: overrides.randomToken ?? (() => token),
  };
}

async function acquireProjectMutationLease(
  project: ProjectMutationLeaseRoot,
  leaseDependencies: ProjectMutationLeaseDependencies,
): Promise<ProjectMutationLease> {
  const lease = await acquireProjectMutationLeaseUntracked(project, leaseDependencies);
  leases.push(lease);
  return lease;
}

async function staleSocket(path: string): Promise<void> {
  const directory = join(path, "..");
  await mkdir(directory, { recursive: true });
  const backing = join(directory, ".stale.sock");
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(backing, resolve);
  });
  await link(backing, path);
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
}

describe("Project Mutation Lease", () => {
  it("holds the project mutation lease for the complete read-only history lifetime", async () => {
    const root = await projectRoot();
    const project = root as ValidatedProjectRoot;
    const historyRoot = join(project.karstDirectory, "state", "accepted-history");
    SqliteAcceptedHistoryStore.create(historyRoot, {
      sessionId: "read-only-lifetime",
      walEpoch: "epoch",
      mode: "offline",
    }).close();

    const reader = await openProjectAcceptedHistoryReadOnly(project);
    await expect(
      acquireProjectMutationLeaseUntracked(project, dependencies("20202020")),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "held" } },
    });
    await reader.close();
    const successor = await acquireProjectMutationLease(project, dependencies("30303030"));
    expect((await lstat(successor.socketPath)).isSocket()).toBe(true);
    await successor.close();
  });

  it("binds the dedicated root-local socket with private permissions", async () => {
    const project = await projectRoot();
    const lease = await acquireProjectMutationLease(project, dependencies("11111111"));

    expect(lease.root).toBe(project.root);
    expect(lease.socketPath).toBe(join(project.karstDirectory, "claims/mutation.sock"));
    const socket = await lstat(lease.socketPath);
    expect(socket.isSocket()).toBe(true);
    expect({ dev: socket.dev, ino: socket.ino }).toEqual(lease.identity);
    expect(socket.mode & 0o777).toBe(0o600);
    expect((await lstat(join(project.karstDirectory, "claims"))).mode & 0o777).toBe(0o500);

    await lease.close();
  });

  it("keeps one writer after the claims directory is renamed", async () => {
    const project = await projectRoot();
    const first = await acquireProjectMutationLease(project, dependencies("12121212"));
    const claims = join(project.karstDirectory, "claims");
    await rename(claims, `${claims}.moved`);

    await expect(
      acquireProjectMutationLease(project, dependencies("13131313")),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { id: "resolve-project-mutation-lease", params: { reason: "held" } },
    });
    await expect(lstat(join(project.karstDirectory, "claims"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await first.close();
  });

  it("keeps a lease whose before-release close rejects, and releases after a clean one", async () => {
    const project = await projectRoot();
    const inner = await acquireProjectMutationLease(project, dependencies("44444444"));
    const order: string[] = [];
    const failure = new Error("history close failed");
    const kept = projectMutationLeaseReleasedAfter(inner, async () => {
      order.push("before-release");
      throw failure;
    });
    await expect(kept.close()).rejects.toBe(failure);
    // Not released: the lease still verifies and a contender is refused.
    await verifyProjectMutationLease(project, kept);
    await expect(
      acquireProjectMutationLeaseUntracked(project, dependencies("55555555")),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "held" } },
    });
    const released = projectMutationLeaseReleasedAfter(inner, async () => {
      order.push("clean close");
    });
    await released.close();
    expect(order).toEqual(["before-release", "clean close"]);
    await expect(lstat(inner.socketPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses a second live holder without stealing its socket", async () => {
    const project = await projectRoot();
    const first = await acquireProjectMutationLease(project, dependencies("22222222"));
    const identity = first.identity;
    const claimsDirectory = join(project.karstDirectory, "claims");
    let sharedDirectoryLocks = 0;
    const contenderFs = {
      ...nodeMutationLeaseFileSystem,
      async chmod(path: string, mode: number) {
        if (path === claimsDirectory && mode === 0o500) sharedDirectoryLocks += 1;
        return nodeMutationLeaseFileSystem.chmod(path, mode);
      },
    };

    await expect(
      acquireProjectMutationLease(project, dependencies("33333333", { fs: contenderFs })),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { id: "resolve-project-mutation-lease", params: { reason: "held" } },
    });
    expect(sharedDirectoryLocks).toBe(0);
    const current = await lstat(first.socketPath);
    expect({ dev: current.dev, ino: current.ino }).toEqual(identity);
    expect((await lstat(claimsDirectory)).mode & 0o777).toBe(0o500);
    await first.close();
    expect((await lstat(claimsDirectory)).mode & 0o777).toBe(0o700);
  });

  it("protects the live public claim from deletion or replacement until exact release", async () => {
    const project = await projectRoot();
    const first = await acquireProjectMutationLease(project, dependencies("23232323"));
    const claimsDirectory = join(project.karstDirectory, "claims");

    await expect(unlink(first.socketPath)).rejects.toMatchObject({ code: "EACCES" });
    await expect(writeFile(first.socketPath, "replacement", "utf8")).rejects.toMatchObject({
      code: expect.stringMatching(/EACCES|ENXIO/u),
    });
    await expect(
      acquireProjectMutationLease(project, dependencies("24242424")),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "held" } },
    });
    expect((await lstat(first.socketPath)).isSocket()).toBe(true);
    expect((await lstat(claimsDirectory)).mode & 0o777).toBe(0o500);

    // Even an operator-forced public-link deletion cannot hide the retained
    // live listener from a contender.
    await chmod(claimsDirectory, 0o700);
    await unlink(first.socketPath);
    await chmod(claimsDirectory, 0o500);
    await expect(
      acquireProjectMutationLease(project, dependencies("25252525")),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "held" } },
    });
    const privateName = (await readdir(claimsDirectory)).find((name) => name.startsWith(".m"));
    expect(privateName).toBeDefined();
    await chmod(claimsDirectory, 0o700);
    await link(join(claimsDirectory, privateName!, "s"), first.socketPath);
    await chmod(claimsDirectory, 0o500);
    expect(await lstat(first.socketPath)).toMatchObject(first.identity);

    await first.close();
    await expect(lstat(first.socketPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(claimsDirectory)).toEqual([]);
    expect((await lstat(claimsDirectory)).mode & 0o777).toBe(0o700);
  });

  it("recovers one refused stale socket after exact identity re-observation", async () => {
    const project = await projectRoot();
    const socketPath = join(project.karstDirectory, "claims/mutation.sock");
    await staleSocket(socketPath);
    const stale = await lstat(socketPath);

    const lease = await acquireProjectMutationLease(project, dependencies("44444444"));
    expect(lease.identity).not.toEqual({ dev: stale.dev, ino: stale.ino });
    expect((await lstat(socketPath)).isSocket()).toBe(true);
    await lease.close();
  });

  it("preserves a regular file occupying the lease path", async () => {
    const project = await projectRoot();
    const socketPath = join(project.karstDirectory, "claims/mutation.sock");
    await mkdir(join(project.karstDirectory, "claims"));
    await writeFile(socketPath, "operator data", "utf8");

    await expect(
      acquireProjectMutationLease(project, dependencies("55555555")),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "occupied-path" } },
    });
    expect(await readFile(socketPath, "utf8")).toBe("operator data");
  });

  it("preserves a symlink occupying the lease path", async () => {
    const project = await projectRoot();
    const claims = join(project.karstDirectory, "claims");
    const socketPath = join(claims, "mutation.sock");
    await mkdir(claims);
    await writeFile(join(project.root, "foreign"), "foreign", "utf8");
    await symlink(join(project.root, "foreign"), socketPath);

    await expect(
      acquireProjectMutationLease(project, dependencies("66666666")),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "occupied-path" } },
    });
    expect((await lstat(socketPath)).isSymbolicLink()).toBe(true);
  });

  it("refuses and preserves a replacement introduced during stale recovery", async () => {
    const project = await projectRoot();
    const socketPath = join(project.karstDirectory, "claims/mutation.sock");
    await staleSocket(socketPath);
    let publicObservations = 0;
    const racingFs = {
      ...nodeMutationLeaseFileSystem,
      async lstat(path: string) {
        if (path === socketPath) {
          publicObservations += 1;
          if (publicObservations === 3) {
            await unlink(path);
            await writeFile(path, "replacement", "utf8");
          }
        }
        return nodeMutationLeaseFileSystem.lstat(path);
      },
    };

    await expect(
      acquireProjectMutationLease(project, dependencies("77777777", { fs: racingFs })),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "identity-changed" } },
    });
    expect(await readFile(socketPath, "utf8")).toBe("replacement");
  });

  it("preserves a replacement at release and reports uncertain cleanup", async () => {
    const project = await projectRoot();
    const lease = await acquireProjectMutationLease(project, dependencies("88888888"));
    const claims = join(project.karstDirectory, "claims");
    await chmod(claims, 0o700);
    await unlink(lease.socketPath);
    await writeFile(lease.socketPath, "replacement", "utf8");
    await chmod(claims, 0o500);

    await expect(lease.close()).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_HOST_FAILED",
      repair: { params: { reason: "cleanup-failed" } },
    });
    expect(await readFile(lease.socketPath, "utf8")).toBe("replacement");
  });

  it("never overwrites a newer path while restoring a quarantined replacement", async () => {
    const project = await projectRoot();
    const socketPath = join(project.karstDirectory, "claims/mutation.sock");
    const quarantinePath = join(project.karstDirectory, "claims/.x89898989");
    let injected = false;
    const racingFs = {
      ...nodeMutationLeaseFileSystem,
      async rename(oldPath: string, newPath: string) {
        if (oldPath === socketPath && newPath === quarantinePath && !injected) {
          injected = true;
          await unlink(socketPath);
          await writeFile(socketPath, "first replacement", "utf8");
          await nodeMutationLeaseFileSystem.rename(oldPath, newPath);
          await writeFile(socketPath, "newer replacement", "utf8");
          return;
        }
        return nodeMutationLeaseFileSystem.rename(oldPath, newPath);
      },
    };
    const lease = await acquireProjectMutationLease(
      project,
      dependencies("89898989", { fs: racingFs }),
    );

    await expect(lease.close()).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_HOST_FAILED",
      repair: { params: { reason: "cleanup-failed" } },
    });
    expect(await readFile(socketPath, "utf8")).toBe("newer replacement");
    expect(await readFile(quarantinePath, "utf8")).toBe("first replacement");
  });

  it("restores a raced replacement directory from quarantine", async () => {
    const project = await projectRoot();
    const socketPath = join(project.karstDirectory, "claims/mutation.sock");
    const quarantinePath = join(project.karstDirectory, "claims/.x8a8a8a8a");
    let injected = false;
    const racingFs = {
      ...nodeMutationLeaseFileSystem,
      async rename(oldPath: string, newPath: string) {
        if (oldPath === socketPath && newPath === quarantinePath && !injected) {
          injected = true;
          await unlink(socketPath);
          await mkdir(socketPath);
        }
        return nodeMutationLeaseFileSystem.rename(oldPath, newPath);
      },
    };
    const lease = await acquireProjectMutationLease(
      project,
      dependencies("8a8a8a8a", { fs: racingFs }),
    );

    await expect(lease.close()).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_HOST_FAILED",
      repair: { params: { reason: "cleanup-failed" } },
    });
    expect((await lstat(socketPath)).isDirectory()).toBe(true);
    await expect(lstat(quarantinePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("makes successful release idempotent and removes only owned private state", async () => {
    const project = await projectRoot();
    const lease = await acquireProjectMutationLease(project, dependencies("99999999"));
    await lease.close();
    await expect(lease.close()).resolves.toBeUndefined();
    await expect(lstat(lease.socketPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(join(project.karstDirectory, "claims"))).toEqual([]);
  });

  it("lets independent canonical roots hold leases at the same time", async () => {
    const firstProject = await projectRoot();
    const secondProject = await projectRoot();
    const first = await acquireProjectMutationLease(firstProject, dependencies("aaaaaaaa"));
    const second = await acquireProjectMutationLease(secondProject, dependencies("bbbbbbbb"));

    expect(first.socketPath).not.toBe(second.socketPath);
    expect((await lstat(first.socketPath)).isSocket()).toBe(true);
    expect((await lstat(second.socketPath)).isSocket()).toBe(true);
    await second.close();
    await first.close();
  });

  it("makes close terminal when public cleanup fails and permits exact stale recovery", async () => {
    const project = await projectRoot();
    const socketPath = join(project.karstDirectory, "claims/mutation.sock");
    const failingFs = {
      ...nodeMutationLeaseFileSystem,
      async rename(oldPath: string, newPath: string) {
        if (oldPath === socketPath) {
          const error = new Error("cleanup denied") as NodeJS.ErrnoException;
          error.code = "EACCES";
          throw error;
        }
        return nodeMutationLeaseFileSystem.rename(oldPath, newPath);
      },
    };
    const lease = await acquireProjectMutationLease(
      project,
      dependencies("cccccccc", { fs: failingFs }),
    );

    await expect(lease.close()).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_HOST_FAILED",
      fault: "system",
      repair: { params: { reason: "cleanup-failed" } },
    });
    expect((await lstat(socketPath)).isSocket()).toBe(true);

    const successor = await acquireProjectMutationLease(project, dependencies("cfcfcfcf"));
    expect((await lstat(successor.socketPath)).isSocket()).toBe(true);
    await successor.close();
  });

  it("preserves a replacement directory at the private backing path", async () => {
    const project = await projectRoot();
    const lease = await acquireProjectMutationLease(project, dependencies("cdcdcdcd"));
    const claims = join(project.karstDirectory, "claims");
    const privateName = (await readdir(claims)).find((name) => name.startsWith(".m"));
    expect(privateName).toBeDefined();
    const privateDirectory = join(claims, privateName!);
    const backingPath = join(privateDirectory, "s");
    await chmod(privateDirectory, 0o700);
    await unlink(backingPath);
    await mkdir(backingPath);
    await chmod(privateDirectory, 0o500);

    await expect(lease.close()).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_HOST_FAILED",
      repair: { params: { reason: "cleanup-failed" } },
    });
    expect((await lstat(backingPath)).isDirectory()).toBe(true);
  });

  it("preserves a replacement file at the private backing path", async () => {
    const project = await projectRoot();
    const lease = await acquireProjectMutationLease(project, dependencies("cececece"));
    const claims = join(project.karstDirectory, "claims");
    const privateName = (await readdir(claims)).find((name) => name.startsWith(".m"));
    expect(privateName).toBeDefined();
    const privateDirectory = join(claims, privateName!);
    const backingPath = join(privateDirectory, "s");
    await chmod(privateDirectory, 0o700);
    await unlink(backingPath);
    await writeFile(backingPath, "private replacement", "utf8");
    await chmod(privateDirectory, 0o500);

    await expect(lease.close()).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_HOST_FAILED",
      repair: { params: { reason: "cleanup-failed" } },
    });
    expect(await readFile(backingPath, "utf8")).toBe("private replacement");
  });

  it("bounds conflicts when the occupied public path keeps disappearing", async () => {
    const project = await projectRoot();
    const socketPath = join(project.karstDirectory, "claims/mutation.sock");
    let conflicts = 0;
    const conflictingFs = {
      ...nodeMutationLeaseFileSystem,
      async link(existingPath: string, newPath: string) {
        if (newPath === socketPath) {
          conflicts += 1;
          const error = new Error("synthetic conflict") as NodeJS.ErrnoException;
          error.code = "EEXIST";
          throw error;
        }
        return nodeMutationLeaseFileSystem.link(existingPath, newPath);
      },
    };

    await expect(
      acquireProjectMutationLease(project, dependencies("c1c1c1c1", { fs: conflictingFs })),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "identity-changed" } },
    });
    expect(conflicts).toBe(8);
  });

  it("maps entropy and transport construction failures to coded host diagnostics", async () => {
    const project = await projectRoot();
    await expect(
      acquireProjectMutationLease(
        project,
        dependencies("edededed", {
          randomToken: () => {
            throw new Error("entropy unavailable");
          },
        }),
      ),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_HOST_FAILED",
      fault: "system",
      repair: { params: { reason: "invalid-entropy" } },
    });
    await expect(
      acquireProjectMutationLease(
        project,
        dependencies("efefefef", {
          channel: {
            ...nodeDuplexChannel,
            listen: async () => {
              throw new Error("transport unavailable");
            },
          },
        }),
      ),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_HOST_FAILED",
      fault: "system",
      repair: { params: { reason: "bind-failed" } },
    });
  });

  it("preserves a regular file occupying the claims directory", async () => {
    const project = await projectRoot();
    const claims = join(project.karstDirectory, "claims");
    await writeFile(claims, "operator data", "utf8");

    await expect(
      acquireProjectMutationLease(project, dependencies("f0f0f0f0")),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "occupied-path" } },
    });
    expect(await readFile(claims, "utf8")).toBe("operator data");
  });

  it("holds and recovers an exact lease for a long canonical project path", async () => {
    const project = await projectRoot();
    const longRoot = join(project.root, "x".repeat(120));
    const longProject = { root: longRoot, karstDirectory: join(longRoot, ".karst") };
    await mkdir(longProject.karstDirectory, { recursive: true });
    const first = await acquireProjectMutationLease(longProject, dependencies("dddddddd"));
    roots.push(join(first.socketPath, "../.."));
    expect(first.root).toBe(longRoot);
    expect(Buffer.byteLength(first.socketPath)).toBeLessThanOrEqual(107);
    expect(await lstat(first.socketPath)).toMatchObject(first.identity);
    await expect(
      acquireProjectMutationLease(longProject, dependencies("dadadada")),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "held" } },
    });
    await first.close();
    await staleSocket(first.socketPath);
    const successor = await acquireProjectMutationLease(longProject, dependencies("dbdbdbdb"));
    expect(successor.socketPath).toBe(first.socketPath);
    await successor.close();
    await expect(lstat(first.socketPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(join(first.socketPath, ".."))).toEqual([]);
    expect((await lstat(longProject.karstDirectory)).isDirectory()).toBe(true);
  });

  it("keeps compact leases for distinct long roots independent", async () => {
    const parent = await projectRoot();
    const firstRoot = join(parent.root, "a".repeat(120));
    const secondRoot = join(parent.root, "b".repeat(120));
    for (const root of [firstRoot, secondRoot])
      await mkdir(join(root, ".karst"), { recursive: true });
    const first = await acquireProjectMutationLease(
      { root: firstRoot, karstDirectory: join(firstRoot, ".karst") },
      dependencies("dcdcdcdc"),
    );
    roots.push(join(first.socketPath, "../.."));
    const second = await acquireProjectMutationLease(
      { root: secondRoot, karstDirectory: join(secondRoot, ".karst") },
      dependencies("dededede"),
    );
    roots.push(join(second.socketPath, "../.."));
    expect(first.socketPath).not.toBe(second.socketPath);
    await first.close();
    expect(await lstat(second.socketPath)).toMatchObject(second.identity);
    await second.close();
  });

  it("refuses a symlinked claims directory without following it", async () => {
    const project = await projectRoot();
    const foreign = await projectRoot("karst-mutation-foreign-");
    const claims = join(project.karstDirectory, "claims");
    await symlink(foreign.root, claims, "dir");

    await expect(
      acquireProjectMutationLease(project, dependencies("eeeeeeee")),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "occupied-path" } },
    });
    expect(await readdir(foreign.root)).toEqual([".karst"]);
  });
});
