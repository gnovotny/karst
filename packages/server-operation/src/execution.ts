/**
 * Async execution coordinator.
 * The journal adapter owns the local-storage transaction callback. The domain
 * operation runs inside that callback and the adapter records its canonical
 * result in the same transaction. Recovery rebinds callable meaning from an
 * exact trusted-host resolver, verifies it against the durable full-contract
 * encoding, and never persists raw JavaScript values.
 */

import {
  decodeCallableBinding,
  decodeOperationResponse,
  decodeOperationResult,
  decodeTransportTuple,
  encodeOperationResponse,
  encodeTransportTuple,
  encodeTransportValue,
  type OperationRedirect,
  type OperationResponseMetadata,
} from "./canonical-codec";
import { validateCallableContract, type ServerCallableContract } from "./contracts";
import { isUncodedHandlerFailure, type DurableFaultPhase, type SanitizedFault } from "./failure";
import {
  systemFault4723,
  systemFault4724,
  systemFault4836,
  validateAndSanitizePublishedFault,
} from "./failure";
import {
  isHandlerReject,
  isStorageRefusal,
  publishHandlerReject,
  validatePublishedHandlerReject,
  type PublishedHandlerReject,
} from "./handler-reject";
import { isInvocationId, type CallableIdentity, type InvocationId } from "./identity";
import { resultNotTransportable, resultRefusal } from "./result-refusal";
import { copyImmediateTerminal } from "./journal";
import type {
  DurableJournalRecord,
  JournalAttempt,
  JournalAttemptTransactionResult,
  JournalErr,
  JournalImmediateTerminal,
  JournalPort,
  JournalResult,
  JournalTerminalOutcome,
} from "./journal";
import {
  structuralCopyAndFreeze,
  validateAndFreeze,
  validateTransportTuple,
} from "./transport-value";
import type { TransportWalkOptions } from "./transport-walk";

export type DomainOp<TTransactionContext = undefined> = (
  args: readonly unknown[],
  transaction: TTransactionContext,
) => unknown;

/**
 * A domain-op result with the author's response metadata: a returned Solid
 * `reload` / `respond` selection, or a thrown `redirect(...)`. A redirect
 * commits with its attempt's domain work discarded. Only the trusted host
 * mints one; WeakSet identity, so no returned application value can
 * impersonate it.
 */
export interface OperationResponse extends OperationResponseMetadata {
  readonly value: unknown;
}

const OPERATION_RESPONSES = new WeakSet<object>();

export function operationResponse(
  value: unknown,
  metadata: OperationResponseMetadata,
): OperationResponse {
  const response: OperationResponse = Object.freeze({
    value,
    ...(metadata.revalidate === undefined ? {} : { revalidate: metadata.revalidate }),
    ...(metadata.redirect === undefined ? {} : { redirect: metadata.redirect }),
  });
  OPERATION_RESPONSES.add(response);
  return response;
}

function isOperationResponse(value: unknown): value is OperationResponse {
  return typeof value === "object" && value !== null && OPERATION_RESPONSES.has(value);
}

/**
 * An immediate domain op's return: its result, and the writes that commit with that result. The
 * op itself ran outside any transaction, so it receives none. Only the trusted host mints one.
 */
interface ImmediateCompletion {
  readonly value: unknown;
  readonly write: (transaction: never) => Promise<void>;
}

const IMMEDIATE_COMPLETIONS = new WeakMap<object, ImmediateCompletion>();

export function immediateCompletion<TTransactionContext>(
  value: unknown,
  write: (transaction: TTransactionContext) => Promise<void>,
): object {
  const completion = Object.freeze({ value, write });
  IMMEDIATE_COMPLETIONS.set(completion, completion as ImmediateCompletion);
  return completion;
}

const IMMEDIATE_UNWRITTEN = new WeakSet<object>();

/**
 * Marks what an immediate domain op threw when it could write nothing (every write of its image
 * refuses, as during a server preview): its attempt rolls back and settles `rejected` or `failed`
 * as a transaction-mode one does, not `kept-writes`. Only the trusted host marks.
 */
export function immediateWroteNothing<T>(error: T): T {
  if (typeof error === "object" && error !== null) IMMEDIATE_UNWRITTEN.add(error);
  return error;
}

/**
 * The attempts running on this host, by invocation id. Durable state cannot tell a running attempt
 * from a lost one, and coordinators are per version, so the host shares one set across them. A
 * count, because two coordinators can race to open one attempt. Immediate runs are entered before
 * their fence opens; transaction-mode runs while their body runs, which holds no lock before its
 * first database call.
 */
export interface ImmediateRunSet {
  enter(invocationId: string): void;
  leave(invocationId: string): void;
  has(invocationId: string): boolean;
}

export function createImmediateRunSet(): ImmediateRunSet {
  const running = new Map<string, number>();
  return Object.freeze({
    enter(invocationId: string) {
      running.set(invocationId, (running.get(invocationId) ?? 0) + 1);
    },
    leave(invocationId: string) {
      const count = (running.get(invocationId) ?? 1) - 1;
      if (count === 0) running.delete(invocationId);
      else running.set(invocationId, count);
    },
    has: (invocationId: string) => running.has(invocationId),
  });
}

export interface ExecutionMetrics {
  attemptCount: number;
  commitCount: number;
  terminalCount: number;
  lateDeliveryCount: number;
}

export interface ExecutionAcceptInput<TTransactionContext = undefined> {
  readonly invocationId: InvocationId;
  readonly contract: ServerCallableContract;
  readonly encodedArgs: string;
  readonly frozenArgs: readonly unknown[];
  readonly domainOp: DomainOp<TTransactionContext>;
  /** The journal row's requester (`JournalAcceptRecord.requester`); absent is `person`. */
  readonly requester?: "agent";
}

export interface ExecutionBinding<TTransactionContext = undefined> {
  readonly contract: ServerCallableContract;
  readonly domainOp: DomainOp<TTransactionContext>;
}

export type ExecutionBindingResolver<TTransactionContext = undefined> = (
  identity: Readonly<CallableIdentity>,
  /** The accepted invocation; an immediate `domainOp` receives no attempt to read it from. */
  invocationId: InvocationId,
) =>
  | ExecutionBinding<TTransactionContext>
  | undefined
  | Promise<ExecutionBinding<TTransactionContext> | undefined>;

export interface ExecutionCoordinatorOptions<TTransactionContext = undefined> {
  /**
   * Host-authoritative `(callableId, version)` resolver. Its returned contract
   * must reproduce the accepted record's exact durable binding encoding.
   */
  readonly resolveBinding?: ExecutionBindingResolver<TTransactionContext>;
  readonly walkOptions?: TransportWalkOptions;
  /** This host's running immediate attempts; absent, this coordinator's own. */
  readonly immediateRuns?: ImmediateRunSet;
}

export type TerminalOutcome =
  | {
      readonly kind: "succeeded";
      readonly encodedResult: string;
      readonly result: unknown;
      /** The committed response selection; absent when the author omitted it. */
      readonly revalidate?: string;
      /** A thrown `redirect(...)`; its attempt committed no domain work. */
      readonly redirect?: OperationRedirect;
    }
  | {
      readonly kind: "failed";
      readonly fence: number;
      readonly fault: SanitizedFault;
    }
  | {
      readonly kind: "rejected";
      readonly fence: number;
      readonly reject: PublishedHandlerReject;
    }
  | JournalImmediateTerminal;

/**
 * A drive or accept that ended in no terminal. `fault` is the coordinator's own account; `refusal`,
 * when present, is the coded reject the author reads instead because the store refused the write.
 */
export interface UnsettledFailure {
  readonly ok: false;
  readonly fault: SanitizedFault;
  readonly refusal?: PublishedHandlerReject;
}

export type DriveResult =
  | { readonly ok: true; readonly outcome: TerminalOutcome }
  | UnsettledFailure
  | {
      readonly ok: false;
      readonly reason: "stale-fence" | "attempt-in-progress";
    };

export type RecoverResult = DriveResult | { readonly ok: true; readonly skipped: true };

export type AttemptExecutionResult =
  | { readonly ok: true; readonly state: "committed" }
  | {
      readonly ok: true;
      readonly state: "rolled-back";
      readonly fault: SanitizedFault;
    }
  | {
      readonly ok: true;
      readonly state: "rolled-back";
      readonly reject: PublishedHandlerReject;
    }
  | { readonly ok: true; readonly state: "kept-writes"; readonly fault: SanitizedFault }
  | { readonly ok: true; readonly state: "kept-writes"; readonly reject: PublishedHandlerReject }
  | UnsettledFailure
  | { readonly ok: false; readonly reason: "stale-fence" };

export interface ExecutionCoordinator<TTransactionContext = undefined> {
  /** `record` is the durable record as this accept wrote or read it; pass it to the next drive. */
  accept(
    input: ExecutionAcceptInput<TTransactionContext>,
  ): Promise<{ ok: true; record: DurableJournalRecord } | UnsettledFailure>;
  openAttempt(invocationId: InvocationId): Promise<JournalResult<{ fence: number }>>;
  interruptAttempt(invocationId: InvocationId, fence: number): Promise<JournalResult>;
  /**
   * Execute an already-open fence inside the adapter-owned transaction.
   * Does not publish terminal settlement, enabling the post-commit crash cut.
   */
  executeAttempt(invocationId: InvocationId, fence: number): Promise<AttemptExecutionResult>;
  settleFromCommit(invocationId: InvocationId): Promise<DriveResult>;
  /**
   * `accepted` is the record `accept` just returned, in place of a read. It may lag the journal;
   * `openAttempt` and `settle` decide under the row lock and a refusal re-reads durable truth.
   */
  driveToTerminal(
    invocationId: InvocationId,
    accepted?: DurableJournalRecord,
  ): Promise<DriveResult>;
  recover(invocationId: InvocationId): Promise<RecoverResult>;
  metrics(invocationId: InvocationId): ExecutionMetrics;
  isAccepted(invocationId: InvocationId): Promise<boolean>;
  /**
   * Durable observer; never opens or executes an attempt. It settles only an immediate attempt no
   * run on this host owns, as `outcome-unknown`, because nothing else would ever end the wait.
   */
  observeTerminal(invocationId: InvocationId): Promise<TerminalOutcome>;
  disposeObserver(invocationId: InvocationId): void;
  isObserving(invocationId: InvocationId): boolean;
  noteDelivery(invocationId: InvocationId): void;
}

interface LocalExec<TTransactionContext> {
  readonly invocationId: InvocationId;
  readonly contract: ServerCallableContract;
  readonly encodedBinding: string;
  readonly encodedArgs: string;
  readonly frozenArgs: readonly unknown[];
  readonly domainOp: DomainOp<TTransactionContext>;
  readonly requester?: "agent";
  readonly metrics: ExecutionMetrics;
  observing: boolean;
}

/** `executeOpenAttempt`'s result: a commit carries its bytes, so settling needs no read. */
type OpenAttemptResult =
  | Exclude<AttemptExecutionResult, { readonly state: "committed" }>
  | { readonly ok: true; readonly state: "committed"; readonly encodedResult: string };

type AdapterCall<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly fault?: SanitizedFault };

const PHASES = new Set(["accepted", "attempting", "committed", "settled"]);
const ATTEMPT_STATUSES = new Set(["open", "rolled-back", "committed"]);
const JOURNAL_REASONS: ReadonlySet<JournalErr["reason"]> = new Set([
  "duplicate-accept",
  "not-found",
  "stale-fence",
  "already-committed",
  "already-settled",
  "not-committed",
  "committed-cannot-fail",
  "commit-result-mismatch",
  "missing-committed-data",
  "attempt-not-open",
  "attempt-already-open",
  "rollback-not-confirmed",
  "invalid-fence",
  "invalid-value",
  "adapter-failure",
  "invalid-fault",
]);
const ACCEPT_INPUT_KEYS = Object.freeze([
  "contract",
  "domainOp",
  "encodedArgs",
  "frozenArgs",
  "invocationId",
]);

function exactKeys(value: object, expected: readonly string[]): boolean {
  const keys = Object.keys(value).sort();
  return keys.length === expected.length && keys.every((key, index) => key === expected[index]);
}

function validFence(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isImmediate<TTransactionContext>(local: LocalExec<TTransactionContext>): boolean {
  return local.contract.execution.commit === "autocommit";
}

function invariantFault(
  invocationId: InvocationId,
  phase: DurableFaultPhase,
  fence?: number,
): SanitizedFault {
  return systemFault4723({
    phase,
    invocationId: String(invocationId),
    ...(fence === undefined ? {} : { fence }),
  });
}

function observerPoll(): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 5);
    timer.unref?.();
  });
}

async function callAdapter<T>(call: () => T | Promise<T>): Promise<AdapterCall<T>> {
  try {
    return { ok: true, value: await call() };
  } catch {
    return { ok: false };
  }
}

function ownDataRecord(
  value: unknown,
  walkOptions: TransportWalkOptions | undefined,
): Record<string, unknown> | undefined {
  try {
    if (
      value === null ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      walkOptions?.isExotic?.(value) ||
      Object.getPrototypeOf(value) !== Object.prototype ||
      Object.getOwnPropertySymbols(value).length !== 0
    ) {
      return undefined;
    }
    const names = Object.getOwnPropertyNames(value);
    const copied: Record<string, unknown> = Object.create(null);
    for (const name of names) {
      const descriptor = Object.getOwnPropertyDescriptor(value, name);
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
        return undefined;
      }
      copied[name] = descriptor.value;
    }
    return copied;
  } catch {
    return undefined;
  }
}

function copyDurableRecord(
  raw: unknown,
  expectedId: InvocationId,
  walkOptions: TransportWalkOptions | undefined,
): DurableJournalRecord | { readonly unrecognizedKey: string } | undefined {
  let copied: unknown;
  try {
    copied = structuralCopyAndFreeze(raw, walkOptions);
  } catch {
    return undefined;
  }
  if (copied === null || typeof copied !== "object" || Array.isArray(copied)) {
    return undefined;
  }
  const value = copied as Record<string, unknown>;
  const allowed = new Set([
    "invocationId",
    "callableId",
    "version",
    "encodedBinding",
    "encodedArgs",
    "phase",
    "attempts",
    "maxFence",
    "committedFence",
    "encodedResult",
    "terminal",
  ]);
  const unrecognizedKey = Object.keys(value).find((key) => !allowed.has(key));
  if (unrecognizedKey !== undefined) {
    return Object.freeze({ unrecognizedKey });
  }
  if (
    value["invocationId"] !== expectedId ||
    typeof value["callableId"] !== "string" ||
    value["callableId"].length === 0 ||
    typeof value["version"] !== "string" ||
    value["version"].length === 0 ||
    typeof value["encodedBinding"] !== "string" ||
    typeof value["encodedArgs"] !== "string" ||
    !decodeTransportTuple(value["encodedArgs"], walkOptions).ok ||
    typeof value["phase"] !== "string" ||
    !PHASES.has(value["phase"]) ||
    !Array.isArray(value["attempts"]) ||
    typeof value["maxFence"] !== "number" ||
    !Number.isSafeInteger(value["maxFence"]) ||
    value["maxFence"] < 0
  ) {
    return undefined;
  }
  const binding = decodeCallableBinding(value["encodedBinding"], walkOptions);
  if (
    !binding ||
    binding.callableId !== value["callableId"] ||
    binding.version !== value["version"]
  ) {
    return undefined;
  }

  const attempts: JournalAttempt[] = [];
  for (let index = 0; index < value["attempts"].length; index += 1) {
    const rawAttempt = value["attempts"][index];
    if (
      rawAttempt === null ||
      typeof rawAttempt !== "object" ||
      Array.isArray(rawAttempt) ||
      !exactKeys(rawAttempt, ["fence", "status"])
    ) {
      return undefined;
    }
    const attempt = rawAttempt as Record<string, unknown>;
    if (
      !validFence(attempt["fence"]) ||
      attempt["fence"] !== index + 1 ||
      typeof attempt["status"] !== "string" ||
      !ATTEMPT_STATUSES.has(attempt["status"])
    ) {
      return undefined;
    }
    attempts.push({
      fence: attempt["fence"],
      status: attempt["status"] as JournalAttempt["status"],
    });
  }
  if (value["maxFence"] !== attempts.length) return undefined;
  if (attempts.filter((attempt) => attempt.status === "open").length > 1) {
    return undefined;
  }
  const nonRolledBack = attempts.filter((attempt) => attempt.status !== "rolled-back");
  if (
    nonRolledBack.length > 1 ||
    (nonRolledBack.length === 1 && nonRolledBack[0]!.fence !== attempts.length)
  ) {
    // Complete history grammar: every replaced fence rolled back; only the
    // final fence may remain open or be the one committed attempt.
    return undefined;
  }

  let committedFence: number | undefined;
  let encodedResult: string | undefined;
  if (value["committedFence"] !== undefined) {
    if (!validFence(value["committedFence"])) return undefined;
    committedFence = value["committedFence"];
    const attempt = attempts.find((candidate) => candidate.fence === committedFence);
    if (!attempt || attempt.status !== "committed") return undefined;
    if (
      typeof value["encodedResult"] !== "string" ||
      !decodeOperationResult(value["encodedResult"], walkOptions).ok
    ) {
      return undefined;
    }
    encodedResult = value["encodedResult"];
  } else if (value["encodedResult"] !== undefined) {
    return undefined;
  }
  const committedAttempts = attempts.filter((attempt) => attempt.status === "committed");
  if (
    committedAttempts.length !== (committedFence === undefined ? 0 : 1) ||
    (committedFence !== undefined && committedFence !== attempts.length)
  ) {
    return undefined;
  }

  let terminal: JournalTerminalOutcome | undefined;
  if (value["terminal"] !== undefined) {
    const rawTerminal = value["terminal"];
    if (rawTerminal === null || typeof rawTerminal !== "object" || Array.isArray(rawTerminal)) {
      return undefined;
    }
    const candidate = rawTerminal as Record<string, unknown>;
    if (candidate["kind"] === "succeeded") {
      if (
        !exactKeys(candidate, ["encodedResult", "kind"]) ||
        typeof candidate["encodedResult"] !== "string" ||
        candidate["encodedResult"] !== encodedResult
      ) {
        return undefined;
      }
      terminal = Object.freeze({
        kind: "succeeded",
        encodedResult: candidate["encodedResult"],
      });
    } else if (candidate["kind"] === "failed") {
      if (
        !exactKeys(candidate, ["fault", "fence", "kind"]) ||
        !validFence(candidate["fence"]) ||
        candidate["fence"] !== value["maxFence"] ||
        committedFence !== undefined
      ) {
        return undefined;
      }
      const attempt = attempts.find((item) => item.fence === candidate["fence"]);
      if (!attempt || attempt.status !== "rolled-back") return undefined;
      const checked = validateAndSanitizePublishedFault(candidate["fault"], {
        invocationId: String(expectedId),
        fence: candidate["fence"],
      });
      if (
        !checked.ok ||
        checked.fault.code !== "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN"
      ) {
        return undefined;
      }
      terminal = Object.freeze({
        kind: "failed",
        fence: candidate["fence"],
        fault: checked.fault,
      });
    } else if (candidate["kind"] === "rejected") {
      if (
        !exactKeys(candidate, ["fence", "kind", "reject"]) ||
        !validFence(candidate["fence"]) ||
        candidate["fence"] !== value["maxFence"] ||
        committedFence !== undefined
      ) {
        return undefined;
      }
      const attempt = attempts.find((item) => item.fence === candidate["fence"]);
      if (!attempt || attempt.status !== "rolled-back") return undefined;
      const reject = validatePublishedHandlerReject(candidate["reject"]);
      if (reject === undefined) return undefined;
      terminal = Object.freeze({
        kind: "rejected",
        fence: candidate["fence"],
        reject,
      });
    } else if (candidate["kind"] === "kept-writes" || candidate["kind"] === "outcome-unknown") {
      const immediate = copyImmediateTerminal(candidate, {
        invocationId: String(expectedId),
        fence: value["maxFence"],
      });
      if (
        immediate === undefined ||
        immediate.fence !== value["maxFence"] ||
        committedFence !== undefined
      ) {
        return undefined;
      }
      // Nothing claims a rollback of kept writes.
      const status = attempts.find((item) => item.fence === immediate.fence)?.status;
      if (status !== "open" && (status !== "rolled-back" || immediate.kind === "kept-writes")) {
        return undefined;
      }
      terminal = immediate;
    } else {
      return undefined;
    }
  }

  if (value["phase"] === "settled" && terminal === undefined) return undefined;
  if (terminal !== undefined && value["phase"] !== "settled") return undefined;
  if (
    value["phase"] === "accepted" &&
    (attempts.length !== 0 || committedFence !== undefined || terminal !== undefined)
  ) {
    return undefined;
  }
  if (
    value["phase"] === "attempting" &&
    (attempts.length === 0 || committedFence !== undefined || terminal !== undefined)
  ) {
    return undefined;
  }
  if (value["phase"] === "committed" && (committedFence === undefined || terminal !== undefined)) {
    return undefined;
  }
  if (
    (value["phase"] === "committed" || value["phase"] === "settled") &&
    (terminal === undefined || terminal.kind === "succeeded") &&
    committedFence === undefined
  ) {
    return undefined;
  }
  if (
    committedFence !== undefined &&
    value["phase"] !== "committed" &&
    value["phase"] !== "settled"
  ) {
    return undefined;
  }

  return Object.freeze({
    invocationId: expectedId,
    callableId: value["callableId"],
    version: value["version"],
    encodedBinding: value["encodedBinding"],
    encodedArgs: value["encodedArgs"],
    phase: value["phase"] as DurableJournalRecord["phase"],
    attempts: Object.freeze(attempts.map((attempt) => Object.freeze(attempt))),
    maxFence: value["maxFence"],
    ...(committedFence === undefined ? {} : { committedFence }),
    ...(encodedResult === undefined ? {} : { encodedResult }),
    ...(terminal === undefined ? {} : { terminal }),
  });
}

/**
 * Validate a result against the authoritative contract and encode it. A value the contract or the
 * transport refuses is the author's: a KST_SERVER_RESULT_NOT_TRANSPORTABLE rejection naming its
 * path and type. An accepted value that does not encode is undefined, an invariant. A top-level
 * `undefined` is the unit result, legal only under the canonical result contract (the contract that
 * does not describe one exact value shape). A redirect never carries a value, so its `undefined` is
 * legal under every contract. Nested `undefined` still refuses through the value domain.
 */
function validateResultOf(
  contract: ServerCallableContract,
  raw: unknown,
  response: OperationResponseMetadata | undefined,
  walkOptions: TransportWalkOptions | undefined,
):
  | { readonly encoded: string; readonly result: unknown; readonly reject?: never }
  | { readonly encoded?: never; readonly reject: PublishedHandlerReject }
  | undefined {
  let result: unknown;
  if (raw === undefined) {
    if (contract.result.kind !== "canonical" && response?.redirect === undefined) {
      return refusedResult(contract, raw, { reason: "type-mismatch" }, walkOptions);
    }
    result = undefined;
  } else {
    const validated = validateAndFreeze(raw, contract.result, walkOptions);
    if (!validated.ok) return refusedResult(contract, raw, validated.failure, walkOptions);
    result = validated.value;
  }
  const encoded = encodeOperationResponse(result, response, walkOptions);
  return encoded.ok ? { encoded: encoded.encoded, result } : undefined;
}

function refusedResult(
  contract: ServerCallableContract,
  raw: unknown,
  failure: { readonly reason: string; readonly path?: readonly string[] },
  walkOptions: TransportWalkOptions | undefined,
): { readonly reject: PublishedHandlerReject } | undefined {
  const reject = publishHandlerReject(
    resultNotTransportable(
      contract.meaning,
      resultRefusal(raw, contract.result, failure, walkOptions?.isExotic),
    ),
  );
  return reject === undefined ? undefined : { reject };
}

/** How a read run with no journal ends: an attempt's terminal, without a fence. */
export type ReadOutcome =
  | Extract<TerminalOutcome, { readonly kind: "succeeded" }>
  | { readonly kind: "failed"; readonly fault: SanitizedFault }
  | { readonly kind: "rejected"; readonly reject: PublishedHandlerReject };

/**
 * Runs a read once, with no journal: a native query inside its snapshot. A read changes nothing,
 * so no run can apply twice or lose a write, and a retry is a new read. The outcome is the one an
 * attempt settles (`executeOpenAttempt`): a result its contract refuses is the user rejection
 * KST_SERVER_RESULT_NOT_TRANSPORTABLE, a coded throw its published reject, an uncoded throw KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN `handler` or `attempt`. It carries no
 * fence, since none was opened. `args` are the transport's validated, frozen arguments.
 */
export async function runRead(
  input: {
    readonly invocationId: InvocationId;
    readonly contract: ServerCallableContract;
    readonly args: readonly unknown[];
    readonly run: (args: readonly unknown[]) => Promise<unknown>;
  },
  walkOptions?: TransportWalkOptions,
): Promise<ReadOutcome> {
  let raw: unknown;
  try {
    raw = await input.run(input.args);
  } catch (error) {
    const reject = isHandlerReject(error) ? publishHandlerReject(error) : undefined;
    if (reject !== undefined) return { kind: "rejected", reject };
    return {
      kind: "failed",
      fault: invariantFault(
        input.invocationId,
        isUncodedHandlerFailure(error) ? "handler" : "attempt",
      ),
    };
  }
  const response = isOperationResponse(raw) ? raw : undefined;
  const validated =
    response === undefined
      ? validateResultOf(input.contract, raw, undefined, walkOptions)
      : validateResultOf(input.contract, response.value, response, walkOptions);
  if (validated === undefined) {
    return { kind: "failed", fault: invariantFault(input.invocationId, "attempt") };
  }
  if (validated.reject !== undefined) return { kind: "rejected", reject: validated.reject };
  return Object.freeze({
    kind: "succeeded" as const,
    encodedResult: validated.encoded,
    result: validated.result,
    ...(response?.revalidate === undefined ? {} : { revalidate: response.revalidate }),
    ...(response?.redirect === undefined ? {} : { redirect: response.redirect }),
  });
}

export function createExecutionCoordinator<TTransactionContext = undefined>(
  journal: JournalPort<TTransactionContext>,
  options: ExecutionCoordinatorOptions<TTransactionContext> = {},
): ExecutionCoordinator<TTransactionContext> {
  const locals = new Map<string, LocalExec<TTransactionContext>>();
  const drives = new Map<string, Promise<DriveResult>>();
  const walkOptions = options.walkOptions;
  const immediateRuns = options.immediateRuns ?? createImmediateRunSet();

  const getLocal = (invocationId: InvocationId): LocalExec<TTransactionContext> | undefined =>
    locals.get(String(invocationId));

  const INVALID_JOURNAL_VALUE = Symbol("invalid-journal-value");

  function decodeJournalResult<T>(
    raw: unknown,
    decodeValue: (value: unknown) => T | typeof INVALID_JOURNAL_VALUE,
  ): JournalResult<T> {
    const result = ownDataRecord(raw, walkOptions);
    if (!result) return { ok: false, reason: "adapter-failure" };
    if (result["ok"] === false) {
      const refusal =
        result["reason"] === "adapter-failure"
          ? validatePublishedHandlerReject(result["refusal"])
          : undefined;
      if (
        !exactKeys(
          result,
          refusal === undefined ? ["ok", "reason"] : ["ok", "reason", "refusal"],
        ) ||
        typeof result["reason"] !== "string" ||
        !JOURNAL_REASONS.has(result["reason"] as JournalErr["reason"])
      ) {
        return { ok: false, reason: "adapter-failure" };
      }
      return {
        ok: false,
        reason: result["reason"] as JournalErr["reason"],
        ...(refusal === undefined ? {} : { refusal }),
      };
    }
    if (result["ok"] !== true || !exactKeys(result, ["ok", "value"])) {
      return { ok: false, reason: "adapter-failure" };
    }
    const value = decodeValue(result["value"]);
    return value === INVALID_JOURNAL_VALUE
      ? { ok: false, reason: "adapter-failure" }
      : { ok: true, value };
  }

  const decodeVoid = (value: unknown): undefined | typeof INVALID_JOURNAL_VALUE =>
    value === undefined ? undefined : INVALID_JOURNAL_VALUE;

  function decodeOpened(value: unknown): { readonly fence: number } | typeof INVALID_JOURNAL_VALUE {
    const opened = ownDataRecord(value, walkOptions);
    if (!opened || !exactKeys(opened, ["fence"]) || !validFence(opened["fence"])) {
      return INVALID_JOURNAL_VALUE;
    }
    return Object.freeze({ fence: opened["fence"] });
  }

  function decodeTransacted(
    value: unknown,
  ): JournalAttemptTransactionResult | typeof INVALID_JOURNAL_VALUE {
    const transacted = ownDataRecord(value, walkOptions);
    if (!transacted) return INVALID_JOURNAL_VALUE;
    if (transacted["kind"] === "rolled-back") {
      return exactKeys(transacted, ["kind"])
        ? Object.freeze({ kind: "rolled-back" as const })
        : INVALID_JOURNAL_VALUE;
    }
    if (
      transacted["kind"] !== "committed" ||
      !exactKeys(transacted, ["encodedResult", "kind"]) ||
      typeof transacted["encodedResult"] !== "string" ||
      !decodeOperationResult(transacted["encodedResult"], walkOptions).ok
    ) {
      return INVALID_JOURNAL_VALUE;
    }
    return Object.freeze({
      kind: "committed" as const,
      encodedResult: transacted["encodedResult"],
    });
  }

  function decodeSettled(
    value: unknown,
    invocationId: InvocationId,
    expected: JournalTerminalOutcome,
  ): JournalTerminalOutcome | typeof INVALID_JOURNAL_VALUE {
    const terminal = ownDataRecord(value, walkOptions);
    if (!terminal) return INVALID_JOURNAL_VALUE;
    if (terminal["kind"] === "succeeded") {
      if (
        expected.kind !== "succeeded" ||
        !exactKeys(terminal, ["encodedResult", "kind"]) ||
        typeof terminal["encodedResult"] !== "string" ||
        terminal["encodedResult"] !== expected.encodedResult ||
        !decodeOperationResult(terminal["encodedResult"], walkOptions).ok
      ) {
        return INVALID_JOURNAL_VALUE;
      }
      return Object.freeze({
        kind: "succeeded",
        encodedResult: terminal["encodedResult"],
      });
    }
    if (expected.kind === "kept-writes" || expected.kind === "outcome-unknown") {
      const immediate = copyImmediateTerminal(terminal, {
        invocationId: String(invocationId),
        fence: expected.fence,
      });
      return immediate?.kind === expected.kind && immediate.fence === expected.fence
        ? immediate
        : INVALID_JOURNAL_VALUE;
    }
    if (expected.kind === "rejected") {
      if (
        terminal["kind"] !== "rejected" ||
        !exactKeys(terminal, ["fence", "kind", "reject"]) ||
        terminal["fence"] !== expected.fence
      ) {
        return INVALID_JOURNAL_VALUE;
      }
      const reject = validatePublishedHandlerReject(terminal["reject"]);
      if (
        reject === undefined ||
        reject.code !== expected.reject.code ||
        reject.fault !== expected.reject.fault
      ) {
        return INVALID_JOURNAL_VALUE;
      }
      return Object.freeze({
        kind: "rejected",
        fence: expected.fence,
        reject,
      });
    }
    if (
      expected.kind !== "failed" ||
      terminal["kind"] !== "failed" ||
      !exactKeys(terminal, ["fault", "fence", "kind"]) ||
      terminal["fence"] !== expected.fence
    ) {
      return INVALID_JOURNAL_VALUE;
    }
    const checked = validateAndSanitizePublishedFault(terminal["fault"], {
      invocationId: String(invocationId),
      fence: expected.fence,
    });
    if (
      !checked.ok ||
      checked.fault.code !== "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" ||
      expected.fault.code !== "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" ||
      checked.fault.repair.params.phase !== expected.fault.repair.params.phase
    ) {
      return INVALID_JOURNAL_VALUE;
    }
    return Object.freeze({
      kind: "failed",
      fence: expected.fence,
      fault: checked.fault,
    });
  }

  async function callJournal<T>(
    call: () => Promise<JournalResult<T>>,
    decodeValue: (value: unknown) => T | typeof INVALID_JOURNAL_VALUE,
  ): Promise<JournalResult<T>> {
    const called = await callAdapter(call);
    if (!called.ok) {
      return { ok: false, reason: "adapter-failure" };
    }
    return decodeJournalResult(called.value, decodeValue);
  }

  async function readDurable(
    invocationId: InvocationId,
    recover: boolean,
  ): Promise<AdapterCall<DurableJournalRecord | undefined>> {
    const called = await callAdapter(() =>
      recover ? journal.recover(invocationId) : journal.get(invocationId),
    );
    if (!called.ok) return { ok: false };
    if (called.value === undefined) {
      return { ok: true, value: undefined };
    }
    const copied = copyDurableRecord(called.value, invocationId, walkOptions);
    if (copied && "unrecognizedKey" in copied) {
      return {
        ok: false,
        fault: systemFault4723({
          phase: "accept",
          invocationId: String(invocationId),
          key: copied.unrecognizedKey,
        }),
      };
    }
    return copied ? { ok: true, value: copied } : { ok: false };
  }

  function metricsFromRecord(record?: DurableJournalRecord): ExecutionMetrics {
    return {
      attemptCount: record?.attempts.length ?? 0,
      commitCount: record?.committedFence === undefined ? 0 : 1,
      terminalCount: record?.terminal === undefined ? 0 : 1,
      lateDeliveryCount: 0,
    };
  }

  function copyAcceptInput(
    raw: ExecutionAcceptInput<TTransactionContext>,
  ): LocalExec<TTransactionContext> | undefined {
    try {
      if (
        raw === null ||
        typeof raw !== "object" ||
        Array.isArray(raw) ||
        walkOptions?.isExotic?.(raw) ||
        Object.getPrototypeOf(raw) !== Object.prototype ||
        !exactKeys(
          raw,
          raw.requester === undefined ? ACCEPT_INPUT_KEYS : [...ACCEPT_INPUT_KEYS, "requester"],
        )
      ) {
        return undefined;
      }
      if (
        (raw.requester !== undefined && raw.requester !== "agent") ||
        !isInvocationId(raw.invocationId) ||
        typeof raw.domainOp !== "function" ||
        typeof raw.encodedArgs !== "string"
      ) {
        return undefined;
      }
      const checked = validateCallableContract(raw.contract, walkOptions);
      if (!checked.ok) return undefined;
      const encodedBinding = encodeTransportValue(checked.contract, walkOptions);
      if (!encodedBinding.ok) return undefined;
      const validatedArgs = validateTransportTuple(
        raw.frozenArgs,
        checked.contract.args,
        walkOptions,
      );
      if (!validatedArgs.ok) return undefined;
      const encoded = encodeTransportTuple(validatedArgs.value as readonly unknown[], walkOptions);
      if (!encoded.ok || encoded.encoded !== raw.encodedArgs) {
        return undefined;
      }
      return {
        invocationId: raw.invocationId,
        contract: checked.contract,
        encodedBinding: encodedBinding.encoded,
        encodedArgs: encoded.encoded,
        frozenArgs: validatedArgs.value as readonly unknown[],
        domainOp: raw.domainOp,
        ...(raw.requester === undefined ? {} : { requester: raw.requester }),
        metrics: metricsFromRecord(),
        observing: true,
      };
    } catch {
      return undefined;
    }
  }

  async function resolveLocal(
    record: DurableJournalRecord,
  ): Promise<LocalExec<TTransactionContext> | undefined> {
    const existing = getLocal(record.invocationId);
    if (existing) return existing;
    if (!options.resolveBinding) return undefined;
    const resolved = await callAdapter(() =>
      options.resolveBinding!(
        {
          callableId: record.callableId,
          version: record.version,
        },
        record.invocationId,
      ),
    );
    if (!resolved.ok || resolved.value === undefined) return undefined;
    try {
      const binding = resolved.value;
      if (
        binding === null ||
        typeof binding !== "object" ||
        walkOptions?.isExotic?.(binding) ||
        typeof binding.domainOp !== "function"
      ) {
        return undefined;
      }
      const checked = validateCallableContract(binding.contract, walkOptions);
      if (
        !checked.ok ||
        checked.contract.callableId !== record.callableId ||
        checked.contract.version !== record.version
      ) {
        return undefined;
      }
      const encodedBinding = encodeTransportValue(checked.contract, walkOptions);
      if (!encodedBinding.ok || encodedBinding.encoded !== record.encodedBinding) {
        return undefined;
      }
      const decoded = decodeTransportTuple(record.encodedArgs, walkOptions);
      if (!decoded.ok) return undefined;
      const validated = validateTransportTuple(decoded.value, checked.contract.args, walkOptions);
      if (!validated.ok) return undefined;
      const reencoded = encodeTransportTuple(validated.value as readonly unknown[], walkOptions);
      if (!reencoded.ok || reencoded.encoded !== record.encodedArgs) {
        return undefined;
      }
      const local: LocalExec<TTransactionContext> = {
        invocationId: record.invocationId,
        contract: checked.contract,
        encodedBinding: record.encodedBinding,
        encodedArgs: record.encodedArgs,
        frozenArgs: validated.value as readonly unknown[],
        domainOp: binding.domainOp,
        metrics: metricsFromRecord(record),
        observing: true,
      };
      locals.set(String(record.invocationId), local);
      return local;
    } catch {
      return undefined;
    }
  }

  async function ensureLocal(
    invocationId: InvocationId,
    phase: DurableFaultPhase,
  ): Promise<
    | {
        readonly ok: true;
        readonly local: LocalExec<TTransactionContext>;
        readonly record: DurableJournalRecord;
      }
    | { readonly ok: false; readonly fault: SanitizedFault }
  > {
    const durable = await readDurable(invocationId, false);
    if (!durable.ok) {
      return {
        ok: false,
        fault: durable.fault ?? invariantFault(invocationId, phase),
      };
    }
    if (!durable.value) {
      return getLocal(invocationId)
        ? { ok: false, fault: invariantFault(invocationId, phase) }
        : {
            ok: false,
            fault: systemFault4724({ phase: "pre-accept" }),
          };
    }
    const local = getLocal(invocationId) ?? (await resolveLocal(durable.value));
    if (!local) {
      return { ok: false, fault: invariantFault(invocationId, "recover") };
    }
    return { ok: true, local, record: durable.value };
  }

  const validateResult = (
    local: LocalExec<TTransactionContext>,
    raw: unknown,
    response?: OperationResponseMetadata,
  ) => validateResultOf(local.contract, raw, response, walkOptions);

  function encodeResult(
    local: LocalExec<TTransactionContext>,
    raw: unknown,
    fence: number,
  ):
    | {
        readonly ok: true;
        readonly encoded: string;
        readonly result: unknown;
        /** A thrown redirect: commit the result, discard the attempt's domain work. */
        readonly discard: boolean;
      }
    | { readonly ok: false; readonly fault: SanitizedFault; readonly reject?: never }
    | { readonly ok: false; readonly reject: PublishedHandlerReject } {
    const response = isOperationResponse(raw) ? raw : undefined;
    const validated =
      response === undefined
        ? validateResult(local, raw)
        : validateResult(local, response.value, response);
    if (validated === undefined) {
      return {
        ok: false,
        fault: invariantFault(local.invocationId, "attempt", fence),
      };
    }
    if (validated.reject !== undefined) return { ok: false, reject: validated.reject };
    return {
      ok: true,
      encoded: validated.encoded,
      result: validated.result,
      discard: response?.redirect !== undefined,
    };
  }

  function runtimeOutcome(
    local: LocalExec<TTransactionContext>,
    terminal: JournalTerminalOutcome,
  ): TerminalOutcome | undefined {
    if (terminal.kind !== "succeeded") return terminal;
    const decoded = decodeOperationResponse(terminal.encodedResult, walkOptions);
    if (!decoded.ok) return undefined;
    const validated = validateResult(local, decoded.value, decoded);
    if (validated?.encoded === undefined || validated.encoded !== terminal.encodedResult) {
      return undefined;
    }
    return Object.freeze({
      kind: "succeeded",
      encodedResult: terminal.encodedResult,
      result: validated.result,
      ...(decoded.revalidate === undefined ? {} : { revalidate: decoded.revalidate }),
      ...(decoded.redirect === undefined ? {} : { redirect: decoded.redirect }),
    });
  }

  function noteDurableMetrics(
    local: LocalExec<TTransactionContext>,
    record: DurableJournalRecord,
  ): void {
    local.metrics.attemptCount = Math.max(local.metrics.attemptCount, record.attempts.length);
    if (record.committedFence !== undefined) local.metrics.commitCount = 1;
    if (record.terminal !== undefined) local.metrics.terminalCount = 1;
  }

  /**
   * `settle` checks the fence and the rollback proof under the row lock, so nothing is read before
   * it. A throw or typed adapter-failure may follow a durable settlement, and a refusal may mean
   * another attempt moved on: durable truth names which.
   */
  async function settleJournal(
    local: LocalExec<TTransactionContext>,
    outcome: JournalTerminalOutcome,
  ): Promise<DriveResult> {
    const settled = await callJournal(
      () => journal.settle(local.invocationId, outcome),
      (value) => decodeSettled(value, local.invocationId, outcome),
    );
    if (settled.ok) {
      const published = runtimeOutcome(local, settled.value);
      if (!published) {
        return {
          ok: false,
          fault: invariantFault(local.invocationId, "settle"),
        };
      }
      local.metrics.terminalCount = 1;
      return { ok: true, outcome: published };
    }

    const fence = outcome.kind === "succeeded" ? undefined : outcome.fence;
    const fault = invariantFault(local.invocationId, "settle", fence);
    // A refused settlement of committed work stays this system fault: that write landed, and the
    // committed result stays readable. `outcome-unknown` names writes that may stand.
    const refusal =
      outcome.kind === "succeeded" || outcome.kind === "outcome-unknown"
        ? undefined
        : "reject" in outcome && isStorageRefusal(outcome.reject)
          ? outcome.reject
          : settled.refusal;
    const durable = await readDurable(local.invocationId, false);
    if (durable.ok && durable.value) {
      noteDurableMetrics(local, durable.value);
      if (durable.value.terminal) {
        const published = runtimeOutcome(local, durable.value.terminal);
        if (published) return { ok: true, outcome: published };
      } else if (fence !== undefined && durable.value.committedFence === undefined) {
        if (fence !== durable.value.maxFence) return { ok: false, reason: "stale-fence" };
        if (refusal !== undefined) return { ok: false, fault, refusal };
        const attempt = durable.value.attempts.find((candidate) => candidate.fence === fence);
        if (attempt?.status !== "rolled-back") {
          return {
            ok: false,
            fault: invariantFault(local.invocationId, "fence", fence),
          };
        }
      }
      return { ok: false, fault };
    }
    return refusal === undefined ? { ok: false, fault } : { ok: false, fault, refusal };
  }

  /** Validate committed bytes against the authoritative result contract, then publish them. */
  async function settleCommittedResult(
    local: LocalExec<TTransactionContext>,
    encodedResult: string,
    fence: number,
  ): Promise<DriveResult> {
    const candidate: JournalTerminalOutcome = { kind: "succeeded", encodedResult };
    if (!runtimeOutcome(local, candidate)) {
      return {
        ok: false,
        fault: invariantFault(local.invocationId, "settle", fence),
      };
    }
    return settleJournal(local, candidate);
  }

  async function settleCommittedLocal(
    local: LocalExec<TTransactionContext>,
    record: DurableJournalRecord,
  ): Promise<DriveResult> {
    if (record.committedFence === undefined || typeof record.encodedResult !== "string") {
      return {
        ok: false,
        fault: invariantFault(local.invocationId, "settle"),
      };
    }
    noteDurableMetrics(local, record);
    if (record.terminal) {
      const published = runtimeOutcome(local, record.terminal);
      return published
        ? { ok: true, outcome: published }
        : {
            ok: false,
            fault: invariantFault(local.invocationId, "settle"),
          };
    }
    return settleCommittedResult(local, record.encodedResult, record.committedFence);
  }

  async function executeOpenAttempt(
    local: LocalExec<TTransactionContext>,
    fence: number,
  ): Promise<OpenAttemptResult> {
    let prepared: { readonly encoded: string; readonly result: unknown } | undefined;
    let rollbackFault: SanitizedFault | undefined;
    let rollbackReject: PublishedHandlerReject | undefined;
    let invoked = false;

    const runKey = String(local.invocationId);
    immediateRuns.enter(runKey);
    const transacted = await callJournal<JournalAttemptTransactionResult>(
      () =>
        journal.transactAttempt(local.invocationId, fence, async (transaction) => {
          if (invoked) {
            rollbackFault = invariantFault(local.invocationId, "attempt", fence);
            return { kind: "rollback" };
          }
          invoked = true;
          try {
            // Native Dates (and form values) are detached snapshots, not
            // immutable host objects. Every retry starts from durable bytes.
            const decoded = decodeTransportTuple(local.encodedArgs, walkOptions);
            const args = decoded.ok
              ? validateTransportTuple(decoded.value, local.contract.args, walkOptions)
              : decoded;
            if (!args.ok) {
              rollbackFault = invariantFault(local.invocationId, "attempt", fence);
              return { kind: "rollback" };
            }
            const raw = await local.domainOp(args.value as readonly unknown[], transaction);
            const encoded = encodeResult(local, raw, fence);
            if (!encoded.ok) {
              if (encoded.reject !== undefined) rollbackReject = encoded.reject;
              else rollbackFault = encoded.fault;
              return { kind: "rollback" };
            }
            prepared = {
              encoded: encoded.encoded,
              result: encoded.result,
            };
            return {
              kind: encoded.discard ? "discard-and-commit" : "commit",
              encodedResult: encoded.encoded,
            };
          } catch (error) {
            if (isHandlerReject(error)) {
              rollbackReject = publishHandlerReject(error);
            }
            if (rollbackReject === undefined) {
              rollbackFault = invariantFault(
                local.invocationId,
                isUncodedHandlerFailure(error) ? "handler" : "attempt",
                fence,
              );
            }
            return { kind: "rollback" };
          }
        }),
      decodeTransacted,
    ).finally(() => immediateRuns.leave(runKey));

    if (transacted.ok) {
      if (
        transacted.value.kind === "committed" &&
        prepared !== undefined &&
        transacted.value.encodedResult === prepared.encoded
      ) {
        local.metrics.commitCount = 1;
        return { ok: true, state: "committed", encodedResult: prepared.encoded };
      }
      if (transacted.value.kind === "rolled-back") {
        if (rollbackReject !== undefined) {
          return {
            ok: true,
            state: "rolled-back",
            reject: rollbackReject,
          };
        }
        return {
          ok: true,
          state: "rolled-back",
          fault: rollbackFault ?? invariantFault(local.invocationId, "attempt", fence),
        };
      }
    }

    // Both thrown and typed adapter failures are ambiguous. Durable truth wins.
    const durable = await readDurable(local.invocationId, false);
    if (durable.ok && durable.value) {
      noteDurableMetrics(local, durable.value);
      if (durable.value.committedFence === fence && durable.value.encodedResult !== undefined) {
        return { ok: true, state: "committed", encodedResult: durable.value.encodedResult };
      }
      const attempt = durable.value.attempts.find((candidate) => candidate.fence === fence);
      if (attempt?.status === "rolled-back") {
        if (rollbackReject !== undefined) {
          return {
            ok: true,
            state: "rolled-back",
            reject: rollbackReject,
          };
        }
        return {
          ok: true,
          state: "rolled-back",
          fault: rollbackFault ?? invariantFault(local.invocationId, "attempt", fence),
        };
      }
      if (durable.value.maxFence > fence) {
        return { ok: false, reason: "stale-fence" };
      }
    }
    const fault = invariantFault(local.invocationId, "commit", fence);
    const refusal =
      (transacted.ok ? undefined : transacted.refusal) ??
      (rollbackReject !== undefined && isStorageRefusal(rollbackReject)
        ? rollbackReject
        : undefined);
    return refusal === undefined ? { ok: false, fault } : { ok: false, fault, refusal };
  }

  /**
   * Run an immediate attempt: authored code outside any transaction, each operation committing
   * alone, then its result writes and result in one transaction. The fence is already durable, so
   * every failure from here keeps what the function wrote and reports it, except one the host marks
   * as having written nothing ({@link immediateWroteNothing}), whose attempt is marked rolled back.
   * A journal refusal (a successor settled it) surfaces at the settle.
   */
  async function executeImmediateAttempt(
    local: LocalExec<TTransactionContext>,
    fence: number,
  ): Promise<OpenAttemptResult> {
    const kept = (phase: DurableFaultPhase): OpenAttemptResult => ({
      ok: true,
      state: "kept-writes",
      fault: invariantFault(local.invocationId, phase, fence),
    });
    const keptFailure = (error: unknown): OpenAttemptResult => {
      const reject = isHandlerReject(error) ? publishHandlerReject(error) : undefined;
      if (reject !== undefined) return { ok: true, state: "kept-writes", reject };
      return kept(isUncodedHandlerFailure(error) ? "handler" : "attempt");
    };
    /** Nothing was written: the failure a rolled-back transaction-mode attempt reports. */
    const unwritten = async (error: unknown): Promise<OpenAttemptResult> => {
      const marked = await callJournal(
        () => journal.rollbackAttempt(local.invocationId, fence),
        decodeVoid,
      );
      if (!marked.ok) return keptFailure(error);
      const reject = isHandlerReject(error) ? publishHandlerReject(error) : undefined;
      if (reject !== undefined) return { ok: true, state: "rolled-back", reject };
      const phase = isUncodedHandlerFailure(error) ? "handler" : "attempt";
      return {
        ok: true,
        state: "rolled-back",
        fault: invariantFault(local.invocationId, phase, fence),
      };
    };

    let completion: Pick<ImmediateCompletion, "value"> & Partial<ImmediateCompletion>;
    try {
      const decoded = decodeTransportTuple(local.encodedArgs, walkOptions);
      const args = decoded.ok
        ? validateTransportTuple(decoded.value, local.contract.args, walkOptions)
        : decoded;
      if (!args.ok) return kept("attempt");
      const raw = await local.domainOp(
        args.value as readonly unknown[],
        undefined as TTransactionContext,
      );
      completion = IMMEDIATE_COMPLETIONS.get(raw as object) ?? { value: raw };
    } catch (error) {
      return typeof error === "object" && error !== null && IMMEDIATE_UNWRITTEN.has(error)
        ? unwritten(error)
        : keptFailure(error);
    }

    const encoded = encodeResult(local, completion.value, fence);
    if (!encoded.ok) {
      return encoded.reject !== undefined
        ? { ok: true, state: "kept-writes", reject: encoded.reject }
        : { ok: true, state: "kept-writes", fault: encoded.fault };
    }
    let writeFailure: OpenAttemptResult | undefined;
    const transacted = await callJournal<JournalAttemptTransactionResult>(
      () =>
        journal.transactAttempt(local.invocationId, fence, async (transaction) => {
          try {
            await (completion.write as ((context: unknown) => Promise<void>) | undefined)?.(
              transaction,
            );
            return { kind: "commit", encodedResult: encoded.encoded };
          } catch (error) {
            writeFailure = keptFailure(error);
            return { kind: "keep-open" };
          }
        }),
      decodeTransacted,
    );
    if (transacted.ok && transacted.value.kind === "committed") {
      local.metrics.commitCount = 1;
      return { ok: true, state: "committed", encodedResult: encoded.encoded };
    }
    if (!transacted.ok) {
      // A thrown or typed adapter failure is ambiguous. Durable truth wins.
      const durable = await readDurable(local.invocationId, false);
      if (durable.ok && durable.value) {
        noteDurableMetrics(local, durable.value);
        if (durable.value.committedFence === fence && durable.value.encodedResult !== undefined) {
          return { ok: true, state: "committed", encodedResult: durable.value.encodedResult };
        }
      }
    }
    if (writeFailure !== undefined) return writeFailure;
    return !transacted.ok && transacted.refusal !== undefined
      ? { ok: true, state: "kept-writes", reject: transacted.refusal }
      : kept("commit");
  }

  /** An attempt no run on this host owns cannot be told from a lost one: its writes may stand. */
  function settleOutcomeUnknown(
    local: LocalExec<TTransactionContext>,
    record: DurableJournalRecord,
  ): Promise<DriveResult> {
    return settleJournal(local, {
      kind: "outcome-unknown",
      fence: record.maxFence,
      fault: systemFault4836({
        invocationId: String(local.invocationId),
        fence: record.maxFence,
      }),
    });
  }

  /**
   * Open the next fence. `priorMax` is a `maxFence` read or written before this call: after an
   * ambiguous adapter failure, an open attempt above it is the one this call opened. Another actor
   * racing the same window may also run the fence's body, but `transactAttempt` records at most one
   * run. An immediate function's writes commit outside `transactAttempt`, so it adopts nothing and
   * the failure stands. Nor is a fence this host is already running adopted: its body may hold no
   * lock yet, and adopting would run it twice here.
   */
  async function openFence(
    invocationId: InvocationId,
    priorMax: number,
  ): Promise<JournalResult<{ fence: number }>> {
    const opened = await callJournal(() => journal.openAttempt(invocationId), decodeOpened);
    if (opened.ok) {
      const local = getLocal(invocationId);
      if (local) {
        local.metrics.attemptCount = Math.max(local.metrics.attemptCount, opened.value.fence);
      }
      return opened;
    }
    if (opened.reason !== "adapter-failure") return opened;
    const local = getLocal(invocationId);
    if (local !== undefined && (isImmediate(local) || immediateRuns.has(String(invocationId)))) {
      return opened;
    }

    const after = await readDurable(invocationId, false);
    if (after.ok && after.value) {
      const attempt = after.value.attempts.find(
        (candidate) => candidate.status === "open" && candidate.fence > priorMax,
      );
      if (attempt) {
        if (local) {
          local.metrics.attemptCount = Math.max(local.metrics.attemptCount, attempt.fence);
        }
        return { ok: true, value: { fence: attempt.fence } };
      }
    }
    return opened;
  }

  async function driveLocal(
    local: LocalExec<TTransactionContext>,
    inHand: DurableJournalRecord,
  ): Promise<DriveResult> {
    let record = inHand;
    // "In progress" reaches the caller with no write to refuse it, so it needs durable truth: the
    // attempt may have ended since this record was read.
    if (record.attempts.some((attempt) => attempt.status === "open")) {
      const latest = await readDurable(local.invocationId, false);
      if (!latest.ok || !latest.value) {
        return {
          ok: false,
          fault: invariantFault(local.invocationId, "attempt"),
        };
      }
      record = latest.value;
    }
    noteDurableMetrics(local, record);
    if (record.terminal) {
      const published = runtimeOutcome(local, record.terminal);
      return published
        ? { ok: true, outcome: published }
        : {
            ok: false,
            fault: invariantFault(local.invocationId, "recover"),
          };
    }
    if (record.committedFence !== undefined || record.phase === "committed") {
      return settleCommittedLocal(local, record);
    }
    const key = String(local.invocationId);
    if (record.attempts.some((attempt) => attempt.status === "open")) {
      return isImmediate(local) && !immediateRuns.has(key)
        ? settleOutcomeUnknown(local, record)
        : { ok: false, reason: "attempt-in-progress" };
    }
    if (!isImmediate(local)) return openAndRun(local, record);
    // Writes may stand from any earlier fence, so an immediate function never runs a second time.
    if (record.maxFence >= 1) return settleOutcomeUnknown(local, record);
    // Entered before the fence is durable, or a join on this host would report a live run as lost.
    immediateRuns.enter(key);
    try {
      return await openAndRun(local, record);
    } finally {
      immediateRuns.leave(key);
    }
  }

  async function openAndRun(
    local: LocalExec<TTransactionContext>,
    record: DurableJournalRecord,
  ): Promise<DriveResult> {
    const opened = await openFence(local.invocationId, record.maxFence);
    if (!opened.ok) {
      const latest = await readDurable(local.invocationId, false);
      if (latest.ok && latest.value) {
        noteDurableMetrics(local, latest.value);
        if (latest.value.terminal) {
          const published = runtimeOutcome(local, latest.value.terminal);
          if (published) return { ok: true, outcome: published };
        }
        if (latest.value.committedFence !== undefined) {
          return settleCommittedLocal(local, latest.value);
        }
        if (latest.value.attempts.some((attempt) => attempt.status === "open")) {
          // A failed open that left an attempt may be this call's or another actor's run.
          return isImmediate(local) && opened.reason === "adapter-failure"
            ? settleOutcomeUnknown(local, latest.value)
            : { ok: false, reason: "attempt-in-progress" };
        }
      }
      const fault = invariantFault(local.invocationId, "attempt");
      return opened.refusal === undefined
        ? { ok: false, fault }
        : { ok: false, fault, refusal: opened.refusal };
    }
    const fence = opened.value.fence;
    const attempted = isImmediate(local)
      ? await executeImmediateAttempt(local, fence)
      : await executeOpenAttempt(local, fence);
    if (!attempted.ok) return attempted;
    if (attempted.state === "committed") {
      return settleCommittedResult(local, attempted.encodedResult, fence);
    }
    if (attempted.state === "kept-writes") {
      return settleJournal(
        local,
        "reject" in attempted
          ? { kind: "kept-writes", fence, reject: attempted.reject }
          : { kind: "kept-writes", fence, fault: attempted.fault },
      );
    }
    return settleJournal(
      local,
      "reject" in attempted
        ? { kind: "rejected", fence, reject: attempted.reject }
        : { kind: "failed", fence, fault: attempted.fault },
    );
  }

  const coordinator: ExecutionCoordinator<TTransactionContext> = {
    async accept(raw) {
      const local = copyAcceptInput(raw);
      if (!local) {
        return {
          ok: false,
          fault: systemFault4724({ phase: "pre-accept" }),
        };
      }

      const accepted = await callJournal(
        () =>
          journal.accept({
            invocationId: local.invocationId,
            callableId: local.contract.callableId,
            version: local.contract.version,
            encodedBinding: local.encodedBinding,
            encodedArgs: local.encodedArgs,
            ...(local.requester === undefined ? {} : { requester: local.requester }),
          }),
        decodeVoid,
      );
      if (accepted.ok) {
        locals.set(String(local.invocationId), local);
        return {
          ok: true,
          record: Object.freeze({
            invocationId: local.invocationId,
            callableId: local.contract.callableId,
            version: local.contract.version,
            encodedBinding: local.encodedBinding,
            encodedArgs: local.encodedArgs,
            phase: "accepted",
            attempts: Object.freeze([]),
            maxFence: 0,
          }),
        };
      }

      // Duplicate/typed-failure/throw may mean the exact record is durable.
      const durable = await readDurable(local.invocationId, false);
      if (
        durable.ok &&
        durable.value &&
        durable.value.callableId === local.contract.callableId &&
        durable.value.version === local.contract.version &&
        durable.value.encodedBinding === local.encodedBinding &&
        durable.value.encodedArgs === local.encodedArgs
      ) {
        const bound = getLocal(local.invocationId) ?? (await resolveLocal(durable.value));
        if (bound) return { ok: true, record: durable.value };
        return {
          ok: false,
          fault: invariantFault(local.invocationId, "recover"),
        };
      }
      const fault = systemFault4724({ phase: "pre-accept" });
      return !accepted.ok && accepted.refusal !== undefined
        ? { ok: false, fault, refusal: accepted.refusal }
        : { ok: false, fault };
    },

    async openAttempt(invocationId) {
      const before = await readDurable(invocationId, false);
      return openFence(invocationId, before.ok ? (before.value?.maxFence ?? 0) : 0);
    },

    async interruptAttempt(invocationId, fence) {
      const interrupted = await callJournal(
        () => journal.rollbackAttempt(invocationId, fence),
        decodeVoid,
      );
      if (interrupted.ok || interrupted.reason !== "adapter-failure") {
        return interrupted;
      }
      const durable = await readDurable(invocationId, false);
      const attempt = durable.ok
        ? durable.value?.attempts.find((candidate) => candidate.fence === fence)
        : undefined;
      return attempt?.status === "rolled-back" ? { ok: true, value: undefined } : interrupted;
    },

    async executeAttempt(invocationId, fence) {
      const required = await ensureLocal(invocationId, "attempt");
      if (!required.ok) return required;
      const attempt = required.record.attempts.find((candidate) => candidate.fence === fence);
      if (!attempt || attempt.status !== "open") {
        return {
          ok: false,
          fault: invariantFault(invocationId, "fence", fence),
        };
      }
      const executed = isImmediate(required.local)
        ? await executeImmediateAttempt(required.local, fence)
        : await executeOpenAttempt(required.local, fence);
      return executed.ok && executed.state === "committed"
        ? { ok: true, state: "committed" }
        : executed;
    },

    async settleFromCommit(invocationId) {
      const required = await ensureLocal(invocationId, "settle");
      if (!required.ok) return required;
      return settleCommittedLocal(required.local, required.record);
    },

    async driveToTerminal(invocationId, accepted) {
      const key = String(invocationId);
      const existing = drives.get(key);
      if (existing) return existing;
      const pending = (async (): Promise<DriveResult> => {
        const local = getLocal(invocationId);
        if (accepted !== undefined && local !== undefined) return driveLocal(local, accepted);
        const required = await ensureLocal(invocationId, "recover");
        if (!required.ok) return required;
        return driveLocal(required.local, required.record);
      })();
      drives.set(key, pending);
      try {
        return await pending;
      } finally {
        if (drives.get(key) === pending) drives.delete(key);
      }
    },

    async recover(invocationId) {
      const durable = await readDurable(invocationId, true);
      if (!durable.ok) {
        return {
          ok: false,
          fault: durable.fault ?? invariantFault(invocationId, "recover"),
        };
      }
      const record = durable.value;
      if (!record) return { ok: true, skipped: true };

      if (record.terminal !== undefined && record.terminal.kind !== "succeeded") {
        const local = getLocal(invocationId);
        if (local) noteDurableMetrics(local, record);
        return { ok: true, outcome: record.terminal };
      }
      const local = getLocal(invocationId) ?? (await resolveLocal(record));
      if (!local) {
        return {
          ok: false,
          fault: invariantFault(invocationId, "recover"),
        };
      }
      return driveLocal(local, record);
    },

    metrics(invocationId) {
      const local = getLocal(invocationId);
      return local
        ? { ...local.metrics }
        : {
            attemptCount: 0,
            commitCount: 0,
            terminalCount: 0,
            lateDeliveryCount: 0,
          };
    },

    async isAccepted(invocationId) {
      const durable = await readDurable(invocationId, false);
      return durable.ok && durable.value !== undefined;
    },

    async observeTerminal(invocationId) {
      for (;;) {
        const durable = await readDurable(invocationId, false);
        if (durable.ok && durable.value?.terminal !== undefined) {
          const local = getLocal(invocationId) ?? (await resolveLocal(durable.value));
          const outcome =
            local === undefined ? undefined : runtimeOutcome(local, durable.value.terminal);
          if (outcome !== undefined) {
            noteDurableMetrics(local!, durable.value);
            return outcome;
          }
        } else if (
          durable.ok &&
          durable.value !== undefined &&
          durable.value.maxFence >= 1 &&
          durable.value.committedFence === undefined &&
          !immediateRuns.has(String(invocationId))
        ) {
          // The run this observer joined ended without a terminal, or was never on this host.
          const local = getLocal(invocationId) ?? (await resolveLocal(durable.value));
          if (local !== undefined && isImmediate(local)) {
            await settleOutcomeUnknown(local, durable.value);
          }
        }
        await observerPoll();
      }
    },

    disposeObserver(invocationId) {
      const local = getLocal(invocationId);
      if (local) local.observing = false;
    },

    isObserving(invocationId) {
      return getLocal(invocationId)?.observing ?? false;
    },

    noteDelivery(invocationId) {
      const local = getLocal(invocationId);
      if (local && !local.observing) {
        local.metrics.lateDeliveryCount += 1;
      }
    },
  };

  return coordinator;
}
