/**
 * Async durable journal port for server-operation execution.
 * The production adapter owns the transaction callback. That callback executes
 * the admitted local-storage operation and returns a canonical result encoding;
 * the adapter records the committed fence/result in the same transaction.
 * Durable records contain encodings only, never raw JavaScript values.
 */

import {
  KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN,
  validateAndSanitizePublishedFault,
  type SanitizedFault,
} from "./failure";
import { validatePublishedHandlerReject, type PublishedHandlerReject } from "./handler-reject";
import type { InvocationId } from "./identity";

export type JournalPhase = "accepted" | "attempting" | "committed" | "settled";

/** Encoded-only terminal representation stored by durable adapters. */
export type JournalTerminalOutcome =
  | { readonly kind: "succeeded"; readonly encodedResult: string }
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
 * An immediate attempt's terminals. Its writes committed alone, so neither claims a rollback and
 * its attempt stays `open`: there is no fence after it. `kept-writes` is a failure after the fence
 * opened, with what the function wrote still saved. `outcome-unknown` is an attempt no live run
 * owns, which may have written anything.
 */
export type JournalImmediateTerminal =
  | {
      readonly kind: "kept-writes";
      readonly fence: number;
      readonly fault: SanitizedFault;
    }
  | {
      readonly kind: "kept-writes";
      readonly fence: number;
      readonly reject: PublishedHandlerReject;
    }
  | {
      readonly kind: "outcome-unknown";
      readonly fence: number;
      readonly fault: SanitizedFault;
    };

/**
 * Rebuild an immediate terminal against the record's own authority: its fault's message and repair
 * params come from constants and `authority`, never from the stored or offered value.
 */
export function copyImmediateTerminal(
  candidate: Readonly<Record<string, unknown>>,
  authority: { readonly invocationId: string; readonly fence: number },
): JournalImmediateTerminal | undefined {
  const { kind, fence } = candidate;
  if (typeof fence !== "number" || !Number.isSafeInteger(fence) || fence < 1) return undefined;
  const keys = Object.keys(candidate).sort().join();
  if (kind === "kept-writes" && keys === "fence,kind,reject") {
    const reject = validatePublishedHandlerReject(candidate["reject"]);
    return reject === undefined ? undefined : Object.freeze({ kind, fence, reject });
  }
  if ((kind !== "kept-writes" && kind !== "outcome-unknown") || keys !== "fault,fence,kind") {
    return undefined;
  }
  const checked = validateAndSanitizePublishedFault(candidate["fault"], authority);
  if (
    !checked.ok ||
    checked.fault.code !==
      (kind === "kept-writes"
        ? KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN
        : KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN)
  ) {
    return undefined;
  }
  return kind === "kept-writes"
    ? Object.freeze({ kind, fence, fault: checked.fault })
    : Object.freeze({ kind, fence, fault: checked.fault });
}

export interface JournalAcceptRecord {
  readonly invocationId: InvocationId;
  readonly callableId: string;
  readonly version: string;
  /** Canonical full callable-contract snapshot for cold binding verification. */
  readonly encodedBinding: string;
  /** Canonical tuple encoding. */
  readonly encodedArgs: string;
  /** `agent` when the page made the call while running an agent's app action; absent is `person`. */
  readonly requester?: "agent";
}

/** Host-derived semantic identity retained with a client correlation token. */
export interface JournalCorrelationRequest {
  readonly token: string;
  readonly owner: string;
  /**
   * The user the claim acts for, null signed out. A request naming another user's token gets
   * `unknown`, as for an absent token, and neither joins nor learns of the claim.
   */
  readonly user: string | null;
  readonly request: string;
  readonly callableId: string;
  readonly version: string;
  readonly encodedBinding: string;
  readonly encodedArgs: string;
}

export interface JournalCorrelationClaim extends JournalCorrelationRequest {
  readonly invocationId: InvocationId;
  /** As on {@link JournalAcceptRecord}: the claim's row records it. */
  readonly requester?: "agent";
}

export type JournalCorrelationResult =
  | {
      readonly state: "accepted" | "joined" | "committed" | "terminal";
      readonly invocationId: InvocationId;
    }
  | { readonly state: "unknown" | "refused" | "invalid-value" }
  | {
      readonly state: "adapter-failure";
      /** The store refused this new claim's write, so the token stays unclaimed. See `JournalErr`. */
      readonly refusal?: PublishedHandlerReject;
    };

export interface JournalAttempt {
  readonly fence: number;
  readonly status: "open" | "rolled-back" | "committed";
}

export interface DurableJournalRecord {
  readonly invocationId: InvocationId;
  readonly callableId: string;
  readonly version: string;
  readonly encodedBinding: string;
  readonly encodedArgs: string;
  readonly phase: JournalPhase;
  readonly attempts: readonly JournalAttempt[];
  readonly maxFence: number;
  readonly committedFence?: number;
  readonly encodedResult?: string;
  readonly terminal?: JournalTerminalOutcome;
}

export type JournalOk<T = void> = { readonly ok: true; readonly value: T };
export type JournalErr = {
  readonly ok: false;
  readonly reason:
    | "duplicate-accept"
    | "not-found"
    | "stale-fence"
    | "already-committed"
    | "already-settled"
    | "not-committed"
    | "committed-cannot-fail"
    | "commit-result-mismatch"
    | "missing-committed-data"
    | "attempt-not-open"
    | "attempt-already-open"
    | "rollback-not-confirmed"
    | "invalid-fence"
    | "invalid-value"
    | "adapter-failure"
    | "invalid-fault";
  /**
   * Only on `adapter-failure`: the store refused the frame's write with this coded reject, which
   * the author reads in place of the coordinator's system fault. No terminal records it: the record
   * still says only what committed, and durable truth outranks this answer.
   */
  readonly refusal?: PublishedHandlerReject;
};

export type JournalResult<T = void> = JournalOk<T> | JournalErr;

/**
 * Decision returned from inside the adapter-owned local-storage transaction.
 * `commit` causes the adapter to write the fence and encoded result before
 * committing that transaction. `discard-and-commit` first rolls back the
 * attempt's domain work, then commits the fence and encoded result the same
 * way (a thrown `redirect(...)`: no write lands, the redirect is the outcome).
 * `rollback` commits no domain or journal work and marks the attempt `rolled-back`.
 * `keep-open` rolls this transaction back with no mark: an immediate attempt's earlier writes
 * already committed, so its result transaction failing proves no rollback of them.
 */
export type JournalAttemptWork =
  | { readonly kind: "commit" | "discard-and-commit"; readonly encodedResult: string }
  | { readonly kind: "rollback" }
  | { readonly kind: "keep-open" };

export type JournalAttemptTransactionResult =
  | { readonly kind: "committed"; readonly encodedResult: string }
  | { readonly kind: "rolled-back" };

/**
 * Production durability port. Every storage operation is asynchronous so a
 * Postgres implementation is honest about I/O. `TTransactionContext` is owned
 * by the trusted host (for example an application transaction).
 */
export interface JournalPort<TTransactionContext = undefined> {
  accept(record: JournalAcceptRecord): Promise<JournalResult>;
  /** Optional until the managed dispatch cutover; unsupported hosts refuse correlation. */
  claimCorrelation?(claim: JournalCorrelationClaim): Promise<JournalCorrelationResult>;
  resolveCorrelation?(request: JournalCorrelationRequest): Promise<JournalCorrelationResult>;
  /** Durably open the next monotonic fence before interpreted execution. */
  openAttempt(invocationId: InvocationId): Promise<JournalResult<{ fence: number }>>;
  /**
   * Run work, then record its decision. The adapter-owned transaction begins at work's first
   * database use through `context`, or after `work` returns if it made none; it locks the
   * invocation and rechecks the open fence before any of work's statements, and holds the lock to
   * its end. That recheck is the guarantee: a failed one rolls back, records nothing and answers
   * the refusal (`stale-fence` after a later fence). An adapter may also skip `work` on a fence it
   * can already see is not open, without the lock; that check has no correctness role. A
   * successful commit decision and the journal commit record are one atomic transaction. Calls for
   * one fence are not serialized: a second call may run `work`, and at most one records.
   */
  transactAttempt(
    invocationId: InvocationId,
    fence: number,
    work: (context: TTransactionContext) => Promise<JournalAttemptWork>,
  ): Promise<JournalResult<JournalAttemptTransactionResult>>;
  /**
   * Confirm that an externally interrupted/open attempt's host transaction
   * rolled back. Recovery may replace a fence only after this durable proof.
   * This transition takes the same invocation lock as `transactAttempt`'s
   * transaction, so it waits for one that has begun; the fence's database work
   * then never commits, though work before its first database use may still run.
   */
  rollbackAttempt(invocationId: InvocationId, fence: number): Promise<JournalResult>;
  /** Publish an encoded-only terminal after commit or confirmed rollback. */
  settle(
    invocationId: InvocationId,
    outcome: JournalTerminalOutcome,
  ): Promise<JournalResult<JournalTerminalOutcome>>;
  get(invocationId: InvocationId): Promise<DurableJournalRecord | undefined>;
  recover(invocationId: InvocationId): Promise<DurableJournalRecord | undefined>;
}
