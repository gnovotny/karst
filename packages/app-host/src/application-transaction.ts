import { AsyncResource } from "node:async_hooks";
import { types } from "node:util";

import type {
  InvocationId,
  JournalAttemptTransactionResult,
  JournalAttemptWork,
  JournalResult,
} from "@karst/server-operation/host";
import type { AccessContext } from "@karst/db/collection-access";
import type { SubstrateTxn } from "@karst/db/shape";
import type { ContentHash, StorageObjectRow, StorageRefRow } from "./storage/index.js";

import type { DatabaseOperationSavepoint, DatabasePort } from "./database-port.js";
import type { AuthorizedModulePacket, ModuleDatabaseAuthority } from "./module-database.js";
import type {
  ApplicationPhysicalDatabase,
  ApplicationPhysicalDatabaseBinder,
  ExactApplicationWrite,
  PhysicalEntityRow,
  PhysicalMutationResult,
  ProjectChangeWakeHint,
} from "./physical-database.js";
import { browserStorageQuotaFault, databaseBusyFault } from "./physical-database.js";
import type { RequestRecord } from "./record.js";
import { journalFailure, storageRefusalOf } from "./invocation-attempts.js";

export type ApplicationRequestRecord = Omit<RequestRecord, "substrateTxn"> & {
  readonly substrateTxn?: never;
};

export type ApplicationSuccessRequestRecord = ApplicationRequestRecord;

/** Project-table operations available inside one application transaction. */
interface ApplicationProjectTransaction {
  readonly selectById: (entity: string, id: string) => Promise<PhysicalEntityRow | undefined>;
  /** `selectById` that also locks the row until the transaction ends. */
  readonly selectByIdForUpdate: (
    entity: string,
    id: string,
  ) => Promise<PhysicalEntityRow | undefined>;
  /** Whether `id` is a row `context` may read under the collection's read rule. */
  readonly readable: (entity: string, id: string, context: AccessContext) => Promise<boolean>;
  readonly insert: (entity: string, values: PhysicalEntityRow) => Promise<PhysicalMutationResult>;
  readonly update: (
    entity: string,
    id: string,
    values: PhysicalEntityRow,
  ) => Promise<PhysicalMutationResult>;
  readonly delete: (entity: string, id: string) => Promise<PhysicalMutationResult>;
  /** Absent when the admitted artifact has no module-database capability. */
  readonly executeAuthorized?: (packet: AuthorizedModulePacket) => Promise<readonly unknown[]>;
  /** Present with `executeAuthorized`: one collection operation's savepoint. */
  readonly operationSavepoint?: () => Promise<DatabaseOperationSavepoint>;
  /** Present with `executeAuthorized`: whether a failed statement left the transaction aborted. */
  readonly transactionAborted?: () => boolean;
}

/** Request-record operations available inside one application transaction. */
interface ApplicationRequestTransaction {
  /** Append metadata-only outcomes without manufacturing a project-write identity. */
  readonly append: (record: ApplicationRequestRecord) => Promise<void>;
  readonly appendSuccess: (record: ApplicationSuccessRequestRecord) => Promise<SubstrateTxn>;
}

/** Invocation work owns its private rollback boundary and durable attempt mark. */
interface ApplicationInvocationTransaction {
  readonly transactAttempt: (
    invocationId: InvocationId,
    fence: number,
    work: () => Promise<JournalAttemptWork>,
  ) => Promise<JournalResult<JournalAttemptTransactionResult>>;
}

/** Storage-reference maintenance; upload and lifecycle transactions stay package-owned. */
interface ApplicationStorageTransaction {
  readonly lookupObject: (hash: ContentHash) => Promise<StorageObjectRow | null>;
  readonly lookupRefs: (hash: ContentHash) => Promise<readonly StorageRefRow[]>;
  readonly executeWriteBatch: (
    writes: readonly ExactApplicationWrite[],
  ) => Promise<readonly PhysicalMutationResult[]>;
}

/** Fresh semantic view over one claimed transaction. */
/** What `Storage.metadata` reads: the ledger, and whether a row is readable under its rule. */
export interface ApplicationStorageReads {
  readonly storage: Pick<ApplicationStorageTransaction, "lookupObject" | "lookupRefs">;
  readonly project: Pick<ApplicationProjectTransaction, "readable">;
}

export interface ApplicationTransaction {
  readonly project: ApplicationProjectTransaction;
  readonly request: ApplicationRequestTransaction;
  readonly invocation: ApplicationInvocationTransaction;
  readonly storage: ApplicationStorageTransaction;
}

/** Package-private application transaction entry; the host builds one per release image. */
export interface ApplicationTransactionRunner {
  readonly moduleAuthority?: ModuleDatabaseAuthority;
  readonly transaction: <T>(
    callback: (transaction: ApplicationTransaction) => T | Promise<T>,
  ) => Promise<T>;
  /**
   * `work` runs with no transaction open. Its first facet call begins one, which locks the
   * invocation and rechecks the fence before that call's statement; when it makes none, the
   * transaction begins after it returns, to record its decision.
   */
  readonly transactInvocationAttempt: (
    invocationId: InvocationId,
    fence: number,
    work: (transaction: ApplicationTransaction) => Promise<JournalAttemptWork>,
  ) => Promise<JournalResult<JournalAttemptTransactionResult>>;
}

const APPLICATION_TRANSACTION_BINDERS = new WeakMap<
  ApplicationTransaction,
  ApplicationPhysicalDatabaseBinder
>();

/** @internal Source-only provenance check for image-bound application stages. */
export function isApplicationTransactionForBinder(
  value: unknown,
  binder: ApplicationPhysicalDatabaseBinder,
): value is ApplicationTransaction {
  return (
    typeof value === "object" &&
    value !== null &&
    APPLICATION_TRANSACTION_BINDERS.get(value as ApplicationTransaction) === binder
  );
}

interface TransactionState {
  rollbackOuter: boolean;
}

function forgedRequestIdentity(): Error {
  return Object.assign(new Error("application request record supplied transaction identity"), {
    code: "KST_REQUEST_RECORD_WRITE_FAILED" as const,
    fault: "system" as const,
  });
}

function assertNoSubstrateTxn(record: ApplicationRequestRecord): ApplicationRequestRecord {
  if (typeof record !== "object" || record === null || types.isProxy(record))
    throw forgedRequestIdentity();
  try {
    const prototype = Object.getPrototypeOf(record);
    if ((prototype !== Object.prototype && prototype !== null) || "substrateTxn" in record)
      throw forgedRequestIdentity();
  } catch {
    throw forgedRequestIdentity();
  }
  return record;
}

function transactionSurface(
  physical: ApplicationPhysicalDatabase,
  moduleDatabase: boolean,
  state: TransactionState,
): ApplicationTransaction {
  const project: ApplicationProjectTransaction = Object.freeze({
    selectById: (entity: string, id: string) => physical.selectEntityById(entity, id),
    selectByIdForUpdate: (entity: string, id: string) =>
      physical.selectEntityByIdForUpdate(entity, id),
    readable: (entity: string, id: string, context: AccessContext) =>
      physical.entityReadable(entity, id, context),
    insert: (entity: string, values: PhysicalEntityRow) => physical.insertEntity(entity, values),
    update: (entity: string, id: string, values: PhysicalEntityRow) =>
      physical.updateEntity(entity, id, values),
    delete: (entity: string, id: string) => physical.deleteEntity(entity, id),
    ...(moduleDatabase
      ? {
          executeAuthorized: (packet: AuthorizedModulePacket) => physical.executeAuthorized(packet),
          operationSavepoint: () => physical.operationSavepoint(),
          transactionAborted: () => physical.transactionAborted(),
        }
      : {}),
  });
  const request: ApplicationRequestTransaction = Object.freeze({
    append: (record: ApplicationRequestRecord) =>
      physical.appendRequestRecord(assertNoSubstrateTxn(record)),
    async appendSuccess(record: ApplicationSuccessRequestRecord): Promise<SubstrateTxn> {
      assertNoSubstrateTxn(record);
      const substrateTxn = await physical.currentTransactionIdentity();
      await physical.appendRequestRecord({ ...record, substrateTxn });
      return substrateTxn;
    },
  });
  const invocation: ApplicationInvocationTransaction = Object.freeze({
    async transactAttempt(
      invocationId: InvocationId,
      fence: number,
      work: () => Promise<JournalAttemptWork>,
    ) {
      const run = await physical.transactInvocationAttempt(invocationId, fence, work);
      if (run.rollbackOuter) state.rollbackOuter = true;
      return run.result;
    },
  });
  const storage: ApplicationStorageTransaction = Object.freeze({
    lookupObject: (hash: ContentHash) => physical.lookupStorageObject(hash),
    lookupRefs: (hash: ContentHash) => physical.lookupStorageRefs(hash),
    executeWriteBatch: (writes: readonly ExactApplicationWrite[]) =>
      physical.executeStorageWriteBatch(writes),
  });

  return Object.freeze({
    project,
    request,
    invocation,
    storage,
  });
}

/** Mark `transaction` as one of `binder`'s, for {@link isApplicationTransactionForBinder}. */
function registered(
  transaction: ApplicationTransaction,
  binder: ApplicationPhysicalDatabaseBinder,
): ApplicationTransaction {
  APPLICATION_TRANSACTION_BINDERS.set(transaction, binder);
  return transaction;
}

export type FacetMethod = (...args: unknown[]) => unknown;

const NESTED_ATTEMPT = Object.freeze({
  ok: false as const,
  reason: "attempt-already-open" as const,
});

/** A frozen copy of `surface` whose every facet method is `wrap`'s replacement for it. */
export function mapSurface(
  surface: ApplicationTransaction,
  wrap: (facet: keyof ApplicationTransaction, name: string, method: FacetMethod) => FacetMethod,
): ApplicationTransaction {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(surface).map(([facet, methods]) => [
        facet,
        Object.freeze(
          Object.fromEntries(
            Object.entries(methods as Record<string, FacetMethod>).map(([name, method]) => [
              name,
              wrap(facet as keyof ApplicationTransaction, name, method),
            ]),
          ),
        ),
      ]),
    ),
  ) as unknown as ApplicationTransaction;
}

/**
 * `method`, run in the async context current now. A handle it returns or resolves to (an object
 * holding functions, such as an operation savepoint's `release` and `rollback`) has its functions
 * bound the same way, so every statement it issues later runs in this context too.
 */
function bindToContext(method: FacetMethod): FacetMethod {
  return AsyncResource.bind((...args: unknown[]) => {
    const result = method(...args);
    return result instanceof Promise ? result.then(bindHandle) : bindHandle(result);
  });
}

function bindHandle(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const entries = Object.entries(value);
  if (!entries.some(([, member]) => typeof member === "function")) return value;
  return Object.freeze(
    Object.fromEntries(
      entries.map(([name, member]) => [
        name,
        typeof member === "function" ? bindToContext(member as FacetMethod) : member,
      ]),
    ),
  );
}

/** A database call reached an attempt whose transaction refused it, such as after a later fence. */
function attemptNotOpen(cause: JournalResult<JournalAttemptTransactionResult>): Error {
  return Object.assign(
    new Error(
      "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN: the invocation attempt is not open",
      { cause },
    ),
    {
      code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" as const,
      fault: "system" as const,
    },
  );
}

/** One invocation attempt's transaction, begun by `begin` and ended by `finish`. */
interface AttemptTransaction {
  /**
   * The begun transaction's facets, once it locked the invocation and rechecked the fence. They and
   * the handles they return are bound to the transaction callback's async context, so statements
   * arriving from Worker messages run inside its rollback boundary. A refusal (a later fence)
   * rejects it.
   */
  readonly ready: Promise<ApplicationTransaction>;
  readonly current: () => ApplicationTransaction | undefined;
  /** Hand the transaction work's settled decision and answer what it recorded. */
  readonly finish: (
    settled: PromiseSettledResult<JournalAttemptWork>,
  ) => Promise<JournalResult<JournalAttemptTransactionResult>>;
}

/**
 * Compose one reusable project binder with the database vehicle. The binder
 * already owns the one frozen canonical projection; each entry binds only a
 * fresh transaction-local proxy and semantic wrapper to that shared identity.
 */
export function createApplicationTransactionRunner(
  port: DatabasePort,
  binder: ApplicationPhysicalDatabaseBinder,
  wake?: ProjectChangeWakeHint,
): ApplicationTransactionRunner {
  const moduleAuthority = binder.moduleAuthority;
  const transaction = async <T>(
    callback: (transaction: ApplicationTransaction) => T | Promise<T>,
  ): Promise<T> => {
    const forceRollback = Object.freeze({ kind: "application-rollback" as const });
    let callbackReturned = false;
    let callbackValue!: T;
    let committedCursor: Awaited<
      ReturnType<ApplicationPhysicalDatabase["changeJournal"]["appendRecordedChangeFacts"]>
    >;
    try {
      const result = await port.transaction(async (session) => {
        const physical = await binder.bind(session);
        const state: TransactionState = { rollbackOuter: false };
        callbackValue = await callback(
          registered(transactionSurface(physical, moduleAuthority !== undefined, state), binder),
        );
        callbackReturned = true;
        if (state.rollbackOuter) throw forceRollback;
        committedCursor = await physical.changeJournal.appendRecordedChangeFacts();
        return callbackValue;
      });
      if (committedCursor !== undefined) {
        try {
          wake?.(committedCursor);
        } catch {
          // The durable journal is authoritative; wake delivery is deliberately lossy.
        }
      }
      return result;
    } catch (error) {
      if (error === forceRollback && callbackReturned) return callbackValue;
      // A COMMIT whose durable flush the browser refused for quota (KST_BROWSER_STORAGE_QUOTA_EXCEEDED).
      throw browserStorageQuotaFault(error) ?? databaseBusyFault(error) ?? error;
    }
  };
  const beginAttempt = (invocationId: InvocationId, fence: number): AttemptTransaction => {
    let answered: JournalResult<JournalAttemptTransactionResult> | undefined;
    let current: ApplicationTransaction | undefined;
    let resolveReady!: (transaction: ApplicationTransaction) => void;
    let rejectReady!: (reason: unknown) => void;
    const ready = new Promise<ApplicationTransaction>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    ready.catch(() => undefined);
    let decide!: (settled: PromiseSettledResult<JournalAttemptWork>) => void;
    const decided = new Promise<PromiseSettledResult<JournalAttemptWork>>((resolve) => {
      decide = resolve;
    });
    const outcome = (async (): Promise<JournalResult<JournalAttemptTransactionResult>> => {
      try {
        return await transaction(async (application) => {
          answered = await application.invocation.transactAttempt(invocationId, fence, async () => {
            current = mapSurface(application, (_facet, _name, method) => bindToContext(method));
            resolveReady(current);
            const settled = await decided;
            if (settled.status === "rejected") throw settled.reason;
            return settled.value;
          });
          return answered;
        });
      } catch (error) {
        const refusal = answered?.ok === false ? answered.refusal : undefined;
        return journalFailure(storageRefusalOf(error) ?? refusal);
      }
    })();
    // Settled before work's turn (a refusal): the body's database call fails.
    void outcome.then((result) => rejectReady(attemptNotOpen(result)));
    return {
      ready,
      current: () => current,
      finish(settled) {
        decide(settled);
        return outcome;
      },
    };
  };
  /** The facets and methods of a transaction; built over no database, its methods never run. */
  const shape = transactionSurface(
    undefined as unknown as ApplicationPhysicalDatabase,
    moduleAuthority !== undefined,
    { rollbackOuter: false },
  );
  return Object.freeze({
    ...(moduleAuthority === undefined ? {} : { moduleAuthority }),
    transaction,
    async transactInvocationAttempt(
      invocationId: InvocationId,
      fence: number,
      work: (transaction: ApplicationTransaction) => Promise<JournalAttemptWork>,
    ): Promise<JournalResult<JournalAttemptTransactionResult>> {
      let attempt: AttemptTransaction | undefined;
      const begin = () => (attempt ??= beginAttempt(invocationId, fence));
      const lazy = mapSurface(shape, (facet, name) => {
        // The body is already inside this attempt.
        if (facet === "invocation") return async () => NESTED_ATTEMPT;
        // The one synchronous method: before the transaction begins, no statement has failed.
        if (name === "transactionAborted") {
          return () => attempt?.current()?.project.transactionAborted?.() === true;
        }
        return async (...args) =>
          ((await begin().ready)[facet] as unknown as Record<string, FacetMethod>)[name]!(...args);
      });
      let settled: PromiseSettledResult<JournalAttemptWork>;
      try {
        settled = { status: "fulfilled", value: await work(registered(lazy, binder)) };
      } catch (reason) {
        settled = { status: "rejected", reason };
      }
      return begin().finish(settled);
    },
  });
}
