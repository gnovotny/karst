/**
 * The project's SQLite database as this parent sees it. On a native host a file, with no process to
 * supervise: each host opens its own connection, and each parent read opens one and closes it
 * (`withDatabasePort`). On a browser host a store one Worker owns, which serving holds
 * (`browser-store-port.ts`). The engine loads through `@karst/app-host/sqlite-database` only when a
 * SQLite project opens it.
 */
import { lstat, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { EntityStatement } from "@karst/nf-core";
import { resolveProjectServiceShapeActivationRefs } from "@karst/app-host/project-database";
import type { DatabasePort } from "@karst/app-host/pglite-database";
import { NO_SHAPE_TRANSITION_READ, type ShapeRename } from "@karst/app-host/shape-activation";

import { canonicalDigest } from "./atomic-store.js";
import {
  createProjectLocalProcessLifecycle,
  PRODUCTION_HOST_PROCESS_TENANT_ID,
  type LocalProcessAdapterOptions,
  type ProjectLocalProcessLifecycle,
} from "./local-process-lifecycle.js";
import type { ProjectManagedPostgresLifecycle } from "./managed-postgres.js";
import {
  ownBorrowedSqliteBinding,
  SQLITE_DATABASE_RELATIVE_PATH,
  type BorrowedSqliteBindingV1,
} from "./pglite-runtime-manifest.js";
import { awaitProjectDelivery } from "./project-delivery-order.js";
import {
  parseProjectInstanceId,
  projectLifecycleFailure,
  type ProjectInstanceId,
  type ProjectDatabaseCleanupLifecycleEvidenceV1,
  type ProjectLifecycleInspectResult,
  type ProjectLifecycleStopResult,
  type ProjectLifecycleTransitionObserver,
} from "./project-lifecycle.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import {
  assessPublishedProjectShapeMisfits,
  assessPublishedProjectShapeRenames,
  assessPublishedProjectShapeTransition,
  NO_SHAPE_RENAMES,
  type ProjectShapeRenameInputV1,
  type ProjectShapeTransitionReadInputV1,
} from "./project-shape-misfits.js";
import type {
  BoundProjectPublication,
  ProjectPublicationActivationSelector,
} from "./publication-store.js";

function sqliteDatabasePath(projectRoot: string): string {
  return resolve(projectRoot, SQLITE_DATABASE_RELATIVE_PATH);
}

/** Whether the project's database file exists. A path holding anything else refuses. */
/** KST_SQLITE_FILE_REFUSED `absent`. Loading the module installs no engine until a file opens. */
export async function sqliteDatabaseFileLost(projectRoot: string): Promise<
  Error & {
    readonly code: string;
    readonly fault: "system";
    readonly repair: { readonly id: string; readonly params: Readonly<Record<string, string>> };
  }
> {
  const { SqliteDatabaseFileRefusal } = await import("@karst/app-host/sqlite-database");
  return new SqliteDatabaseFileRefusal(sqliteDatabasePath(projectRoot), "absent");
}

export async function inspectSqliteDatabaseFile(
  projectRoot: string,
): Promise<"absent" | "present"> {
  const path = sqliteDatabasePath(projectRoot);
  try {
    const entry = await lstat(path);
    if (!entry.isFile()) throw new TypeError(`${path} is not a regular file`);
    return "present";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    throw error;
  }
}

/**
 * The Project Instance the native database file names in its `project-instance` row, read without
 * changing the file. Null when the file is absent or names no Project Instance id: the open then
 * claims it or refuses it with its own reason. A file that cannot be read throws.
 */
export async function readSqliteDatabaseFileIdentity(
  projectRoot: string,
): Promise<{ readonly projectInstanceId: ProjectInstanceId } | null> {
  if ((await inspectSqliteDatabaseFile(projectRoot)) === "absent") return null;
  const { readSqliteDatabaseProjectInstance } = await import("@karst/app-host/sqlite-database");
  const named = readSqliteDatabaseProjectInstance(sqliteDatabasePath(projectRoot));
  const parsed = parseProjectInstanceId(named);
  return parsed.ok ? { projectInstanceId: parsed.value } : null;
}

/** What the lifecycle needs of the database, on either host. */
export interface SqliteInfrastructurePort {
  /** `present` when the database exists: the file, or on a browser host the registry's word for it. */
  inspect(): Promise<"absent" | "present">;
  binding(): Promise<BorrowedSqliteBindingV1>;
  validateRetainedBinding(value: BorrowedSqliteBindingV1, fileRequired: boolean): Promise<void>;
  withDatabasePort<T>(operation: (port: DatabasePort) => Promise<T>): Promise<T>;
  /** False when what the database needs has gone (a browser store's Worker). A file needs nothing. */
  serving(): Promise<boolean>;
  /** Releases what the database holds in this process. A file holds nothing. */
  stop(): Promise<void>;
}

export class SqliteInfrastructure implements SqliteInfrastructurePort {
  readonly #project: ValidatedProjectRoot;
  readonly #binding: BorrowedSqliteBindingV1;

  constructor(project: ValidatedProjectRoot, projectInstanceId: string) {
    this.#project = project;
    this.#binding = ownBorrowedSqliteBinding({
      kind: "sqlite-file",
      path: SQLITE_DATABASE_RELATIVE_PATH,
      projectInstanceId,
      resourceManifestDigest: canonicalDigest({
        revision: 1,
        projectInstanceId,
        path: SQLITE_DATABASE_RELATIVE_PATH,
      }),
    });
  }

  inspect(): Promise<"absent" | "present"> {
    return inspectSqliteDatabaseFile(this.#project.root);
  }

  /** The binding a host opens. The file appears when the host or a parent read first opens it. */
  async binding(): Promise<BorrowedSqliteBindingV1> {
    await this.#ensureDirectory();
    return this.#binding;
  }

  /** Proves a retained manifest still names this project's file. */
  async validateRetainedBinding(
    value: BorrowedSqliteBindingV1,
    fileRequired: boolean,
  ): Promise<void> {
    const binding = ownBorrowedSqliteBinding(value);
    if (
      binding.projectInstanceId !== this.#binding.projectInstanceId ||
      binding.resourceManifestDigest !== this.#binding.resourceManifestDigest
    ) {
      throw new TypeError("retained SQLite binding differs from this project's database");
    }
    // Starting empty here would hide lost data.
    if (fileRequired && (await this.inspect()) === "absent") {
      throw await sqliteDatabaseFileLost(this.#project.root);
    }
  }

  async withDatabasePort<T>(operation: (port: DatabasePort) => Promise<T>): Promise<T> {
    await this.#ensureDirectory();
    const { openSqliteDatabaseSource, SQLITE_BOOT_DDL } =
      await import("@karst/app-host/sqlite-database");
    const source = await openSqliteDatabaseSource({
      path: sqliteDatabasePath(this.#project.root),
      projectInstanceId: this.#binding.projectInstanceId,
      bootDdl: SQLITE_BOOT_DDL,
    });
    try {
      return await operation(source.port);
    } finally {
      source.close();
    }
  }

  async serving(): Promise<boolean> {
    return true;
  }

  async stop(): Promise<void> {}

  async #ensureDirectory(): Promise<void> {
    await mkdir(join(this.#project.karstDirectory, "runtime"), { recursive: true, mode: 0o700 });
  }
}

export type ProjectSqliteLifecycle = ProjectManagedPostgresLifecycle & {
  inspectSnapshot(): Promise<ProjectLifecycleInspectResult>;
  /**
   * Karstbox's in-place replay reset (`docs/specs/data.md`, Emptying in place): `stop`, then, with
   * no reconcile between, the database emptied in one transaction (`emptySqliteDatabase`). The
   * next accepted delivery launches a host that realizes its shape as on a new database.
   */
  emptyDatabase(): Promise<ProjectLifecycleStopResult>;
};

export type ProjectSqliteLifecycleOptions = Omit<
  LocalProcessAdapterOptions,
  | "managedDatabase"
  | "borrowedPglite"
  | "pgliteRetained"
  | "validateBorrowedPgliteManifest"
  | "sqliteDatabase"
  | "resolveShapeActivationRefs"
> & {
  /** The durable Project Instance Identity. A browser store's registry holds its own stable id. */
  readonly projectInstanceId: string;
  /** A browser host: the database is serving's store (`browser-store-port.ts`), not a file. */
  readonly infrastructure?: SqliteInfrastructurePort;
  readonly lifecycleStore?: Parameters<
    typeof createProjectLocalProcessLifecycle
  >[0]["lifecycleStore"];
  readonly mutationLeaseDependencies?: Parameters<
    typeof createProjectLocalProcessLifecycle
  >[0]["mutationLeaseDependencies"];
};

const SQLITE_LIFECYCLE_TAILS = new Map<string, Promise<void>>();

function serializedOn<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const next = (SQLITE_LIFECYCLE_TAILS.get(key) ?? Promise.resolve()).then(operation, operation);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  SQLITE_LIFECYCLE_TAILS.set(key, tail);
  void tail.then(() => {
    if (SQLITE_LIFECYCLE_TAILS.get(key) === tail) SQLITE_LIFECYCLE_TAILS.delete(key);
  });
  return next;
}

/**
 * One project-service composition with no database process to supervise: the activation lifecycle owns
 * each host child, and each host opens the file itself or, on a browser host, reaches the store's Worker.
 */
export function createProjectSqliteLifecycle(
  options: ProjectSqliteLifecycleOptions,
): ProjectSqliteLifecycle {
  const { projectInstanceId, infrastructure: browserStore, ...processOptions } = options;
  const infrastructure: SqliteInfrastructurePort =
    browserStore ?? new SqliteInfrastructure(options.project, projectInstanceId);
  const processLifecycle: ProjectLocalProcessLifecycle = createProjectLocalProcessLifecycle({
    ...processOptions,
    // A file opens in any process; a browser store's composition attaches none (its host waits
    // for a launch that binds it).
    ...(browserStore === undefined ? { attachableDatabase: true as const } : {}),
    sqliteDatabase: Object.freeze({
      binding: () => infrastructure.binding(),
      retained: async () => (await infrastructure.inspect()) === "present",
      validateRetainedBinding: (binding: BorrowedSqliteBindingV1, fileRequired: boolean) =>
        infrastructure.validateRetainedBinding(binding, fileRequired),
      withDatabasePort: <T>(operation: (port: DatabasePort) => Promise<T>) =>
        infrastructure.withDatabasePort(operation),
    }),
    resolveShapeActivationRefs: (entities, refs, renames) =>
      infrastructure.withDatabasePort((port) =>
        resolveProjectServiceShapeActivationRefs(port, entities, refs, renames),
      ),
  });
  const lifecycleKey = resolve(options.project.karstDirectory);
  const serialized = <T>(operation: () => Promise<T>) => serializedOn(lifecycleKey, operation);
  const admissionPublications = {
    tenantId: options.processTenantId ?? PRODUCTION_HOST_PROCESS_TENANT_ID,
    publicationAt: options.publicationAt,
  };
  /** The hosts, then what the database holds in this process. */
  const stopHosts = async (): Promise<ProjectLifecycleStopResult> => {
    const stopped = await processLifecycle.stop({ deliveryAlreadyOrdered: true });
    if (!stopped.ok) return stopped;
    try {
      await infrastructure.stop();
    } catch (error) {
      return projectLifecycleFailure(
        "runtime-unproved",
        `SQLite store stop failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return stopped;
  };
  /** Admission's read of the realized database: `absent` when the file does not exist. */
  const readAdmissionDatabase = async <T>(
    absent: T,
    read: (port: DatabasePort) => Promise<T>,
  ): Promise<T> =>
    (await infrastructure.inspect()) === "absent" ? absent : infrastructure.withDatabasePort(read);
  return Object.freeze({
    ...(processLifecycle.deliveryKey === undefined
      ? {}
      : { deliveryKey: processLifecycle.deliveryKey }),
    ...(processLifecycle.assertActivationCurrent === undefined
      ? {}
      : { assertActivationCurrent: processLifecycle.assertActivationCurrent }),
    ...(processLifecycle.settleBroadcast === undefined
      ? {}
      : { settleBroadcast: processLifecycle.settleBroadcast }),
    ...(processLifecycle.recoverHostLoss === undefined
      ? {}
      : { recoverHostLoss: processLifecycle.recoverHostLoss }),
    ...(processLifecycle.reportHostLoss === undefined
      ? {}
      : { reportHostLoss: processLifecycle.reportHostLoss }),
    ...(processLifecycle.onHostRecovered === undefined
      ? {}
      : { onHostRecovered: processLifecycle.onHostRecovered }),
    inspect: () => serialized(() => processLifecycle.inspect()),
    inspectSnapshot: () => processLifecycle.inspectSnapshot?.() ?? processLifecycle.inspect(),
    // Every argument passes through, so a new one cannot be dropped here.
    reconcileAccepted: (...args: Parameters<ProjectLocalProcessLifecycle["reconcileAccepted"]>) =>
      serialized(() => processLifecycle.reconcileAccepted(...args)),
    reconcileHistorical: (
      publication: BoundProjectPublication,
      selector: ProjectPublicationActivationSelector,
      observer?: ProjectLifecycleTransitionObserver,
      deferRecords = false,
    ) =>
      serialized(() =>
        processLifecycle.reconcileHistorical!(publication, selector, observer, deferRecords),
      ),
    committedActivation: () => serialized(() => processLifecycle.committedActivation!()),
    async stop() {
      await awaitProjectDelivery(processLifecycle.deliveryKey ?? processLifecycle);
      return serialized(stopHosts);
    },
    async emptyDatabase() {
      await awaitProjectDelivery(processLifecycle.deliveryKey ?? processLifecycle);
      return serialized(async () => {
        const stopped = await stopHosts();
        if (!stopped.ok) return stopped;
        const { emptySqliteDatabase } =
          browserStore === undefined
            ? await import("@karst/app-host/sqlite-database")
            : await import("@karst/app-host/sqlite-browser-database");
        // A browser store's stop ended its Worker: this opens it again from the same files.
        await infrastructure.withDatabasePort(emptySqliteDatabase);
        return stopped;
      });
    },
    withDatabaseCleanup: <T>(
      operation: (evidence: ProjectDatabaseCleanupLifecycleEvidenceV1) => Promise<T>,
    ) => serialized(() => processLifecycle.withDatabaseCleanup(operation)),
    withDatabasePort: <T>(operation: (port: DatabasePort) => Promise<T>) =>
      infrastructure.withDatabasePort(operation),
    // Serving is a live host's, so a database under no host, or a host over a store that failed,
    // reads `stopped`.
    inspectDatabaseState: async () => {
      if ((await infrastructure.inspect()) === "absent") return "configured-not-started";
      if (!(await infrastructure.serving())) return "stopped";
      const inspected = await (processLifecycle.inspectSnapshot?.() ?? processLifecycle.inspect());
      return inspected.ok && inspected.status === "active" ? "running" : "stopped";
    },
    assessShapeMisfits: (
      target: readonly EntityStatement[],
      signal: AbortSignal,
      renames?: readonly ShapeRename[],
      removedData?: "retain" | "delete",
    ) =>
      readAdmissionDatabase(Object.freeze([]), (port) =>
        assessPublishedProjectShapeMisfits({
          ...admissionPublications,
          port,
          target,
          ...(renames === undefined ? {} : { renames }),
          ...(removedData === undefined ? {} : { removedData }),
          signal,
        }),
      ),
    assessShapeRenames: (
      target: readonly EntityStatement[],
      renames: ProjectShapeRenameInputV1,
      signal: AbortSignal,
    ) =>
      readAdmissionDatabase(NO_SHAPE_RENAMES, (port) =>
        assessPublishedProjectShapeRenames({
          ...admissionPublications,
          port,
          target,
          renames,
          signal,
        }),
      ),
    assessShapeTransition: (
      target: readonly EntityStatement[],
      renames: ProjectShapeTransitionReadInputV1,
      signal: AbortSignal,
      removedData?: "retain" | "delete",
    ) =>
      readAdmissionDatabase(NO_SHAPE_TRANSITION_READ, (port) =>
        assessPublishedProjectShapeTransition({
          ...admissionPublications,
          port,
          target,
          renames,
          ...(removedData === undefined ? {} : { removedData }),
          ...(processLifecycle.shapeStorageRead === undefined
            ? {}
            : { noteRealized: processLifecycle.shapeStorageRead() }),
          signal,
        }),
      ),
    ...(processLifecycle.acknowledgedShapeActivation === undefined
      ? {}
      : {
          acknowledgedShapeActivation: () => processLifecycle.acknowledgedShapeActivation!(),
        }),
    prepareEarlyCandidate: (
      publication: Parameters<ProjectLocalProcessLifecycle["prepareEarlyCandidate"]>[0],
    ) => processLifecycle.prepareEarlyCandidate(publication),
    discardEarlyCandidate: (
      publicationRef: Parameters<ProjectLocalProcessLifecycle["discardEarlyCandidate"]>[0],
    ) => processLifecycle.discardEarlyCandidate(publicationRef),
    applyPreview: (...args: Parameters<ProjectLocalProcessLifecycle["applyPreview"]>) =>
      processLifecycle.applyPreview(...args),
    previewBasis: (...args: Parameters<ProjectLocalProcessLifecycle["previewBasis"]>) =>
      processLifecycle.previewBasis(...args),
    abortPreview: (epoch: string) => processLifecycle.abortPreview(epoch),
    onPreviewEnded: (...args: Parameters<ProjectLocalProcessLifecycle["onPreviewEnded"]>) =>
      processLifecycle.onPreviewEnded(...args),
    applyEnvironment: (...args: Parameters<ProjectLocalProcessLifecycle["applyEnvironment"]>) =>
      processLifecycle.applyEnvironment(...args),
  });
}
