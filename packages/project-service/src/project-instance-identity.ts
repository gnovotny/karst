/**
 * Project Instance Identity owner.
 *
 * One durable record, `.karst/state/project-instance.json`, names the local
 * Project Instance. The value reuses `LocalAppId` semantics and grammar. It is
 * ignored project state: a clone does not carry it and so becomes a different
 * instance.
 *
 * `resolve()` under the Project Mutation Lease:
 *
 * - record present: return it. A PGlite or managed Postgres record naming
 *   another id refuses (KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN, `phase: "identity"`);
 *   nothing is reminted. A SQLite file naming another id is left to its open,
 *   which refuses it KST_SQLITE_FILE_REFUSED `other-project`.
 * - record absent: adopt the id the database record already persisted, or
 *   mint one when there is none; write it create-only and durably; return it.
 *
 * "The database record" is the record of the configured database kind only:
 * the PGlite infrastructure record for `pglite`, the managed Postgres state
 * record for `postgres-managed`, each read through its own codec, and for
 * `sqlite` the database file's own `project-instance` row, read without
 * changing the file. A leftover record of another kind is not this project's
 * database and is ignored.
 * The configured database lifecycle receives the resolved id through its
 * `mintProjectInstanceId` option, so a record it creates later names the same
 * instance. The browser-profile stores (PGlite and SQLite) are not covered: each keeps its own id in an
 * IndexedDB registry.
 *
 * Every failure is `ProjectInstanceIdentityError` carrying a KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN system
 * diagnostic. A write that did not land leaves the record absent; nothing was
 * returned from it, so a later resolve starts over from durable state.
 */
import { dirname, join } from "node:path";

import {
  mintProjectInstanceId,
  parseProjectInstanceId,
  PROJECT_LIFECYCLE_FAILURE_CODE,
  type ProjectInstanceId,
  type ProjectInstanceIdentityMintPort,
} from "./project-lifecycle.js";

import {
  AtomicRecordError,
  AtomicWriteError,
  FsAtomicEnvelopeStore,
  exactOwnRecord,
  nodeAtomicFileSystem,
  type AtomicEnvelopeCodec,
  type AtomicEnvelopeStoreOptions,
  type AtomicFileSystem,
} from "./atomic-store.js";
import {
  nodeProjectMutationLeaseDependencies,
  underExactMutationLease,
  verifyProjectMutationLease,
  type ProjectMutationLease,
  type ProjectMutationLeaseDependencies,
  type ProjectMutationLeaseRoot,
} from "./mutation-lease.js";
import { managedPostgresStatePath } from "./database-retention.js";
import { FsManagedPostgresStateStore } from "./managed-postgres.js";
import {
  FsPgliteInfrastructureStore,
  pgliteInfrastructureStatePath,
} from "./pglite-infrastructure.js";
import { SQLITE_DATABASE_RELATIVE_PATH } from "./pglite-runtime-manifest.js";
import { readSqliteDatabaseFileIdentity } from "./sqlite-infrastructure.js";

const PROJECT_INSTANCE_IDENTITY_FILE = "state/project-instance.json" as const;

const WRITE_NAMESPACE = "project-instance-identity" as const;

type ProjectInstanceIdentityFaultReason =
  /** The configured database's record names a different Project Instance. */
  | "project-instance-mismatch"
  /** `.karst/state/project-instance.json` does not decode. */
  | "malformed-project-instance-record"
  /** The configured database's record exists but does not decode. */
  | "database-record-unreadable"
  | "identity-mint-port-failed"
  /** The first write did not settle; the record stays absent. */
  | "project-instance-write-failed";

export interface ProjectInstanceIdentityDiagnostic {
  readonly code: typeof PROJECT_LIFECYCLE_FAILURE_CODE;
  readonly fault: "system";
  readonly message: string;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly phase: "identity";
      readonly reason: ProjectInstanceIdentityFaultReason;
      readonly localAppId?: ProjectInstanceId;
    };
  };
}

export class ProjectInstanceIdentityError extends Error {
  constructor(
    readonly diagnostic: ProjectInstanceIdentityDiagnostic,
    options?: { readonly cause?: unknown },
  ) {
    super(`${diagnostic.code}: ${diagnostic.message}`, options);
    this.name = "ProjectInstanceIdentityError";
  }
}

function identityFault(
  reason: ProjectInstanceIdentityFaultReason,
  message: string,
  localAppId?: ProjectInstanceId,
  cause?: unknown,
): ProjectInstanceIdentityError {
  return new ProjectInstanceIdentityError(
    Object.freeze({
      code: PROJECT_LIFECYCLE_FAILURE_CODE,
      fault: "system" as const,
      message: `Project Instance Identity refused (${reason}): ${message}`,
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({
          phase: "identity" as const,
          reason,
          ...(localAppId === undefined ? {} : { localAppId }),
        }),
      }),
    }),
    cause === undefined ? undefined : { cause },
  );
}

export interface ProjectInstanceIdentityRecordV1 {
  readonly revision: 1;
  readonly projectInstanceId: ProjectInstanceId;
}

function ownRecord(value: unknown): ProjectInstanceIdentityRecordV1 {
  const row = exactOwnRecord(
    value,
    ["revision", "projectInstanceId"],
    [],
    "project instance identity",
  );
  const parsed = parseProjectInstanceId(row.projectInstanceId);
  if (row.revision !== 1 || !parsed.ok) throw new TypeError("project instance identity is invalid");
  return Object.freeze({ revision: 1, projectInstanceId: parsed.value });
}

const PROJECT_INSTANCE_IDENTITY_CODEC: AtomicEnvelopeCodec<ProjectInstanceIdentityRecordV1> =
  Object.freeze({
    format: 1,
    kind: "project-instance-identity",
    maxBytes: 1024,
    own: ownRecord,
  });

/** Default mint: the same `local-app:<32 hex>` shape PGlite minted before this owner existed. */
const nodeProjectInstanceIdentityMint: ProjectInstanceIdentityMintPort = Object.freeze({
  mintLocalAppId: async () => `local-app:${globalThis.crypto.randomUUID().replaceAll("-", "")}`,
});

export function projectInstanceIdentityPath(karstDirectory: string): string {
  return join(karstDirectory, PROJECT_INSTANCE_IDENTITY_FILE);
}

export type ProjectDatabaseKind = "pglite" | "postgres-managed" | "sqlite";

/** The configured database's durable record, read through that record's own codec. */
export interface ProjectDatabaseIdentityRecord {
  read(): Promise<{ readonly projectInstanceId: ProjectInstanceId } | null>;
  /**
   * Read only to adopt an id while no identity is recorded. A mismatch under a recorded identity is
   * then the database open's to refuse.
   */
  readonly adoptOnly?: true;
  /** The `database-record-unreadable` message for a failed read; defaults to "does not decode". */
  unreadable?(error: unknown): string;
}

function projectDatabaseIdentityRecord(
  project: ProjectMutationLeaseRoot,
  kind: ProjectDatabaseKind,
): ProjectDatabaseIdentityRecord {
  switch (kind) {
    case "pglite":
      return new FsPgliteInfrastructureStore(pgliteInfrastructureStatePath(project.karstDirectory));
    case "postgres-managed":
      return new FsManagedPostgresStateStore(managedPostgresStatePath(project.karstDirectory));
    // The open refuses a file naming another instance with its own repair, `other-project`.
    // Unreadable fails closed: a mint would leave the file refused `other-project` for good.
    case "sqlite":
      return {
        read: () => readSqliteDatabaseFileIdentity(project.root),
        adoptOnly: true,
        unreadable: (error) =>
          `${SQLITE_DATABASE_RELATIVE_PATH} could not be read: ${error instanceof Error ? error.message : String(error)}`,
      };
  }
}

export interface ProjectInstanceIdentityOptions extends AtomicEnvelopeStoreOptions {
  /** The configured database kind; only its record is adopted or compared. */
  readonly database: ProjectDatabaseKind;
  /** Test seam; defaults to `projectDatabaseIdentityRecord(project, database)`. */
  readonly databaseRecord?: ProjectDatabaseIdentityRecord;
  readonly mint?: ProjectInstanceIdentityMintPort;
  readonly mutationLeaseDependencies?: ProjectMutationLeaseDependencies;
}

export class ProjectInstanceIdentityOwner {
  readonly #project: ProjectMutationLeaseRoot;
  readonly #lease: ProjectMutationLease;
  readonly #store: FsAtomicEnvelopeStore<ProjectInstanceIdentityRecordV1>;
  readonly #fileSystem: AtomicFileSystem;
  readonly #databaseKind: ProjectDatabaseKind;
  readonly #database: ProjectDatabaseIdentityRecord;
  readonly #mint: ProjectInstanceIdentityMintPort;
  readonly #leaseDependencies: ProjectMutationLeaseDependencies;

  constructor(
    project: ProjectMutationLeaseRoot,
    lease: ProjectMutationLease,
    options: ProjectInstanceIdentityOptions,
  ) {
    this.#project = project;
    this.#lease = lease;
    this.#fileSystem = options.fileSystem ?? nodeAtomicFileSystem;
    this.#store = new FsAtomicEnvelopeStore(
      projectInstanceIdentityPath(project.karstDirectory),
      PROJECT_INSTANCE_IDENTITY_CODEC,
      {
        fileSystem: this.#fileSystem,
        ...(options.mintTemporaryToken === undefined
          ? {}
          : { mintTemporaryToken: options.mintTemporaryToken }),
      },
    );
    this.#databaseKind = options.database;
    this.#database =
      options.databaseRecord ?? projectDatabaseIdentityRecord(project, options.database);
    this.#mint = options.mint ?? nodeProjectInstanceIdentityMint;
    this.#leaseDependencies =
      options.mutationLeaseDependencies ?? nodeProjectMutationLeaseDependencies;
  }

  /** The durable Project Instance Identity; records it on first use. */
  resolve(): Promise<ProjectInstanceId> {
    return underExactMutationLease(WRITE_NAMESPACE, this.#lease, async () => {
      await verifyProjectMutationLease(this.#project, this.#lease, this.#leaseDependencies);
      const recorded = await this.#readRecord();
      if (recorded !== null) {
        await this.#requireSame(recorded);
        return recorded;
      }
      return this.#record((await this.#readDatabase()) ?? (await this.#minted()));
    });
  }

  async #readRecord(): Promise<ProjectInstanceId | null> {
    try {
      return (await this.#store.read())?.projectInstanceId ?? null;
    } catch (error) {
      throw identityFault(
        "malformed-project-instance-record",
        `${PROJECT_INSTANCE_IDENTITY_FILE} does not decode`,
        undefined,
        error,
      );
    }
  }

  async #readDatabase(): Promise<ProjectInstanceId | null> {
    try {
      return (await this.#database.read())?.projectInstanceId ?? null;
    } catch (error) {
      throw identityFault(
        "database-record-unreadable",
        this.#database.unreadable?.(error) ??
          `the ${this.#databaseKind} database record does not decode`,
        undefined,
        error,
      );
    }
  }

  async #requireSame(recorded: ProjectInstanceId): Promise<void> {
    if (this.#database.adoptOnly === true) return;
    const database = await this.#readDatabase();
    if (database !== null && database !== recorded) {
      throw identityFault(
        "project-instance-mismatch",
        `the ${this.#databaseKind} database record names ${database}, not ${recorded}`,
        recorded,
      );
    }
  }

  async #minted(): Promise<ProjectInstanceId> {
    const minted = await mintProjectInstanceId(this.#mint);
    if (!minted.ok)
      throw identityFault("identity-mint-port-failed", "the identity mint returned no valid id");
    return minted.value;
  }

  async #syncDirectory(path: string): Promise<void> {
    const directory = await this.#fileSystem.open(path, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }

  /**
   * Create the record once. Its parent `.karst/state` entry is made durable
   * first, and the record's own directory entry is synced by the create. A
   * write error whose rename may have landed is settled by reading back.
   */
  async #record(id: ProjectInstanceId): Promise<ProjectInstanceId> {
    const stateDirectory = dirname(projectInstanceIdentityPath(this.#project.karstDirectory));
    const failed = (cause: unknown) =>
      identityFault(
        "project-instance-write-failed",
        "the first identity write did not settle",
        id,
        cause,
      );
    try {
      await this.#fileSystem.mkdir(stateDirectory);
      await this.#syncDirectory(this.#project.karstDirectory);
    } catch (error) {
      throw failed(error);
    }
    let outcome: "created" | "exists";
    try {
      outcome = (await this.#store.createNew({ revision: 1, projectInstanceId: id })).kind;
    } catch (error) {
      if (!(error instanceof AtomicWriteError) || error.outcome !== "durable-but-unconfirmed")
        throw failed(error);
      let observed: ProjectInstanceId | null;
      try {
        observed = await this.#readRecord();
      } catch (readError) {
        throw failed(new AggregateError([error, readError]));
      }
      if (observed !== id) throw failed(error);
      try {
        await this.#syncDirectory(stateDirectory);
      } catch (syncError) {
        throw failed(new AggregateError([error, syncError]));
      }
      return id;
    }
    if (outcome === "created") return id;
    // Unreachable under the lease; settle from what is durable rather than trust the write.
    const existing = await this.#readRecord();
    if (existing === null)
      throw failed(new AtomicRecordError("project-instance-identity", "record vanished"));
    await this.#requireSame(existing);
    return existing;
  }
}
