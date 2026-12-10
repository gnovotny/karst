import type { ReleaseImageId } from "@karst/atlas";
import { workCount } from "@karst/crypto/work";
import type { ChangeCursor, ChangeRead } from "@karst/server-operation/query";
import {
  decodeQueryCoverageRequest,
  encodeQueryCoverageRequest,
  type InvocationCoverageV1,
  type QueryCoverageRequestV1,
} from "@karst/server-operation/query";

import type { ApplicationDatabaseImageBinding } from "./application-database-binding.js";
import { canonicalPhysical, type AuthorizedModulePacket } from "./module-database.js";
import type { PhysicalInvocationCoverageRead } from "./physical-database.js";
import {
  journalTableNamesOf,
  PROJECT_CHANGE_JOURNAL_ID,
  type PhysicalChangeJournalHead,
} from "./physical-database.js";
import type { QuerySnapshot, QuerySnapshotRunner } from "./query-snapshot.js";
import {
  createQueryRefreshBindingRegistry,
  queryRefreshBindingMetadata,
  type QueryReadDependency,
  type QueryRefreshBinding,
  type QueryRefreshBindingIdentity,
  type QueryRefreshBindingRecord,
  type QueryRefreshBindingRegistry,
  type QueryRefreshBindingSessionMove,
  type QueryRefreshScan,
  QUERY_REFRESH_BINDING_HEADER,
} from "./query-refresh-binding.js";
import {
  createQueryRefreshRecovery,
  type QueryRefreshCarried,
  type QueryRefreshRecovery,
} from "./query-refresh-recovery.js";

export { PROJECT_CHANGE_JOURNAL_ID } from "./physical-database.js";

type QuerySnapshotAuthorizedSelect = (
  packet: AuthorizedModulePacket,
) => Promise<readonly unknown[]>;

/** Closed packet/head operations. Not a generic snapshot callback. */
export interface QuerySnapshotPacketOps {
  readonly executeAuthorized: QuerySnapshotAuthorizedSelect;
  readonly readHead: () => Promise<ChangeCursor>;
  readonly readInvocationCoverage: (
    reader: Readonly<{
      readonly sessionId: string;
      readonly incarnation: number;
      readonly userId: string | null;
    }>,
    request: QueryCoverageRequestV1,
    ownersByToken?: ReadonlyMap<
      string,
      Readonly<{ readonly sessionId: string; readonly incarnation: number }>
    >,
  ) => Promise<PhysicalInvocationCoverageRead>;
  readonly storageReads: QuerySnapshot["storageReads"];
}

/**
 * Per query `callableId`, the canonical physical tables (`db.*` included) every run of it has
 * presented at the snapshot chokepoint. A set only grows; its owner decides how long it lives.
 */
export type QueryReadUnions = Map<string, Set<string>>;

interface CommittedQueryProduceInput {
  readonly identity: QueryRefreshBindingIdentity;
  /** The query callable whose read union `packet`'s reads join. */
  readonly callableId: string;
  readonly packet: AuthorizedModulePacket;
  readonly coverage?: QueryCoverageRequestV1;
}

interface CommittedQueryProduceResult<T = unknown> {
  readonly value: T;
  readonly head: ChangeCursor;
  readonly binding: QueryRefreshBinding;
  readonly metadata: Readonly<{ readonly handle: string }>;
  readonly coverage: InvocationCoverageV1 | null;
  readonly coverageCapacity?: PhysicalInvocationCoverageRead["coverageCapacity"];
}

export interface QuerySnapshotProducer {
  /**
   * The generation of a read, issued when the read begins, before its Worker call. The recovery's
   * `markAllDirty` relies on that order: a binding whose generation was issued before the mark is
   * minted dirty.
   */
  readonly nextGeneration: () => number;
  readonly initialize: () => Promise<PhysicalChangeJournalHead>;
  readonly produce: (
    input: CommittedQueryProduceInput,
  ) => Promise<CommittedQueryProduceResult<readonly unknown[]>>;
  /**
   * Mint a binding whose read dependency is the read union of the query `callableId`, joined with
   * `reads`, the union its attempt recorded into (a Worker restart in between starts a new one).
   */
  readonly mint: (
    identity: QueryRefreshBindingIdentity,
    head: ChangeCursor,
    callableId: string,
    reads?: ReadonlySet<string>,
  ) => QueryRefreshBinding;
  /**
   * Scan the canonical project journal after the binding's scan position and
   * merge the result into it. Undefined when the binding is gone.
   */
  readonly scanBinding: (handle: string) => Promise<QueryRefreshScan | undefined>;
  readonly lookup: QueryRefreshBindingRegistry["lookup"];
  readonly selected: QueryRefreshBindingRegistry["selected"];
  readonly dispose: QueryRefreshBindingRegistry["dispose"];
  readonly disposeAll: QueryRefreshBindingRegistry["disposeAll"];
}

/**
 * Package-private coordinator snapshot attempt. Created beside the producer
 * from the same runner; it is not a property of QuerySnapshotProducer and is
 * not exposed on RuntimeServing.
 */
export interface QuerySnapshotAttemptAuthority {
  /**
   * `signal` is the reader's abort (a retired render); it cancels only this snapshot. With
   * `callableId`, each packet's reads join that query's read union before the packet runs, and
   * `reads` is that union, for the binding's mint.
   */
  readonly transactQuerySnapshotAttempt: <T>(
    work: (ops: QuerySnapshotPacketOps) => T | Promise<T>,
    signal?: AbortSignal,
    callableId?: string,
  ) => Promise<{
    readonly value: T;
    readonly head?: ChangeCursor;
    readonly reads?: ReadonlySet<string>;
  }>;
}

/** Source-only GET/produce failure injection. Not a public protocol. */
export interface QuerySnapshotExecutionFault {
  readonly failNextAuthorizedSelect: (encodedArguments: string) => void;
  readonly consumeAuthorizedSelectFailure: (encodedArguments: string) => boolean;
}

/** The image facts that map a binding's physical reads to journal table names. */
export type QuerySnapshotImage = Pick<
  ApplicationDatabaseImageBinding,
  "projection" | "modulePackets"
>;

/** Image-bound closed producer plus distinct coordinator attempt. */
export interface QuerySnapshotAssembly {
  readonly producer: QuerySnapshotProducer;
  readonly attempt: QuerySnapshotAttemptAuthority;
  readonly recovery: QueryRefreshRecovery;
  readonly fault: QuerySnapshotExecutionFault;
  /**
   * Take a binding another image carried here (`QueryRefreshBindingRegistry.adopt`), awaiting
   * attachment under the lease or hold it brings (`QueryRefreshRecovery.receive`, whose hold
   * release this returns).
   */
  readonly adopt: (
    record: QueryRefreshBindingRecord,
    releaseImageId: ReleaseImageId,
    carried: QueryRefreshCarried,
    session?: QueryRefreshBindingSessionMove,
  ) => (() => void) | undefined;
}

function packetAuthorityMissing(): Error {
  return Object.assign(
    new Error("KST_DATABASE_ADAPTER_MISSING: snapshot packet authority is unavailable"),
    {
      code: "KST_DATABASE_ADAPTER_MISSING" as const,
      fault: "system" as const,
    },
  );
}

function incarnationHeadMissing(): Error {
  return Object.assign(
    new Error("KST_SERVER_TRANSPORT_UNAVAILABLE: query snapshot missing incarnation stream head"),
    {
      code: "KST_SERVER_TRANSPORT_UNAVAILABLE" as const,
      fault: "system" as const,
    },
  );
}

function readUnionOf(unions: QueryReadUnions, callableId: string): Set<string> {
  let reads = unions.get(callableId);
  if (reads === undefined) {
    reads = new Set();
    unions.set(callableId, reads);
  }
  return reads;
}

function captureAuthorizedAttempt(
  runner: QuerySnapshotRunner,
  readUnions: () => QueryReadUnions,
): QuerySnapshotAttemptAuthority["transactQuerySnapshotAttempt"] {
  return async (work, signal, callableId) => {
    return runner.snapshot(async (snapshot) => {
      const execute = snapshot.query.executeAuthorized;
      const union = callableId === undefined ? undefined : readUnionOf(readUnions(), callableId);
      // Every query packet passes here. Its reads join the union before it runs, so a later run
      // served from a cache this run fills mints with them.
      const executeAuthorized: QuerySnapshotAuthorizedSelect =
        execute === undefined
          ? async () => {
              throw packetAuthorityMissing();
            }
          : union === undefined
            ? execute
            : (packet) => {
                for (const physical of packet.reach.reads) union.add(canonicalPhysical(physical));
                return execute(packet);
              };
      let head: ChangeCursor | undefined;
      const value = await work(
        Object.freeze({
          executeAuthorized,
          readHead: async () => {
            const position =
              await snapshot.journal.readChangeJournalHead(PROJECT_CHANGE_JOURNAL_ID);
            head = position.head;
            return position.head;
          },
          readInvocationCoverage: snapshot.readInvocationCoverage,
          storageReads: snapshot.storageReads,
        }),
      );
      return Object.freeze({
        value,
        ...(head === undefined ? {} : { head }),
        ...(union === undefined ? {} : { reads: union }),
      });
    }, signal);
  };
}

const UNKNOWN_DEPENDENCY: QueryReadDependency = Object.freeze({ kind: "unknown" as const });

/**
 * The journal tables of a read union under this image: unknown when it holds `db.*` or a physical
 * table with no journal name (the packet gate admits such a table only under `db.*`). `journalTable`
 * names the table an entity's rows are journaled under when it is not the image's own.
 */
function readDependencyOf(
  image: QuerySnapshotImage,
  journalTable: (entity: string) => string | undefined,
): (reads: ReadonlySet<string>) => QueryReadDependency {
  const journalTables = journalTableNamesOf(image.projection);
  const serverTableEntities = image.modulePackets?.serverTableEntities;
  return (reads) => {
    const tables = new Set<string>();
    for (const physical of reads) {
      const entity =
        serverTableEntities !== undefined && Object.hasOwn(serverTableEntities, physical)
          ? serverTableEntities[physical]!
          : undefined;
      const table =
        entity === undefined ? undefined : (journalTable(entity) ?? journalTables.get(entity));
      if (table === undefined) return UNKNOWN_DEPENDENCY;
      tables.add(table);
    }
    return Object.freeze({ kind: "tables" as const, tables });
  };
}

function createQuerySnapshotSurface(
  runner: QuerySnapshotRunner,
  image: QuerySnapshotImage,
  registry: QueryRefreshBindingRegistry,
  readUnions: () => QueryReadUnions,
  scanRunner: QuerySnapshotRunner,
  journalTable: (entity: string) => string | undefined,
): Omit<QuerySnapshotAssembly, "recovery" | "fault" | "adopt"> & {
  readonly markAllDirty: () => void;
} {
  let generation = 0;
  let initialized: Promise<PhysicalChangeJournalHead> | undefined;
  const transactQuerySnapshotAttempt = captureAuthorizedAttempt(runner, readUnions);
  const dependencyOf = readDependencyOf(image, journalTable);
  // Scans begun in one turn (a refresh stream's attach scans of every binding its page holds, a
  // wake's or poll's recovery scans) share one read snapshot, and those at one scan position share
  // its journal read: each binding gets the read a scan of its own would at that snapshot.
  // Distinct positions are read one after another.
  let turn:
    | {
        readonly after: Map<string, ChangeCursor>;
        readonly reads: Promise<Map<string, ChangeRead>>;
      }
    | undefined;
  const scanFacts = (after: ChangeCursor): Promise<ChangeRead> => {
    if (turn === undefined) {
      const positions = new Map<string, ChangeCursor>();
      turn = {
        after: positions,
        reads: Promise.resolve().then(() => {
          turn = undefined;
          return scanRunner.snapshot(async (snapshot) => {
            const reads = new Map<string, ChangeRead>();
            for (const [key, cursor] of positions)
              reads.set(
                key,
                await snapshot.journal.scanChangeFacts(PROJECT_CHANGE_JOURNAL_ID, cursor),
              );
            return reads;
          });
        }),
      };
    }
    const key = `${after.streamId}\n${after.position}`;
    turn.after.set(key, after);
    return turn.reads.then((reads) => reads.get(key)!);
  };
  const mint = (
    identity: QueryRefreshBindingIdentity,
    head: ChangeCursor,
    callableId: string,
    reads?: ReadonlySet<string>,
  ): QueryRefreshBinding => {
    const current = readUnionOf(readUnions(), callableId);
    return registry.mint(
      identity,
      head,
      dependencyOf(
        reads === undefined || reads === current ? current : new Set([...current, ...reads]),
      ),
    );
  };
  const producer: QuerySnapshotProducer = {
    nextGeneration() {
      generation += 1;
      return generation;
    },

    initialize() {
      initialized ??= runner.initializeProjectChangeJournal().catch((error) => {
        initialized = undefined;
        throw error;
      });
      return initialized;
    },

    async produce(input: CommittedQueryProduceInput) {
      // Freeze the request roster before the first asynchronous snapshot step.
      const encodedCoverage =
        input.coverage === undefined ? undefined : encodeQueryCoverageRequest(input.coverage);
      const capturedCoverage =
        encodedCoverage === undefined ? undefined : decodeQueryCoverageRequest(encodedCoverage);
      const request = capturedCoverage?.ok === true ? capturedCoverage.request : undefined;
      const reader = Object.freeze({
        sessionId: input.identity.sessionId,
        incarnation: input.identity.sessionIncarnation,
        userId: input.identity.userId,
      });
      const captured = await transactQuerySnapshotAttempt(
        async (ops) => {
          await ops.readHead();
          const value = await ops.executeAuthorized(input.packet);
          const evidence =
            request === undefined
              ? { coverage: null }
              : await ops.readInvocationCoverage(reader, request);
          return { value, evidence };
        },
        undefined,
        input.callableId,
      );
      if (captured.head === undefined) throw incarnationHeadMissing();
      const binding = mint(input.identity, captured.head, input.callableId, captured.reads);
      return Object.freeze({
        value: captured.value.value,
        head: captured.head,
        binding,
        metadata: queryRefreshBindingMetadata(binding),
        coverage: captured.value.evidence.coverage,
        ...(captured.value.evidence.coverageCapacity === undefined
          ? {}
          : { coverageCapacity: captured.value.evidence.coverageCapacity }),
      });
    },

    mint,

    async scanBinding(handle: string) {
      const binding = registry.lookup(handle);
      if (binding === undefined) return undefined;
      // A retained fence needs no journal read and survives a failing one.
      if (binding.fenced === true)
        return Object.freeze({ record: binding, outcome: "fenced" as const });
      return registry.applyScan(handle, await scanFacts(binding.scanned));
    },

    lookup: registry.lookup,
    selected: registry.selected,
    dispose: registry.dispose,
    disposeAll: registry.disposeAll,
  };
  return Object.freeze({
    producer: Object.freeze(producer),
    attempt: Object.freeze({ transactQuerySnapshotAttempt }),
    // Every generation issued so far belongs to a read that began before this call.
    markAllDirty: () => registry.markAllDirty(generation),
  });
}

/**
 * Direct admitted query producer. Head observation and the authorized select
 * packet share one read-snapshot session. Facts never become query values.
 * The query ABI is the authorized packet; callers never receive selectById,
 * the journal, or an arbitrary snapshot callback.
 */
export function createQuerySnapshotProducer(
  runner: QuerySnapshotRunner,
  image: QuerySnapshotImage,
  registry: QueryRefreshBindingRegistry = createQueryRefreshBindingRegistry(),
  readUnions: () => QueryReadUnions = ownReadUnions(),
): QuerySnapshotProducer {
  return createQuerySnapshotSurface(runner, image, registry, readUnions, runner, noJournalTable)
    .producer;
}

const noJournalTable = (): undefined => undefined;

/** Read unions that live as long as one producer: for callers with no longer-lived owner. */
function ownReadUnions(): () => QueryReadUnions {
  const unions: QueryReadUnions = new Map();
  return () => unions;
}

export function createQuerySnapshotAssembly(
  runner: QuerySnapshotRunner,
  image: QuerySnapshotImage,
  registry: QueryRefreshBindingRegistry = createQueryRefreshBindingRegistry(),
  pollIntervalMs = 0,
  disconnectGraceMs = 0,
  retryDelayMs = 0,
  /** The host keeps these per Worker generation, so they outlive one image. */
  readUnions: () => QueryReadUnions = ownReadUnions(),
  /**
   * Runs the journal scans of `scanBinding`. A preview's produce runner opens a preview
   * transaction, which a scan of the change journal (a Karst table no view shadows) does not need.
   */
  scanRunner: QuerySnapshotRunner = runner,
  /**
   * The journal table an entity's rows are written under when it is not the image's own: a
   * preview's renamed entity is still its saved table.
   */
  journalTable: (entity: string) => string | undefined = noJournalTable,
): QuerySnapshotAssembly {
  let recovery!: QueryRefreshRecovery;
  const armMinted = (binding: QueryRefreshBinding): QueryRefreshBinding => {
    recovery.armPendingAttachment(binding.handle);
    return binding;
  };
  // Wrap mint on the registry the surface uses so every host production
  // path (produce and producer.mint) arms the lease before a handle escapes.
  // A lifecycle callback on the original registry would miss a new producer path.
  const armingRegistry: QueryRefreshBindingRegistry = Object.freeze({
    ...registry,
    mint(
      identity: QueryRefreshBindingIdentity,
      head: ChangeCursor,
      dependency: QueryReadDependency,
    ) {
      workCount("server-host.query-binding.minted");
      return armMinted(registry.mint(identity, head, dependency));
    },
  });
  const surface = createQuerySnapshotSurface(
    runner,
    image,
    armingRegistry,
    readUnions,
    scanRunner,
    journalTable,
  );
  let producer: QuerySnapshotProducer;
  recovery = createQueryRefreshRecovery(
    {
      scanBinding: (handle) => surface.producer.scanBinding(handle),
      lookup: (handle) => surface.producer.lookup(handle),
      disposeExpired(handle) {
        producer.dispose(handle);
      },
      disposeFenced(handle) {
        producer.dispose(handle);
      },
      markAllDirty: surface.markAllDirty,
    },
    pollIntervalMs,
    disconnectGraceMs,
    retryDelayMs,
  );
  const authorizedSelectFailures = new Set<string>();
  producer = Object.freeze({
    ...surface.producer,
    dispose(handle: string) {
      recovery.retire(handle);
      surface.producer.dispose(handle);
    },
  });
  return Object.freeze({
    producer,
    attempt: surface.attempt,
    recovery,
    adopt(
      record: QueryRefreshBindingRecord,
      releaseImageId: ReleaseImageId,
      carried: QueryRefreshCarried,
      session?: QueryRefreshBindingSessionMove,
    ) {
      registry.adopt(record, releaseImageId, session);
      return recovery.receive(record.handle, carried);
    },
    fault: Object.freeze({
      failNextAuthorizedSelect(encodedArguments: string) {
        authorizedSelectFailures.add(encodedArguments);
      },
      consumeAuthorizedSelectFailure(encodedArguments: string) {
        return authorizedSelectFailures.delete(encodedArguments);
      },
    }),
  });
}

export { QUERY_REFRESH_BINDING_HEADER };
