import type { DatabasePort, DatabaseSession } from "./database-port.js";
import type {
  InvocationCorrelationOwner,
  InvocationCoverageReader,
} from "./invocation-correlation.js";
import type { QueryCoverageRequestV1 } from "@karst/server-operation/query";
import type { ApplicationStorageReads } from "./application-transaction.js";
import type { ContentHash } from "./storage/index.js";
import type { AuthorizedModulePacket, ModuleDatabaseAuthority } from "./module-database.js";
import type {
  PhysicalChangeJournalHead,
  PhysicalChangeJournalReader,
  PhysicalInvocationCoverageRead,
  QuerySnapshotPhysicalDatabaseBinder,
} from "./physical-database.js";

/** Admitted reads available inside one query snapshot. Packet-only. */
interface QuerySnapshotQuery {
  readonly executeAuthorized?: (packet: AuthorizedModulePacket) => Promise<readonly unknown[]>;
}

/** Fresh semantic view over one claimed read-snapshot session. */
export interface QuerySnapshot {
  readonly query: QuerySnapshotQuery;
  readonly journal: PhysicalChangeJournalReader;
  readonly readInvocationCoverage: (
    reader: InvocationCoverageReader,
    request: QueryCoverageRequestV1,
    ownersByToken?: ReadonlyMap<string, InvocationCorrelationOwner>,
  ) => Promise<PhysicalInvocationCoverageRead>;
  readonly storageReads: ApplicationStorageReads;
}

/** Package-private query snapshot entry. It is not the application runner. */
export interface QuerySnapshotRunner {
  readonly moduleAuthority?: ModuleDatabaseAuthority;
  /** `signal` cancels this snapshot only (DatabasePort.readSnapshot). */
  readonly snapshot: <T>(
    callback: (snapshot: QuerySnapshot) => T | Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>;
  /**
   * Idempotent project-journal head bootstrap. Uses a write transaction unless
   * {@link QuerySnapshotRunnerOptions.initialize} replaces it.
   */
  readonly initializeProjectChangeJournal: () => Promise<PhysicalChangeJournalHead>;
}

const QUERY_SNAPSHOT_BINDERS = new WeakMap<QuerySnapshot, QuerySnapshotPhysicalDatabaseBinder>();

/** @internal Source-only provenance check for image-bound snapshot consumers. */
export function isQuerySnapshotForBinder(
  value: unknown,
  binder: QuerySnapshotPhysicalDatabaseBinder,
): value is QuerySnapshot {
  return (
    typeof value === "object" &&
    value !== null &&
    QUERY_SNAPSHOT_BINDERS.get(value as QuerySnapshot) === binder
  );
}

/** The physical change journal reader of one session, bound on first use. */
function journalReaderOf(loadPhysical: LoadPhysical): PhysicalChangeJournalReader {
  return Object.freeze({
    readChangeJournalHead: async (
      ...args: Parameters<PhysicalChangeJournalReader["readChangeJournalHead"]>
    ) => (await loadPhysical()).readChangeJournalHead(...args),
    scanChangeFacts: async (...args: Parameters<PhysicalChangeJournalReader["scanChangeFacts"]>) =>
      (await loadPhysical()).scanChangeFacts(...args),
  });
}

type LoadPhysical = () => Promise<Awaited<ReturnType<QuerySnapshotPhysicalDatabaseBinder["bind"]>>>;

/**
 * `loadMetadata` binds the session the Karst-table reads run on: the journal, invocation coverage
 * and storage objects, which no preview view presents. Packets and entity reads run on
 * `loadPhysical`'s, whose first statement creates a preview's views.
 */
function snapshotSurface(
  loadPhysical: LoadPhysical,
  loadMetadata: LoadPhysical,
  binder: QuerySnapshotPhysicalDatabaseBinder,
  storageEntity: ((entity: string) => string) | undefined,
  journal: PhysicalChangeJournalReader,
): QuerySnapshot {
  const query: QuerySnapshotQuery = Object.freeze(
    binder.moduleAuthority === undefined
      ? {}
      : {
          executeAuthorized: async (packet: AuthorizedModulePacket) => {
            const physical = await loadPhysical();
            if (physical.executeAuthorized === undefined) {
              throw new Error("query snapshot packet authority is unavailable");
            }
            return physical.executeAuthorized(packet);
          },
        },
  );
  const snapshot = Object.freeze({
    query,
    journal,
    readInvocationCoverage: async (
      reader: InvocationCoverageReader,
      request: QueryCoverageRequestV1,
      ownersByToken?: ReadonlyMap<string, InvocationCorrelationOwner>,
    ) => (await loadMetadata()).readInvocationCoverage(reader, request, ownersByToken),
    storageReads: Object.freeze({
      storage: Object.freeze({
        lookupObject: async (hash: ContentHash) => (await loadMetadata()).lookupStorageObject(hash),
        lookupRefs: async (hash: ContentHash) => (await loadMetadata()).lookupStorageRefs(hash),
      }),
      project: Object.freeze({
        readable: async (
          ...[entity, ...rest]: Parameters<ApplicationStorageReads["project"]["readable"]>
        ) => (await loadPhysical()).entityReadable(storageEntity?.(entity) ?? entity, ...rest),
      }),
    }),
  });
  QUERY_SNAPSHOT_BINDERS.set(snapshot, binder);
  return snapshot;
}

/**
 * How a runner opens one snapshot's session; `signal` as `DatabasePort.readSnapshot`'s. A preview's
 * also passes its `metadata` session (`DatabasePort.previewSnapshot`).
 */
export type QuerySnapshotOpen = <T>(
  callback: (session: DatabaseSession, metadata?: DatabaseSession) => T | Promise<T>,
  signal?: AbortSignal,
) => Promise<T>;

/** A preview runner's differences from the saved image's (`preview-database-binding.ts`). */
export interface QuerySnapshotRunnerOptions {
  /** Opens each snapshot in place of `port.readSnapshot`. */
  readonly open?: QuerySnapshotOpen;
  /** The entity a stored ref's entity name reads as, for `Storage.metadata`'s readable check. */
  readonly storageEntity?: (entity: string) => string;
  /** The change journal each session reads through, in place of the physical one. */
  readonly journal?: (
    session: DatabaseSession,
    physical: PhysicalChangeJournalReader,
  ) => PhysicalChangeJournalReader;
  /** Replaces the project journal's bootstrap (a preview's reads its head, never writes). */
  readonly initialize?: () => Promise<PhysicalChangeJournalHead>;
}

/**
 * Compose one reusable snapshot binder with the database vehicle. Each entry
 * binds on first use inside DatabasePort.readSnapshot and never opens the
 * read-write application runner or its rollback boundary.
 */
export function createQuerySnapshotRunner(
  port: DatabasePort,
  binder: QuerySnapshotPhysicalDatabaseBinder,
  options: QuerySnapshotRunnerOptions = {},
): QuerySnapshotRunner {
  const open: QuerySnapshotOpen =
    options.open ?? ((callback, signal) => port.readSnapshot(callback, signal));
  const journalOf = (
    session: DatabaseSession,
    loadMetadata: LoadPhysical,
  ): PhysicalChangeJournalReader => {
    const physical = journalReaderOf(loadMetadata);
    return options.journal === undefined ? physical : options.journal(session, physical);
  };
  return Object.freeze({
    ...(binder.moduleAuthority === undefined ? {} : { moduleAuthority: binder.moduleAuthority }),
    snapshot: <T>(
      callback: (snapshot: QuerySnapshot) => T | Promise<T>,
      signal?: AbortSignal,
    ): Promise<T> =>
      open((session, metadata) => {
        let physical: ReturnType<QuerySnapshotPhysicalDatabaseBinder["bind"]> | undefined;
        const loadPhysical = () => (physical ??= binder.bind(session));
        let metadataPhysical: ReturnType<QuerySnapshotPhysicalDatabaseBinder["bind"]> | undefined;
        const loadMetadata =
          metadata === undefined
            ? loadPhysical
            : () => (metadataPhysical ??= binder.bind(metadata));
        return callback(
          snapshotSurface(
            loadPhysical,
            loadMetadata,
            binder,
            options.storageEntity,
            journalOf(session, loadMetadata),
          ),
        );
      }, signal),
    initializeProjectChangeJournal:
      options.initialize ??
      (() => port.transaction((session) => binder.initializeProjectChangeJournal(session))),
  });
}
