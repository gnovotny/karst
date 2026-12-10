/**
 * Async in-memory implementation of the production journal contract.
 *
 * It stores the same encoded-only representation a Postgres adapter stores and
 * serializes each write's decision per InvocationId. The optional transaction
 * harness lets host tests stage confined local-storage effects and exposes
 * explicit, synchronous commit/discard finalizers.
 */

import {
  decodeCallableBinding,
  decodeTransportTuple,
  decodeOperationResult,
} from "./canonical-codec";
import {
  KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  validateAndSanitizePublishedFault,
  type SanitizedFault,
} from "./failure";
import { validatePublishedHandlerReject } from "./handler-reject";
import { isInvocationId, type InvocationId } from "./identity";
import { journalRecordKey } from "./journal-key";
import { copyImmediateTerminal } from "./journal";
import type {
  DurableJournalRecord,
  JournalAcceptRecord,
  JournalErr,
  JournalCorrelationClaim,
  JournalCorrelationRequest,
  JournalCorrelationResult,
  JournalAttemptTransactionResult,
  JournalAttemptWork,
  JournalPort,
  JournalResult,
  JournalTerminalOutcome,
} from "./journal";
import { structuralCopyAndFreeze } from "./transport-value";
import type { TransportWalkOptions } from "./transport-walk";

interface MutableAttempt {
  fence: number;
  status: "open" | "rolled-back" | "committed";
}

/** The record and open attempt of the fence `transactAttempt` runs. */
interface OpenFence {
  readonly record: MutableRecord;
  readonly attempt: MutableAttempt;
}

interface MutableRecord {
  invocationId: InvocationId;
  callableId: string;
  version: string;
  encodedBinding: string;
  encodedArgs: string;
  phase: DurableJournalRecord["phase"];
  attempts: MutableAttempt[];
  maxFence: number;
  committedFence?: number;
  encodedResult?: string;
  terminal?: JournalTerminalOutcome;
}

export interface MemoryJournalOptions<TTransactionContext> {
  readonly transaction?: (
    invocationId: InvocationId,
    fence: number,
  ) =>
    | MemoryJournalTransaction<TTransactionContext>
    | Promise<MemoryJournalTransaction<TTransactionContext>>;
  readonly walkOptions?: TransportWalkOptions;
}

/**
 * Explicit staged transaction used by the Memory reference adapter. Domain
 * code mutates only `context`; the adapter publishes or discards those staged
 * mutations after validating the callback decision.
 */
export interface MemoryJournalTransaction<TTransactionContext> {
  readonly context: TTransactionContext;
  /** Trusted test-harness finalizers: synchronous, total, and non-throwing. */
  commit(): void;
  rollback(): void;
}

const ACCEPT_KEYS = Object.freeze([
  "callableId",
  "encodedArgs",
  "encodedBinding",
  "invocationId",
  "version",
]);
const COMMIT_KEYS = Object.freeze(["encodedResult", "kind"]);
const ROLLBACK_KEYS = Object.freeze(["kind"]);
const SUCCEEDED_KEYS = Object.freeze(["encodedResult", "kind"]);
const FAILED_KEYS = Object.freeze(["fault", "fence", "kind"]);
const REJECTED_KEYS = Object.freeze(["fence", "kind", "reject"]);

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value).sort();
  return keys.length === expected.length && keys.every((key, index) => key === expected[index]);
}

function validIdentity(value: unknown): value is InvocationId {
  return isInvocationId(value);
}

function validFence(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function copyAcceptRecord(
  raw: JournalAcceptRecord,
  walkOptions: TransportWalkOptions | undefined,
): JournalAcceptRecord | undefined {
  try {
    const copied = structuralCopyAndFreeze(raw, walkOptions);
    if (copied === null || typeof copied !== "object" || Array.isArray(copied)) {
      return undefined;
    }
    const value = copied as Record<string, unknown>;
    const { requester, ...identity } = value;
    if (!hasExactKeys(identity, ACCEPT_KEYS)) return undefined;
    if (requester !== undefined && requester !== "agent") return undefined;
    if (!validIdentity(value["invocationId"])) return undefined;
    if (
      typeof value["callableId"] !== "string" ||
      value["callableId"].length === 0 ||
      typeof value["version"] !== "string" ||
      value["version"].length === 0 ||
      typeof value["encodedBinding"] !== "string" ||
      typeof value["encodedArgs"] !== "string"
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
    if (!decodeTransportTuple(value["encodedArgs"], walkOptions).ok) {
      return undefined;
    }
    return value as unknown as JournalAcceptRecord;
  } catch {
    return undefined;
  }
}

function copyAttemptWork(
  raw: JournalAttemptWork,
  walkOptions: TransportWalkOptions | undefined,
): JournalAttemptWork | undefined {
  try {
    const copied = structuralCopyAndFreeze(raw, walkOptions);
    if (copied === null || typeof copied !== "object" || Array.isArray(copied)) {
      return undefined;
    }
    const value = copied as Record<string, unknown>;
    if (value["kind"] === "rollback" || value["kind"] === "keep-open") {
      if (!hasExactKeys(value, ROLLBACK_KEYS)) return undefined;
      return value["kind"] === "rollback" ? { kind: "rollback" } : { kind: "keep-open" };
    }
    if (
      (value["kind"] !== "commit" && value["kind"] !== "discard-and-commit") ||
      !hasExactKeys(value, COMMIT_KEYS) ||
      typeof value["encodedResult"] !== "string" ||
      !decodeOperationResult(value["encodedResult"], walkOptions).ok
    ) {
      return undefined;
    }
    return {
      kind: value["kind"],
      encodedResult: value["encodedResult"],
    };
  } catch {
    return undefined;
  }
}

function copyTerminal(
  raw: JournalTerminalOutcome,
  authority: {
    readonly invocationId: InvocationId;
    readonly expectedFence: number;
  },
  walkOptions: TransportWalkOptions | undefined,
):
  | { readonly ok: true; readonly value: JournalTerminalOutcome }
  | { readonly ok: false; readonly reason: "invalid-value" | "invalid-fault" } {
  let copied: unknown;
  try {
    copied = structuralCopyAndFreeze(raw, walkOptions);
  } catch {
    return { ok: false, reason: "invalid-value" };
  }
  if (copied === null || typeof copied !== "object" || Array.isArray(copied)) {
    return { ok: false, reason: "invalid-value" };
  }
  const value = copied as Record<string, unknown>;
  if (value["kind"] === "succeeded") {
    if (
      !hasExactKeys(value, SUCCEEDED_KEYS) ||
      typeof value["encodedResult"] !== "string" ||
      !decodeOperationResult(value["encodedResult"], walkOptions).ok
    ) {
      return { ok: false, reason: "invalid-value" };
    }
    return {
      ok: true,
      value: Object.freeze({
        kind: "succeeded",
        encodedResult: value["encodedResult"],
      }),
    };
  }
  if (value["kind"] === "rejected") {
    if (!hasExactKeys(value, REJECTED_KEYS) || !validFence(value["fence"])) {
      return { ok: false, reason: "invalid-value" };
    }
    const reject = validatePublishedHandlerReject(value["reject"]);
    if (reject === undefined) {
      return { ok: false, reason: "invalid-fault" };
    }
    return {
      ok: true,
      value: Object.freeze({
        kind: "rejected",
        fence: value["fence"],
        reject,
      }),
    };
  }
  if (value["kind"] === "kept-writes" || value["kind"] === "outcome-unknown") {
    if (!validFence(value["fence"])) return { ok: false, reason: "invalid-value" };
    const terminal = copyImmediateTerminal(value, {
      invocationId: String(authority.invocationId),
      fence: authority.expectedFence,
    });
    return terminal === undefined
      ? { ok: false, reason: "invalid-fault" }
      : { ok: true, value: terminal };
  }
  if (
    value["kind"] !== "failed" ||
    !hasExactKeys(value, FAILED_KEYS) ||
    !validFence(value["fence"])
  ) {
    return { ok: false, reason: "invalid-value" };
  }
  const validated = validateAndSanitizePublishedFault(value["fault"], {
    invocationId: String(authority.invocationId),
    fence: authority.expectedFence,
  });
  if (!validated.ok || validated.fault.code !== KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN) {
    return { ok: false, reason: "invalid-fault" };
  }
  return {
    ok: true,
    value: Object.freeze({
      kind: "failed",
      fence: value["fence"],
      fault: structuralCopyAndFreeze(validated.fault, walkOptions) as SanitizedFault,
    }),
  };
}

function snapshot(record: MutableRecord): DurableJournalRecord {
  return Object.freeze({
    invocationId: record.invocationId,
    callableId: record.callableId,
    version: record.version,
    encodedBinding: record.encodedBinding,
    encodedArgs: record.encodedArgs,
    phase: record.phase,
    attempts: Object.freeze(record.attempts.map((attempt) => Object.freeze({ ...attempt }))),
    maxFence: record.maxFence,
    ...(record.committedFence !== undefined ? { committedFence: record.committedFence } : {}),
    ...(record.encodedResult !== undefined ? { encodedResult: record.encodedResult } : {}),
    ...(record.terminal !== undefined ? { terminal: record.terminal } : {}),
  });
}

/** Test corruption seam required by the portable adapter suite. */
const memoryRecordsByPort = new WeakMap<object, Map<string, MutableRecord>>();

export function stripCommittedDataForTest<TTransactionContext>(
  journal: JournalPort<TTransactionContext>,
  invocationId: InvocationId,
): boolean {
  const records = memoryRecordsByPort.get(journal);
  if (!records || !validIdentity(invocationId)) return false;
  const record = records.get(journalRecordKey(invocationId));
  if (!record) return false;
  delete record.encodedResult;
  return true;
}

export function createMemoryJournal(): JournalPort<undefined>;
export function createMemoryJournal<TTransactionContext>(
  options: MemoryJournalOptions<TTransactionContext>,
): JournalPort<TTransactionContext>;
export function createMemoryJournal<TTransactionContext = undefined>(
  options: MemoryJournalOptions<TTransactionContext> = {},
): JournalPort<TTransactionContext> {
  const records = new Map<string, MutableRecord>();
  const correlations = new Map<string, JournalCorrelationClaim>();
  const locks = new Map<string, Promise<void>>();
  const walkOptions = options.walkOptions;

  const keyOf = (id: unknown): string | undefined =>
    validIdentity(id) ? journalRecordKey(id) : undefined;

  const getMut = (id: unknown): MutableRecord | undefined => {
    const key = keyOf(id);
    return key === undefined ? undefined : records.get(key);
  };

  async function withLock<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    locks.set(key, current);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (locks.get(key) === current) locks.delete(key);
    }
  }

  function correlationResult(
    prior: JournalCorrelationClaim,
    raw: JournalCorrelationRequest,
  ): JournalCorrelationResult {
    if (prior.user !== raw.user) return { state: "unknown" };
    if (
      prior.owner !== raw.owner ||
      prior.request !== raw.request ||
      prior.callableId !== raw.callableId ||
      prior.version !== raw.version ||
      prior.encodedBinding !== raw.encodedBinding ||
      prior.encodedArgs !== raw.encodedArgs
    ) {
      return { state: "refused" };
    }
    const record = records.get(journalRecordKey(prior.invocationId));
    if (!record) return { state: "adapter-failure" };
    if (record.terminal) return { state: "terminal", invocationId: prior.invocationId };
    if (record.committedFence !== undefined)
      return { state: "committed", invocationId: prior.invocationId };
    return { state: "joined", invocationId: prior.invocationId };
  }

  const port: JournalPort<TTransactionContext> = {
    async claimCorrelation(raw: JournalCorrelationClaim): Promise<JournalCorrelationResult> {
      if (
        typeof raw?.token !== "string" ||
        !/^[0-9a-f]{32}$/.test(raw.token) ||
        typeof raw.owner !== "string" ||
        !(raw.user === null || (typeof raw.user === "string" && raw.user.length > 0)) ||
        typeof raw.request !== "string"
      )
        return { state: "invalid-value" };
      const record = copyAcceptRecord(
        {
          invocationId: raw.invocationId,
          callableId: raw.callableId,
          version: raw.version,
          encodedBinding: raw.encodedBinding,
          encodedArgs: raw.encodedArgs,
          ...(raw.requester === undefined ? {} : { requester: raw.requester }),
        },
        walkOptions,
      );
      if (!record) return { state: "invalid-value" };
      return withLock(`correlation:${raw.token}`, async () => {
        const prior = correlations.get(raw.token);
        if (prior !== undefined) return correlationResult(prior, raw);
        const key = journalRecordKey(record.invocationId);
        if (records.has(key)) return { state: "adapter-failure" };
        const { requester: _requester, ...identity } = record;
        records.set(key, {
          ...identity,
          phase: "accepted",
          attempts: [],
          maxFence: 0,
        });
        correlations.set(raw.token, Object.freeze({ ...raw }));
        return { state: "accepted", invocationId: record.invocationId };
      });
    },

    async resolveCorrelation(raw: JournalCorrelationRequest): Promise<JournalCorrelationResult> {
      if (typeof raw?.token !== "string" || !/^[0-9a-f]{32}$/.test(raw.token))
        return { state: "invalid-value" };
      const prior = correlations.get(raw.token);
      return prior === undefined ? { state: "unknown" } : correlationResult(prior, raw);
    },

    async accept(raw: JournalAcceptRecord): Promise<JournalResult> {
      const record = copyAcceptRecord(raw, walkOptions);
      if (!record) return { ok: false, reason: "invalid-value" };
      const key = journalRecordKey(record.invocationId);
      return withLock(key, async () => {
        if (records.has(key)) {
          return { ok: false, reason: "duplicate-accept" };
        }
        records.set(key, {
          invocationId: record.invocationId,
          callableId: record.callableId,
          version: record.version,
          encodedBinding: record.encodedBinding,
          encodedArgs: record.encodedArgs,
          phase: "accepted",
          attempts: [],
          maxFence: 0,
        });
        return { ok: true, value: undefined };
      });
    },

    async openAttempt(invocationId: InvocationId): Promise<JournalResult<{ fence: number }>> {
      const key = keyOf(invocationId);
      if (!key) return { ok: false, reason: "not-found" };
      return withLock(key, async () => {
        const record = records.get(key);
        if (!record) return { ok: false, reason: "not-found" };
        if (
          record.phase === "committed" ||
          record.phase === "settled" ||
          record.committedFence !== undefined
        ) {
          return { ok: false, reason: "already-committed" };
        }
        if (record.terminal) {
          return { ok: false, reason: "already-settled" };
        }
        if (record.attempts.some((attempt) => attempt.status === "open")) {
          return { ok: false, reason: "attempt-already-open" };
        }
        const fence = record.maxFence + 1;
        record.maxFence = fence;
        record.attempts.push({ fence, status: "open" });
        record.phase = "attempting";
        return { ok: true, value: { fence } };
      });
    },

    async transactAttempt(
      invocationId: InvocationId,
      fence: number,
      work: (context: TTransactionContext) => Promise<JournalAttemptWork>,
    ): Promise<JournalResult<JournalAttemptTransactionResult>> {
      const key = keyOf(invocationId);
      if (!key) return { ok: false, reason: "not-found" };
      if (!validFence(fence)) {
        return { ok: false, reason: "invalid-fence" };
      }
      if (typeof work !== "function") {
        return { ok: false, reason: "invalid-value" };
      }
      const openFence = (): JournalErr | { readonly ok: true; readonly open: OpenFence } => {
        const record = records.get(key);
        if (!record) return { ok: false, reason: "not-found" };
        if (
          record.phase === "committed" ||
          record.phase === "settled" ||
          record.committedFence !== undefined
        ) {
          return { ok: false, reason: "already-committed" };
        }
        if (fence !== record.maxFence) {
          return { ok: false, reason: "stale-fence" };
        }
        const attempt = record.attempts.find((candidate) => candidate.fence === fence);
        if (!attempt || attempt.status !== "open") {
          return { ok: false, reason: "attempt-not-open" };
        }
        return { ok: true, open: { record, attempt } };
      };
      // `work` runs outside the lock, as a body before its first database call holds none. The
      // lock is taken to recheck the fence and record the decision.
      const before = openFence();
      if (!before.ok) return before;

      let transaction: MemoryJournalTransaction<TTransactionContext>;
      try {
        transaction = options.transaction
          ? await options.transaction(invocationId, fence)
          : {
              context: undefined as TTransactionContext,
              commit() {},
              rollback() {},
            };
        if (
          transaction === null ||
          typeof transaction !== "object" ||
          typeof transaction.commit !== "function" ||
          typeof transaction.rollback !== "function" ||
          !Object.hasOwn(transaction, "context")
        ) {
          return { ok: false, reason: "adapter-failure" };
        }
      } catch {
        // No transaction opened or durable transition proved.
        return { ok: false, reason: "adapter-failure" };
      }

      let settled: { readonly ok: true; readonly raw: JournalAttemptWork } | { readonly ok: false };
      try {
        settled = { ok: true, raw: await work(transaction.context) };
      } catch {
        settled = { ok: false };
      }

      return withLock(key, async () => {
        const now = openFence();
        if (!now.ok) {
          try {
            transaction.rollback();
          } catch {
            // The refusal stands: this fence records nothing.
          }
          return now;
        }
        const { record, attempt } = now.open;
        if (!settled.ok) {
          try {
            transaction.rollback();
          } catch {
            // Without a completed rollback, the open fence remains unresolved.
            return { ok: false, reason: "adapter-failure" };
          }
          attempt.status = "rolled-back";
          return { ok: false, reason: "adapter-failure" };
        }
        const decision = copyAttemptWork(settled.raw, walkOptions);
        if (!decision) {
          try {
            transaction.rollback();
          } catch {
            return { ok: false, reason: "adapter-failure" };
          }
          attempt.status = "rolled-back";
          return { ok: false, reason: "invalid-value" };
        }
        if (decision.kind === "rollback" || decision.kind === "keep-open") {
          try {
            transaction.rollback();
          } catch {
            return { ok: false, reason: "adapter-failure" };
          }
          if (decision.kind === "rollback") attempt.status = "rolled-back";
          return {
            ok: true,
            value: { kind: "rolled-back" },
          };
        }

        // Memory has no durable crash cut inside this synchronous, locked
        // finalization: the hook publishes staged probe effects and the fields
        // below publish the in-memory journal. This ordering is not a server-host
        // template; Postgres stages both domain and journal writes, then issues
        // one database COMMIT.
        try {
          // Discarded work never publishes; the journal commit below still does.
          if (decision.kind === "discard-and-commit") transaction.rollback();
          else transaction.commit();
        } catch {
          return { ok: false, reason: "adapter-failure" };
        }
        attempt.status = "committed";
        record.committedFence = fence;
        record.encodedResult = decision.encodedResult;
        record.phase = "committed";
        return {
          ok: true,
          value: {
            kind: "committed",
            encodedResult: decision.encodedResult,
          },
        };
      });
    },

    async rollbackAttempt(invocationId: InvocationId, fence: number): Promise<JournalResult> {
      const key = keyOf(invocationId);
      if (!key) return { ok: false, reason: "not-found" };
      if (!validFence(fence)) {
        return { ok: false, reason: "invalid-fence" };
      }
      return withLock(key, async () => {
        const record = records.get(key);
        if (!record) return { ok: false, reason: "not-found" };
        const attempt = record.attempts.find((candidate) => candidate.fence === fence);
        // A settled immediate attempt stays open, and a rollback mark would misstate its writes.
        if (!attempt || attempt.status !== "open" || record.terminal) {
          return { ok: false, reason: "attempt-not-open" };
        }
        attempt.status = "rolled-back";
        return { ok: true, value: undefined };
      });
    },

    async settle(
      invocationId: InvocationId,
      raw: JournalTerminalOutcome,
    ): Promise<JournalResult<JournalTerminalOutcome>> {
      const key = keyOf(invocationId);
      if (!key) return { ok: false, reason: "not-found" };
      return withLock(key, async () => {
        const record = records.get(key);
        if (!record) return { ok: false, reason: "not-found" };
        if (record.terminal || record.phase === "settled") {
          return { ok: false, reason: "already-settled" };
        }
        const copied = copyTerminal(
          raw,
          {
            invocationId: record.invocationId,
            expectedFence: record.maxFence,
          },
          walkOptions,
        );
        if (!copied.ok) {
          return { ok: false, reason: copied.reason };
        }
        const outcome = copied.value;

        if (record.committedFence !== undefined || record.phase === "committed") {
          if (outcome.kind !== "succeeded") {
            return { ok: false, reason: "committed-cannot-fail" };
          }
          if (typeof record.encodedResult !== "string") {
            return { ok: false, reason: "missing-committed-data" };
          }
          if (outcome.encodedResult !== record.encodedResult) {
            return { ok: false, reason: "commit-result-mismatch" };
          }
          const published = Object.freeze({
            kind: "succeeded" as const,
            encodedResult: record.encodedResult,
          });
          record.terminal = published;
          record.phase = "settled";
          return { ok: true, value: published };
        }

        if (outcome.kind === "succeeded") {
          return { ok: false, reason: "not-committed" };
        }
        if (outcome.fence !== record.maxFence) {
          return { ok: false, reason: "stale-fence" };
        }
        const attempt = record.attempts.find((candidate) => candidate.fence === outcome.fence);
        if (!attempt) {
          return { ok: false, reason: "attempt-not-open" };
        }
        if (outcome.kind === "kept-writes") {
          if (attempt.status !== "open") return { ok: false, reason: "attempt-not-open" };
        } else if (outcome.kind !== "outcome-unknown" && attempt.status !== "rolled-back") {
          return { ok: false, reason: "rollback-not-confirmed" };
        }
        record.terminal = outcome;
        record.phase = "settled";
        return { ok: true, value: outcome };
      });
    },

    async get(invocationId: InvocationId): Promise<DurableJournalRecord | undefined> {
      const record = getMut(invocationId);
      return record ? snapshot(record) : undefined;
    },

    async recover(invocationId: InvocationId): Promise<DurableJournalRecord | undefined> {
      return port.get(invocationId);
    },
  };

  memoryRecordsByPort.set(port, records);
  return port;
}
