import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  openSqliteDatabaseSource,
  SQLITE_DATABASE_APPLICATION_ID,
  SQLITE_DATABASE_FORMAT,
} from "@karst/app-host/sqlite-database";
import { afterEach, describe, expect, it } from "vitest";

import type { ProjectInstanceId } from "../src/project-lifecycle.js";

import { nodeAtomicFileSystem, type AtomicFileSystem } from "../src/atomic-store.js";
import {
  acquireProjectMutationLease,
  type ProjectMutationLease,
  type ProjectMutationLeaseRoot,
} from "../src/mutation-lease.js";
import {
  FsManagedPostgresStateStore,
  ManagedPostgresInfrastructure,
  MemoryManagedPostgresSecretStore,
  type ManagedPostgresDockerPort,
} from "../src/managed-postgres.js";
import { managedPostgresStatePath } from "../src/database-retention.js";
import type { ValidatedProjectRoot } from "../src/project-root.js";
import {
  FsPgliteInfrastructureStore,
  pgliteInfrastructureStatePath,
  type PgliteInfrastructureStateV1,
} from "../src/pglite-infrastructure.js";
import {
  ProjectInstanceIdentityError,
  ProjectInstanceIdentityOwner,
  projectInstanceIdentityPath,
  type ProjectDatabaseKind,
  type ProjectInstanceIdentityOptions,
} from "../src/project-instance-identity.js";

const cleanup: string[] = [];
const leases: ProjectMutationLease[] = [];

afterEach(async () => {
  for (const lease of leases.splice(0).reverse()) await lease.close().catch(() => undefined);
  for (const path of cleanup.splice(0).reverse()) await rm(path, { recursive: true, force: true });
});

const MINTED = "local-app:minted" as ProjectInstanceId;
const PGLITE = "local-app:pglite" as ProjectInstanceId;

async function project(): Promise<{
  readonly root: ProjectMutationLeaseRoot;
  readonly lease: ProjectMutationLease;
}> {
  const directory = await mkdtemp(join(tmpdir(), "karst-project-instance-"));
  cleanup.push(directory);
  const root: ProjectMutationLeaseRoot = Object.freeze({
    root: directory,
    karstDirectory: join(directory, ".karst"),
  });
  await mkdir(root.karstDirectory, { recursive: true });
  const lease = await acquireProjectMutationLease(root);
  leases.push(lease);
  return { root, lease };
}

function owner(
  at: { readonly root: ProjectMutationLeaseRoot; readonly lease: ProjectMutationLease },
  options: Partial<ProjectInstanceIdentityOptions> = {},
): ProjectInstanceIdentityOwner {
  return new ProjectInstanceIdentityOwner(at.root, at.lease, {
    database: "pglite",
    mint: { mintLocalAppId: async () => MINTED },
    ...options,
  });
}

/**
 * A real managed Postgres state record, written by the managed Postgres
 * infrastructure itself (prepared phase; no Docker resources exist).
 */
async function writeManagedPostgresRecord(
  root: ProjectMutationLeaseRoot,
  projectInstanceId: ProjectInstanceId,
): Promise<void> {
  const project = Object.freeze({
    root: root.root,
    karstDirectory: root.karstDirectory,
    configuration: Object.freeze({
      data: Object.freeze({ database: Object.freeze({ kind: "postgres-managed" as const }) }),
    }),
  }) as unknown as ValidatedProjectRoot;
  const docker = { discover: async () => [] } as unknown as ManagedPostgresDockerPort;
  await new ManagedPostgresInfrastructure({
    project,
    environment: "local",
    docker,
    store: new FsManagedPostgresStateStore(managedPostgresStatePath(root.karstDirectory)),
    secretStore: new MemoryManagedPostgresSecretStore(),
    mintProjectInstanceId: () => projectInstanceId,
  }).manifest();
  expect(
    (await new FsManagedPostgresStateStore(managedPostgresStatePath(root.karstDirectory)).read())
      ?.projectInstanceId,
  ).toBe(projectInstanceId);
}

const postgres = { database: "postgres-managed" as ProjectDatabaseKind };

/** A real stopped PGlite infrastructure record, written through its own codec. */
async function writePgliteRecord(
  root: ProjectMutationLeaseRoot,
  projectInstanceId: ProjectInstanceId,
): Promise<void> {
  const state: PgliteInfrastructureStateV1 = {
    revision: 1,
    generation: 1,
    projectRoot: ".",
    projectInstanceId,
    dataDirectory: {
      resourceId: "pglite-infrastructure:data-directory",
      path: ".karst/runtime/pglite",
      identity: { dev: 1, ino: 2, mode: 0o040000 },
    },
    incarnation: 0,
    phase: { kind: "stopped" },
  };
  expect(
    await new FsPgliteInfrastructureStore(
      pgliteInfrastructureStatePath(root.karstDirectory),
    ).create(state),
  ).toBe("created");
}

const SQLITE = "local-app:sqlite" as ProjectInstanceId;
const sqlite = { database: "sqlite" as ProjectDatabaseKind };
const sqliteFile = (root: ProjectMutationLeaseRoot) => join(root.karstDirectory, "runtime/sqlite");
const runtimeEntries = async (root: ProjectMutationLeaseRoot) =>
  (await readdir(join(root.karstDirectory, "runtime"))).sort();

/** A SQLite database file as a native open claims it for `projectInstanceId`. */
async function writeSqliteFile(
  root: ProjectMutationLeaseRoot,
  projectInstanceId: ProjectInstanceId,
): Promise<void> {
  await mkdir(join(root.karstDirectory, "runtime"), { recursive: true });
  (await openSqliteDatabaseSource({ path: sqliteFile(root), projectInstanceId })).close();
}

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ProjectInstanceIdentityError);
  return (error as ProjectInstanceIdentityError).diagnostic;
}

describe("Project Instance Identity", () => {
  it("mints and records an identity on a fresh project", async () => {
    const at = await project();
    expect(await owner(at).resolve()).toBe(MINTED);
    const bytes = await readFile(projectInstanceIdentityPath(at.root.karstDirectory), "utf8");
    expect(bytes).toContain('"kind":"project-instance-identity"');
    expect(bytes).toContain(MINTED);
  });

  it("adopts the id the PGlite infrastructure record already persisted", async () => {
    const at = await project();
    await writePgliteRecord(at.root, PGLITE);
    let minted = 0;
    const resolved = await owner(at, {
      mint: {
        mintLocalAppId: async () => {
          minted += 1;
          return MINTED;
        },
      },
    }).resolve();
    expect(resolved).toBe(PGLITE);
    expect(minted).toBe(0);
  });

  it("returns the recorded id idempotently across reopen", async () => {
    const at = await project();
    expect(await owner(at).resolve()).toBe(MINTED);
    const before = await readFile(projectInstanceIdentityPath(at.root.karstDirectory));
    // A reopened owner with a different mint never remints.
    const reopened = owner(at, { mint: { mintLocalAppId: async () => "local-app:other" } });
    expect(await reopened.resolve()).toBe(MINTED);
    expect(await reopened.resolve()).toBe(MINTED);
    expect(await readFile(projectInstanceIdentityPath(at.root.karstDirectory))).toEqual(before);
    // A PGlite record created later with the owner's id agrees.
    await writePgliteRecord(at.root, MINTED);
    expect(await reopened.resolve()).toBe(MINTED);
  });

  it("refuses a PGlite record that names another instance", async () => {
    const at = await project();
    expect(await owner(at).resolve()).toBe(MINTED);
    await writePgliteRecord(at.root, PGLITE);
    expect(await refusal(owner(at).resolve())).toEqual({
      code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
      fault: "system",
      message: expect.stringContaining("project-instance-mismatch"),
      repair: {
        id: "report-system-fault",
        params: { phase: "identity", reason: "project-instance-mismatch", localAppId: MINTED },
      },
    });
  });

  it("refuses a malformed identity record and an invalid mint", async () => {
    const at = await project();
    await mkdir(join(at.root.karstDirectory, "state"), { recursive: true });
    await writeFile(
      projectInstanceIdentityPath(at.root.karstDirectory),
      '{"projectInstanceId":"x"}\n',
    );
    expect(await refusal(owner(at).resolve())).toMatchObject({
      repair: { params: { reason: "malformed-project-instance-record" } },
    });

    const fresh = await project();
    expect(
      await refusal(owner(fresh, { mint: { mintLocalAppId: async () => "not-an-id" } }).resolve()),
    ).toMatchObject({ repair: { params: { reason: "identity-mint-port-failed" } } });
  });

  it("adopts and compares the managed Postgres record in a postgres-managed project", async () => {
    const at = await project();
    await writeManagedPostgresRecord(at.root, PGLITE);
    expect(await owner(at, postgres).resolve()).toBe(PGLITE);

    const other = await project();
    expect(await owner(other, postgres).resolve()).toBe(MINTED);
    await writeManagedPostgresRecord(other.root, PGLITE);
    expect(await refusal(owner(other, postgres).resolve())).toMatchObject({
      message: expect.stringContaining("postgres-managed"),
      repair: {
        params: { phase: "identity", reason: "project-instance-mismatch", localAppId: MINTED },
      },
    });
  });

  it("ignores a leftover record of the database kind the project does not use", async () => {
    // A valid PGlite record naming another instance, in a postgres-managed project.
    const at = await project();
    await writePgliteRecord(at.root, PGLITE);
    expect(await owner(at, postgres).resolve()).toBe(MINTED);
    expect(await owner(at, postgres).resolve()).toBe(MINTED);

    // An undecodable PGlite record neither fails a postgres-managed project nor passes a pglite one.
    const torn = await project();
    await mkdir(join(torn.root.karstDirectory, "state", "lifecycle"), { recursive: true });
    await writeFile(pgliteInfrastructureStatePath(torn.root.karstDirectory), "not a record\n");
    expect(await owner(torn, postgres).resolve()).toBe(MINTED);
    expect(await refusal(owner(torn).resolve())).toMatchObject({
      repair: { params: { reason: "database-record-unreadable" } },
    });

    // A managed Postgres record is likewise ignored by a pglite project.
    const pglite = await project();
    await writeManagedPostgresRecord(pglite.root, PGLITE);
    expect(await owner(pglite).resolve()).toBe(MINTED);
  });

  it("keeps the prior durable state when the first write is torn", async () => {
    const at = await project();
    await writePgliteRecord(at.root, PGLITE);
    const torn: AtomicFileSystem = {
      ...nodeAtomicFileSystem,
      async publishNoReplace() {
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      },
    };
    expect(await refusal(owner(at, { fileSystem: torn }).resolve())).toMatchObject({
      repair: { params: { reason: "project-instance-write-failed", localAppId: PGLITE } },
    });
    await expect(
      readFile(projectInstanceIdentityPath(at.root.karstDirectory)),
    ).rejects.toMatchObject({ code: "ENOENT" });
    // The PGlite record is untouched, and the next resolve adopts it.
    expect(
      (
        await new FsPgliteInfrastructureStore(
          pgliteInfrastructureStatePath(at.root.karstDirectory),
        ).read()
      )?.projectInstanceId,
    ).toBe(PGLITE);
    expect(await owner(at).resolve()).toBe(PGLITE);
  });

  describe("in a sqlite project", () => {
    it("adopts the id the database file names, and changes nothing in the file", async () => {
      const at = await project();
      await writeSqliteFile(at.root, SQLITE);
      const before = await readFile(sqliteFile(at.root));
      let minted = 0;
      const resolved = await owner(at, {
        ...sqlite,
        mint: {
          mintLocalAppId: async () => {
            minted += 1;
            return MINTED;
          },
        },
      }).resolve();
      expect(resolved).toBe(SQLITE);
      expect(minted).toBe(0);
      expect(await readFile(projectInstanceIdentityPath(at.root.karstDirectory), "utf8")).toContain(
        SQLITE,
      );
      expect(await readFile(sqliteFile(at.root))).toEqual(before);
      expect(await runtimeEntries(at.root)).toEqual(["sqlite"]);
      // The file opens for the adopted id.
      (
        await openSqliteDatabaseSource({ path: sqliteFile(at.root), projectInstanceId: resolved })
      ).close();
    });

    it("adopts the id a file's WAL holds, as a copy taken while a writer had it open", async () => {
      const at = await project();
      const source = join(at.root.root, "source.sqlite");
      const writer = new DatabaseSync(source);
      writer.exec("PRAGMA journal_mode=WAL");
      writer.exec("PRAGMA wal_autocheckpoint=0");
      writer.exec(`PRAGMA application_id=${SQLITE_DATABASE_APPLICATION_ID}`);
      writer.exec(`PRAGMA user_version=${SQLITE_DATABASE_FORMAT}`);
      writer.exec(
        "create table karst_control (key text primary key not null, value) without rowid",
      );
      writer
        .prepare("insert into karst_control (key, value) values (?, ?)")
        .run("project-instance", SQLITE);
      await mkdir(join(at.root.karstDirectory, "runtime"), { recursive: true });
      await copyFile(source, sqliteFile(at.root));
      await copyFile(`${source}-wal`, `${sqliteFile(at.root)}-wal`);
      writer.close();
      expect(await owner(at, sqlite).resolve()).toBe(SQLITE);
    });

    it("mints with no file, and with a file that names no project", async () => {
      const absent = await project();
      expect(await owner(absent, sqlite).resolve()).toBe(MINTED);

      // A Karst file without its row or whose row holds no id, another program's file, and another
      // format: the open refuses each with its own reason, so none names an id to adopt.
      for (const change of [
        "delete from karst_control where key = 'project-instance'",
        "update karst_control set value = 'not an id' where key = 'project-instance'",
        "PRAGMA application_id=7",
        `PRAGMA user_version=${SQLITE_DATABASE_FORMAT + 1}`,
      ]) {
        const at = await project();
        await writeSqliteFile(at.root, SQLITE);
        const direct = new DatabaseSync(sqliteFile(at.root));
        direct.exec(change);
        direct.close();
        const before = await readFile(sqliteFile(at.root));
        expect(await owner(at, sqlite).resolve()).toBe(MINTED);
        expect(await readFile(sqliteFile(at.root))).toEqual(before);
      }
      const unclaimed = await project();
      await mkdir(join(unclaimed.root.karstDirectory, "runtime"), { recursive: true });
      await writeFile(sqliteFile(unclaimed.root), "");
      expect(await owner(unclaimed, sqlite).resolve()).toBe(MINTED);
    });

    it("refuses, minting nothing, a database file it cannot read", async () => {
      // A directory at the file's path, a file at `.karst/runtime`, and a Karst file whose schema
      // page is corrupt: each names the file and the failure, and no record is written.
      const directory = await project();
      await mkdir(sqliteFile(directory.root), { recursive: true });
      const notDirectory = await project();
      await writeFile(join(notDirectory.root.karstDirectory, "runtime"), "a file\n");
      const corrupt = await project();
      await writeSqliteFile(corrupt.root, SQLITE);
      const bytes = await readFile(sqliteFile(corrupt.root));
      bytes.fill(0xff, 100, 200);
      await writeFile(sqliteFile(corrupt.root), bytes);
      for (const [at, failure] of [
        [directory, "is not a regular file"],
        [notDirectory, "ENOTDIR"],
        [corrupt, "malformed"],
      ] as const) {
        expect(await refusal(owner(at, sqlite).resolve()), failure).toMatchObject({
          message: expect.stringMatching(
            new RegExp(`\\.karst/runtime/sqlite could not be read: .*${failure}`),
          ),
          repair: { params: { reason: "database-record-unreadable" } },
        });
        await expect(
          readFile(projectInstanceIdentityPath(at.root.karstDirectory)),
        ).rejects.toMatchObject({ code: "ENOENT" });
      }
    });

    it("mints for a file that is not SQLite, which the open then refuses as foreign", async () => {
      const at = await project();
      await mkdir(join(at.root.karstDirectory, "runtime"), { recursive: true });
      const text = "this is not a database, and it is long enough to read a header from".repeat(4);
      await writeFile(sqliteFile(at.root), text);
      expect(await owner(at, sqlite).resolve()).toBe(MINTED);
      expect(await readFile(sqliteFile(at.root), "utf8")).toBe(text);
      expect(await runtimeEntries(at.root)).toEqual(["sqlite"]);
      await expect(
        openSqliteDatabaseSource({ path: sqliteFile(at.root), projectInstanceId: MINTED }),
      ).rejects.toMatchObject({
        code: "KST_SQLITE_FILE_REFUSED",
        repair: { params: { reason: "foreign" } },
      });
    });

    it("leaves a file naming another id under an existing record to the open's other-project", async () => {
      const at = await project();
      expect(await owner(at, sqlite).resolve()).toBe(MINTED);
      await writeSqliteFile(at.root, SQLITE);
      expect(await owner(at, sqlite).resolve()).toBe(MINTED);
      await expect(
        openSqliteDatabaseSource({ path: sqliteFile(at.root), projectInstanceId: MINTED }),
      ).rejects.toMatchObject({
        code: "KST_SQLITE_FILE_REFUSED",
        repair: { params: { reason: "other-project" } },
      });
    });
  });
});
