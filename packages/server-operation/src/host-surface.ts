/**
 * Host-privileged surface for `@karst/server-operation` (`./host` export).
 *
 * Manufactures and inspects authority-bearing values. App/consumer code must
 * import only from `.`; hosts and tests use this subpath.
 */

import { types } from "node:util";

import {
  createMemoryOperationHost as createPortableMemoryOperationHost,
  validateCatalogRef,
  type HostRefValidation,
  type MemoryHostOptions,
  type OperationHost,
} from "./host";
import {
  createExecutionCoordinator as createPortableExecutionCoordinator,
  runRead as runPortableRead,
  type ExecutionCoordinatorOptions,
} from "./execution";
import type { JournalPort } from "./journal";
import {
  createMemoryJournal as createPortableMemoryJournal,
  type MemoryJournalOptions,
} from "./memory-journal";

export {
  mintServerFunctionRef,
  serverFunctionRefMeta,
  isServerFunctionRef,
  type ServerFunctionRef,
  type ServerFunctionRefMeta,
  type ServerCallableContract,
} from "./contracts";

export {
  mintInvocationId,
  isInvocationId,
  callableIdentityKey,
  type InvocationId,
  type CallableIdentity,
} from "./identity";

export { validateCatalogRef };
export type { HostRefValidation, MemoryHostOptions, OperationHost };

export type {
  DurableJournalRecord,
  JournalAcceptRecord,
  JournalCorrelationClaim,
  JournalCorrelationRequest,
  JournalCorrelationResult,
  JournalAttempt,
  JournalAttemptTransactionResult,
  JournalAttemptWork,
  JournalErr,
  JournalImmediateTerminal,
  JournalOk,
  JournalPhase,
  JournalPort,
  JournalResult,
  JournalTerminalOutcome,
} from "./journal";

export type {
  AttemptExecutionResult,
  DomainOp,
  DriveResult,
  ExecutionAcceptInput,
  ExecutionBinding,
  ExecutionBindingResolver,
  ExecutionCoordinator,
  ExecutionCoordinatorOptions,
  ExecutionMetrics,
  ImmediateRunSet,
  OperationResponse,
  ReadOutcome,
  RecoverResult,
  UnsettledFailure,
  TerminalOutcome,
} from "./execution";

/** Host-minted action result with its response selection (see {@link OperationResponse}). */
export {
  operationResponse,
  immediateCompletion,
  immediateWroteNothing,
  createImmediateRunSet,
} from "./execution";

export { copyImmediateTerminal } from "./journal";

export { journalAttemptKey, journalRecordKey, parseJournalAttemptKey } from "./journal-key";

export type { MemoryJournalOptions, MemoryJournalTransaction } from "./memory-journal";

/** Node-host Memory adapter with mandatory transparent-Proxy refusal. */
export function createMemoryJournal(): JournalPort<undefined>;
export function createMemoryJournal<TTransactionContext>(
  options: Omit<MemoryJournalOptions<TTransactionContext>, "walkOptions">,
): JournalPort<TTransactionContext>;
export function createMemoryJournal<TTransactionContext = undefined>(
  options: Omit<MemoryJournalOptions<TTransactionContext>, "walkOptions"> = {},
): JournalPort<TTransactionContext> {
  return createPortableMemoryJournal({
    ...options,
    walkOptions: { isExotic: types.isProxy },
  });
}

/** Node-host coordinator with detector propagation fixed at the boundary. */
export function createExecutionCoordinator<TTransactionContext = undefined>(
  journal: JournalPort<TTransactionContext>,
  options: Omit<ExecutionCoordinatorOptions<TTransactionContext>, "walkOptions"> = {},
) {
  return createPortableExecutionCoordinator(journal, {
    ...options,
    walkOptions: { isExotic: types.isProxy },
  });
}

/** Node-host {@link runPortableRead} with the same Proxy detector. */
export function runRead(input: Parameters<typeof runPortableRead>[0]) {
  return runPortableRead(input, { isExotic: types.isProxy });
}

/**
 * Host-only composition with Node's mandatory transparent-Proxy detector.
 * Portable primitives contain throwing reflection traps; the trusted host
 * additionally refuses every Proxy identity before durable acceptance.
 */
export function createMemoryOperationHost<TTransactionContext = undefined>(
  options: MemoryHostOptions<TTransactionContext>,
): OperationHost<TTransactionContext> {
  return createPortableMemoryOperationHost(options, {
    isExotic: types.isProxy,
  });
}

/** Host utilities for sanitized failure projection (not on public `.`). */
export {
  sanitizeFailure,
  stripUnsafePayload,
  isSecretBearingKey,
  systemFault4723,
  systemFault4724,
  systemFault4836,
  uncodedHandlerFailure,
  validateAndSanitizePublishedFault,
  KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  KST_SERVER_TRANSPORT_UNAVAILABLE,
  KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN,
  MSG_HANDLER_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  type SanitizedFault,
  type SanitizedFaultPhase,
  type DurableFaultPhase,
  type SanitizeFailureOptions,
  type ServerOperationSystemCode,
  type ValidationFailure,
  type FaultValidationResult,
} from "./failure";

/** Branded coded handler reject — settles as a user-reject terminal, not KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN. */
export {
  HandlerReject,
  isHandlerReject,
  publishHandlerReject,
  validatePublishedHandlerReject,
  type HandlerRejectFields,
  type PublishedHandlerReject,
} from "./handler-reject";

export {
  KST_SERVER_RESULT_NOT_TRANSPORTABLE,
  resultNotTransportable,
  type ResultRefusal,
} from "./result-refusal";
