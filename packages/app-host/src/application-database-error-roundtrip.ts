import { AsyncResource } from "node:async_hooks";
import { types } from "node:util";

import { readTrustedApplicationWriteReject } from "./application-write-stage.js";
import {
  readTrustedApplicationDatabaseError,
  type TrustedApplicationDatabaseError,
} from "./physical-database.js";
import type { DatabaseOperationSavepoint } from "./database-port.js";
import type {
  AuthorizedModulePacket,
  ModuleCollectionOperations,
  ModuleDatabaseQueryCall,
} from "./module-database.js";

const RESERVED_DATABASE_CODES = new Set([
  "KST_UNIQUE_FIELD_CONFLICT",
  "KST_REFERENCE_CONSTRAINT_VIOLATED",
  "KST_DATABASE_EXECUTION_FAILED",
  "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
]);
const WIRE_ERROR_KEYS = new Set<PropertyKey>([
  "stack",
  "message",
  "name",
  "code",
  "fault",
  "repair",
  "reason",
  "linkedMeters",
]);

interface CapturedApplicationDatabaseError {
  readonly error: object;
  readonly details: TrustedApplicationDatabaseError;
}

function ownDataValue(
  value: object,
  key: PropertyKey,
): { readonly present: boolean; readonly value?: unknown } | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined) return { present: false };
  return "value" in descriptor ? { present: true, value: descriptor.value } : undefined;
}

function exactWireValue(
  candidate: unknown,
  expected: unknown,
  seen = new WeakSet<object>(),
  depth = 0,
): boolean {
  if (
    candidate === null ||
    expected === null ||
    typeof candidate !== "object" ||
    typeof expected !== "object"
  )
    return Object.is(candidate, expected);
  if (depth > 16 || seen.has(candidate) || types.isProxy(candidate)) return false;
  seen.add(candidate);
  try {
    if (Array.isArray(candidate) !== Array.isArray(expected)) return false;
    if (Object.getPrototypeOf(candidate) !== Object.getPrototypeOf(expected)) return false;
    const candidateKeys = Reflect.ownKeys(candidate);
    const expectedKeys = Reflect.ownKeys(expected);
    if (
      candidateKeys.length !== expectedKeys.length ||
      candidateKeys.some((key, index) => key !== expectedKeys[index])
    )
      return false;
    return candidateKeys.every((key) => {
      const candidateDescriptor = Object.getOwnPropertyDescriptor(candidate, key);
      const expectedDescriptor = Object.getOwnPropertyDescriptor(expected, key);
      return (
        candidateDescriptor !== undefined &&
        expectedDescriptor !== undefined &&
        "value" in candidateDescriptor &&
        "value" in expectedDescriptor &&
        exactWireValue(candidateDescriptor.value, expectedDescriptor.value, seen, depth + 1)
      );
    });
  } catch {
    return false;
  } finally {
    seen.delete(candidate);
  }
}

function matchesCaptured(wireError: object, captured: CapturedApplicationDatabaseError): boolean {
  if (types.isProxy(wireError)) return false;
  try {
    const prototype = Object.getPrototypeOf(wireError);
    if (prototype !== Object.prototype && prototype !== Error.prototype) return false;
    const keys = Reflect.ownKeys(wireError);
    if (keys.some((key) => !WIRE_ERROR_KEYS.has(key))) return false;
    if (
      keys.some((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(wireError, key);
        return descriptor === undefined || !("value" in descriptor);
      })
    )
      return false;
    const code = ownDataValue(wireError, "code");
    const fault = ownDataValue(wireError, "fault");
    const message = ownDataValue(wireError, "message");
    const repair = ownDataValue(wireError, "repair");
    if (
      code === undefined ||
      fault === undefined ||
      message === undefined ||
      repair === undefined
    ) {
      return false;
    }
    return (
      code.present &&
      fault.present &&
      message.present &&
      Object.is(code.value, captured.details.code) &&
      Object.is(fault.value, captured.details.fault) &&
      Object.is(message.value, captured.details.message) &&
      (captured.details.repair === undefined
        ? !repair.present
        : repair.present && exactWireValue(repair.value, captured.details.repair))
    );
  } catch {
    return false;
  }
}

function reservedOrHostileWireCode(error: object): boolean {
  let current: object | null = error;
  try {
    for (let depth = 0; current !== null && depth <= 8; depth += 1) {
      if (types.isProxy(current)) return true;
      const code = ownDataValue(current, "code");
      if (code === undefined) return true;
      if (code.present) {
        return typeof code.value === "string" && RESERVED_DATABASE_CODES.has(code.value);
      }
      current = Object.getPrototypeOf(current) as object | null;
    }
    return current !== null;
  } catch {
    return true;
  }
}

function restoreOrScrub(
  captured: readonly CapturedApplicationDatabaseError[],
  error: unknown,
): unknown {
  if (typeof error !== "object" || error === null) return error;
  const match = captured.find((candidate) => matchesCaptured(error, candidate));
  if (match !== undefined) return match.error;
  return reservedOrHostileWireCode(error) ? new Error() : error;
}

/** KST_REQUEST_TRANSACTION_ABORTED for a server function; an HTTP handler supplies its own with `method` and `path`. */
function requestTransactionAborted(): Error & TrustedApplicationDatabaseError {
  return Object.assign(new Error("KST_REQUEST_TRANSACTION_ABORTED: request-transaction-aborted"), {
    code: "KST_REQUEST_TRANSACTION_ABORTED" as const,
    fault: "user" as const,
    repair: Object.freeze({ id: "isolate-failed-statement" }),
  });
}

/**
 * Sole worker boundary for optional transaction-local database packets. It
 * captures branded packet failures and restores them only after an exact,
 * bounded, data-descriptor-only worker round trip. Reserved forgeries become
 * uncoded errors even when no packet authority was supplied.
 *
 * Each worker collection operation opens one adapter-internal savepoint with
 * its first statement when the owning transaction has one.
 * The worker serializes its invocation's database work, so no other
 * statement runs while an operation is open. A failed operation rolls back to
 * its savepoint and the transaction stays usable. A successful one is released
 * when the next operation opens, or by the owner's commit or rollback boundary;
 * on an immediate entry the worker ends it (`end`), which commits it, before the
 * operation returns to authored code.
 *
 * An authored `transaction` holds one scope across its callback: on an immediate entry
 * one owner transaction (`transactionScope`), otherwise, and when nested, a savepoint. It
 * stacks, and the operations inside are savepoints in it. Rolling a scope back also clears the
 * failures below raised inside it, since nothing of them remains. A scope still open when the
 * invocation returns rolls back and refuses, or a whole-handler commit would save half of it.
 *
 * The savepoint calls arrive from the worker message handler, so they run in
 * the invocation's async context like the bound statement adapter.
 *
 * Failures that leave the transaction unusable are sticky: the invocation
 * fails with them even when authored code catches and returns. They are a
 * failed multi-row insert outside any operation (earlier rows may be written),
 * an operation statement failure never rolled back (its rollback was refused or
 * lost), and a failed rollback. Last, a statement PostgreSQL failed outside an
 * operation's savepoint (a native `drizzle` statement) leaves the transaction
 * aborted. While it is aborted, every later statement and operation refuses
 * `aborted()` (KST_REQUEST_TRANSACTION_ABORTED) before reaching the database, and so does a return
 * unless the invocation discards its writes (a thrown redirect). The
 * transaction never commits a prefix.
 */
export async function invokeApplicationDatabaseWorker<T>(
  executeAuthorized: ModuleDatabaseQueryCall | undefined,
  invoke: (databaseQuery: ModuleDatabaseQueryCall | undefined) => Promise<T>,
  options: {
    readonly aborted?: () => Error & TrustedApplicationDatabaseError;
    /** True once the invocation's outcome discards its writes, as a thrown redirect does. */
    readonly discardsWrites?: () => boolean;
    /** Each statement outside an operation is its own transaction, so its failure leaves nothing. */
    readonly statementsCommitAlone?: boolean;
  } = {},
): Promise<T> {
  const aborted = options.aborted ?? requestTransactionAborted;
  const captured: CapturedApplicationDatabaseError[] = [];
  /** The refusal crosses the worker when authored code rethrows it, so it is restored like a packet failure. */
  const refuseIfAborted = (): void => {
    if (executeAuthorized?.transactionAborted?.() !== true) return;
    const error = aborted();
    captured.push(Object.freeze({ error, details: error }));
    throw error;
  };
  const stickyFailures: unknown[] = [];
  // Row staging translates physical failures into its own private
  // writer brand; both retain authoritative transaction-local details.
  const captureTrusted = (error: unknown): void => {
    const details =
      readTrustedApplicationDatabaseError(error) ?? readTrustedApplicationWriteReject(error);
    if (details !== undefined && typeof error === "object" && error !== null) {
      captured.push(Object.freeze({ error, details }));
    }
  };
  interface OpenOperation {
    readonly ordinal: number;
    readonly savepoint: DatabaseOperationSavepoint;
    failure?: { readonly error: unknown };
  }
  let open: OpenOperation | undefined;
  let lastOrdinal = 0;
  interface OpenScope {
    readonly ordinal: number;
    readonly savepoint: DatabaseOperationSavepoint;
    /** Sticky failures at open: any later one was raised inside this scope. */
    readonly stickyMark: number;
  }
  const scopes: OpenScope[] = [];
  let scopesOpening = 0;
  const boundExecuteAuthorized =
    executeAuthorized === undefined ? undefined : AsyncResource.bind(executeAuthorized);
  const openSavepoint = executeAuthorized?.operationSavepoint;
  const openScope = executeAuthorized?.transactionScope ?? openSavepoint;
  const unbalanced = (): Error =>
    Object.assign(
      new Error("KST_REQUEST_RECORD_WRITE_FAILED: collection operation boundary is unbalanced"),
      {
        code: "KST_REQUEST_RECORD_WRITE_FAILED" as const,
        fault: "system" as const,
      },
    );
  /** A control statement in a failed transaction poisons the session, so nothing else may be open. */
  const settleOpen = async (): Promise<void> => {
    const previous = open;
    open = undefined;
    if (previous?.failure !== undefined) stickyFailures.push(previous.failure.error);
    await previous?.savepoint.release();
  };
  const rollbackScope = async (scope: OpenScope): Promise<void> => {
    open = undefined;
    try {
      await scope.savepoint.rollback();
    } catch (error) {
      stickyFailures.push(error);
      throw error;
    }
    stickyFailures.length = scope.stickyMark;
  };
  const innermostScope = (ordinal: number): OpenScope => {
    const scope = scopes.at(-1);
    if (scope?.ordinal !== ordinal) throw unbalanced();
    scopes.pop();
    return scope;
  };
  const collectionOperations: ModuleCollectionOperations | undefined =
    openSavepoint === undefined || openScope === undefined
      ? undefined
      : Object.freeze({
          statement: AsyncResource.bind(
            async <R>(ordinal: number, opening: boolean, run: () => Promise<R>): Promise<R> => {
              if (opening) {
                if (ordinal <= lastOrdinal) throw unbalanced();
                lastOrdinal = ordinal;
                refuseIfAborted();
                await settleOpen();
                open = { ordinal, savepoint: await openSavepoint() };
              } else if (open?.ordinal !== ordinal) {
                throw unbalanced();
              }
              const current = open;
              if (current === undefined) throw unbalanced();
              try {
                return await run();
              } catch (error) {
                // The operation's savepoint, or its own sticky failure, covers this statement.
                const rowList = stickyFailures.indexOf(error);
                if (rowList !== -1) stickyFailures.splice(rowList, 1);
                current.failure ??= { error };
                throw error;
              }
            },
          ),
          rollback: AsyncResource.bind(async (ordinal: number): Promise<void> => {
            // An operation whose opening statement never reached the database has nothing to undo.
            if (open?.ordinal !== ordinal) return;
            const current = open;
            open = undefined;
            try {
              await current.savepoint.rollback();
            } catch (error) {
              stickyFailures.push(error);
              throw error;
            }
          }),
          end: AsyncResource.bind(async (ordinal: number): Promise<void> => {
            // An operation that never reached the database has nothing to commit.
            if (open?.ordinal !== ordinal) return;
            const current = open;
            open = undefined;
            // A statement failed and the operation returned anyway: COMMIT would save a prefix,
            // or end as ROLLBACK and report nothing.
            if (current.failure !== undefined) {
              await current.savepoint.rollback();
              throw current.failure.error;
            }
            try {
              await current.savepoint.release();
            } catch (error) {
              captureTrusted(error);
              throw error;
            }
          }),
          transactionOpen: AsyncResource.bind(async (ordinal: number): Promise<void> => {
            if (ordinal <= lastOrdinal) throw unbalanced();
            lastOrdinal = ordinal;
            scopesOpening += 1;
            try {
              refuseIfAborted();
              await settleOpen();
              const savepoint = await openScope();
              scopes.push({ ordinal, savepoint, stickyMark: stickyFailures.length });
            } catch (error) {
              captureTrusted(error);
              throw error;
            } finally {
              scopesOpening -= 1;
            }
          }),
          transactionCommit: AsyncResource.bind(async (ordinal: number): Promise<void> => {
            const scope = innermostScope(ordinal);
            try {
              refuseIfAborted();
              await settleOpen();
              if (stickyFailures.length > scope.stickyMark) {
                throw stickyFailures[scope.stickyMark];
              }
            } catch (error) {
              captureTrusted(error);
              await rollbackScope(scope);
              throw error;
            }
            try {
              await scope.savepoint.release();
            } catch (error) {
              captureTrusted(error);
              // A failed COMMIT ended its transaction; a failed release leaves the owner's unusable.
              if (options.statementsCommitAlone !== true || scopes.length > 0) {
                stickyFailures.push(error);
              }
              throw error;
            }
          }),
          transactionRollback: AsyncResource.bind(async (ordinal: number): Promise<void> => {
            await rollbackScope(innermostScope(ordinal));
          }),
        });
  const query =
    boundExecuteAuthorized === undefined
      ? undefined
      : async (packet: AuthorizedModulePacket) => {
          refuseIfAborted();
          try {
            return await boundExecuteAuthorized(packet);
          } catch (error) {
            captureTrusted(error);
            // A row list PostgreSQL failed aborted the transaction: the abort covers it.
            if (
              packet.operation.kind === "insert-rows" &&
              (options.statementsCommitAlone !== true || scopes.length > 0) &&
              executeAuthorized?.transactionAborted?.() !== true
            ) {
              stickyFailures.push(error);
            }
            throw error;
          }
        };
  const databaseQuery: ModuleDatabaseQueryCall | undefined =
    query === undefined
      ? undefined
      : collectionOperations === undefined
        ? query
        : Object.assign(query, { collectionOperations });
  let value: T;
  try {
    value = await invoke(databaseQuery);
  } catch (error) {
    throw restoreOrScrub(captured, error);
  }
  if (scopes.length > 0 || scopesOpening > 0) {
    for (const scope of scopes.splice(0).reverse()) {
      await rollbackScope(scope).catch(() => undefined);
    }
    throw Object.assign(
      new Error(
        "KST_TRANSACTION_WORK_OUTLIVED_CALLBACK: transaction still open when the invocation returned",
      ),
      {
        code: "KST_TRANSACTION_WORK_OUTLIVED_CALLBACK" as const,
        fault: "user" as const,
        repair: Object.freeze({
          id: "keep-work-inside-transaction",
          params: Object.freeze({ reason: "open-at-return" }),
        }),
      },
    );
  }
  if (open?.failure !== undefined) stickyFailures.push(open.failure.error);
  const failure = stickyFailures[0];
  if (failure !== undefined) {
    const match = captured.find((candidate) => candidate.error === failure);
    throw match !== undefined ? match.error : restoreOrScrub(captured, failure);
  }
  if (options.discardsWrites?.() !== true) refuseIfAborted();
  return value;
}
