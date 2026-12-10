/**
 * Attempt fencing and the one transaction template for every `JournalPort` write
 * method. Design: docs/specs/data.md#invocation-journal.
 * Record methods live in `./invocation-journal-pg.ts`, which this module never imports, and the
 * statement texts in `./invocation-journal-sql.ts`.
 */

import { types } from "node:util";

import {
  decodeOperationResult,
  structuralCopyAndFreeze,
  type TransportWalkOptions,
} from "@karst/server-operation";
import {
  isInvocationId,
  type InvocationId,
  type JournalAttemptTransactionResult,
  type JournalAttemptWork,
  type JournalErr,
  type JournalResult,
  type PublishedHandlerReject,
  publishHandlerReject,
} from "@karst/server-operation/host";

import {
  readDatabaseVehicleFailure,
  type DatabaseParameter,
  type DatabasePort,
  type DatabaseSession,
} from "./database-port.js";
import {
  PG_JOURNAL_SQL,
  SQLITE_JOURNAL_SQL,
  type JournalStatements,
} from "./invocation-journal-sql.js";
import {
  browserStorageQuotaFault,
  readTrustedApplicationDatabaseError,
} from "./physical-engine.js";

/**
 * Host-surface parity. `createMemoryJournal` on `./host` injects
 * `{isExotic: types.isProxy}` (`packages/server-operation/src/host-surface.ts:94-99`)
 * so transparent Proxies are refused before the throwing traps are the only
 * defence. Every primitive this adapter calls is passed the same options.
 */
export const JOURNAL_WALK_OPTIONS: TransportWalkOptions = {
  isExotic: types.isProxy,
};

/** The statements a journal body runs inside its one transaction. Rows are frozen. */
export interface JournalTxnClient {
  /** The texts of this database's engine. */
  readonly sql: JournalStatements;
  query(
    text: string,
    values?: readonly DatabaseParameter[],
  ): Promise<{ readonly rows: ReadonlyArray<Readonly<Record<string, unknown>>> }>;
}

/** `query(text, values)` over one port session, always as object rows. */
function journalTxnClient(session: DatabaseSession, sql: JournalStatements): JournalTxnClient {
  return {
    sql,
    async query(text, values) {
      const result = await session.execute({ sql: text, params: values ?? [], result: "rows" });
      return { rows: result.rows as ReadonlyArray<Readonly<Record<string, unknown>>> };
    },
  };
}

/** What a body tells {@link withJournalTxn} to do with the frame it was given. */
export interface TxnOutcome<T> {
  /**
   * `true` ⇒ COMMIT the frame; `false` ⇒ ROLLBACK it. A refusal decided from a
   * locked read has written nothing and uses `false`. A refusal that must
   * PERSIST a durable mark — `transactAttempt`'s abort paths, which record
   * `status = 'rolled-back'` — uses `true`.
   */
  readonly commit: boolean;
  readonly result: T;
}

/** `ran:false` is the coded floor: the frame itself failed ⇒ `adapter-failure`. */
export type TxnRun<T> =
  | { readonly ran: true; readonly value: T }
  | { readonly ran: false; readonly refusal?: PublishedHandlerReject };

export const ADAPTER_FAILURE: JournalErr = Object.freeze({
  ok: false,
  reason: "adapter-failure",
});

/**
 * The closed KST_BROWSER_STORAGE_QUOTA_EXCEEDED a frame's failure carries when the browser refused its write for quota, as a
 * vehicle failure or as the physical database's own error. No driver text crosses.
 */
export function storageRefusalOf(error: unknown): PublishedHandlerReject | undefined {
  const details = readTrustedApplicationDatabaseError(browserStorageQuotaFault(error) ?? error);
  return details?.code === "KST_BROWSER_STORAGE_QUOTA_EXCEEDED"
    ? publishHandlerReject(details)
    : undefined;
}

/** `adapter-failure`, with the refusal when the store refused the write. */
export function journalFailure(refusal: PublishedHandlerReject | undefined): JournalErr {
  return refusal === undefined ? ADAPTER_FAILURE : Object.freeze({ ...ADAPTER_FAILURE, refusal });
}

/** A refusal decided from a locked read: nothing was written, so roll back. */
function refuse<T>(reason: JournalErr["reason"]): TxnOutcome<JournalResult<T>> {
  return { commit: false, result: { ok: false, reason } };
}

function adapterFailure<T>(): TxnOutcome<JournalResult<T>> {
  return { commit: false, result: ADAPTER_FAILURE };
}

/** SQL NULL and a missing column both read as "absent". */
function isPresent(value: unknown): boolean {
  return value !== null && value !== undefined;
}

/** `memory-journal.ts:107-113` — a fence is a safe integer >= 1. */
export function validFence(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

/** The journal texts of a database's engine. */
export function journalStatementsOf(database: DatabasePort): JournalStatements {
  return database.provider === "sqlite" ? SQLITE_JOURNAL_SQL : PG_JOURNAL_SQL;
}

/**
 * Whether inserting an open attempt failed because another attempt is open. Postgres names the
 * partial index. SQLite names no constraint and its failed statement leaves the transaction usable,
 * so the attempts themselves answer, and a fence collision stays a failure.
 */
async function anotherAttemptIsOpen(
  client: JournalTxnClient,
  error: unknown,
  id: string,
): Promise<boolean> {
  const failure = readDatabaseVehicleFailure(error);
  // Discriminate on the failure's kind and constraint, NEVER on message text.
  if (failure?.kind !== "unique-constraint") return false;
  if (failure.provider !== "sqlite") return failure.constraint === "invocation_attempts_one_open";
  return (await client.query(client.sql.selectOpenAttempt, [id])).rows.length > 0;
}

/** Thrown inside the port callback to roll back a body that returned `commit: false`. */
const ROLLBACK_FRAME = Object.freeze({ kind: "journal-rollback" as const });

/**
 * The ONE transaction template every write method runs its body inside.
 *
 * Three rules it makes structural rather than habitual:
 *  1. ANY throw from the body rolls the transaction back and answers `ran:false`.
 *  2. No driver error crosses the port: a failed start, rollback or commit, a
 *     statement failure the body does not answer, and a port refusal such as a
 *     nested transaction, all become `ran:false` with no message, `detail`,
 *     `constraint` or SQL text. A browser quota refusal adds its closed KST_BROWSER_STORAGE_QUOTA_EXCEEDED.
 *  3. A failed COMMIT is `adapter-failure`, not success. PostgreSQL answers COMMIT
 *     of an aborted transaction with ROLLBACK and no error, so a body that catches
 *     a failed statement must not return `commit: true`.
 */
export async function withJournalTxn<T>(
  database: DatabasePort,
  body: (client: JournalTxnClient) => Promise<TxnOutcome<T>>,
): Promise<TxnRun<T>> {
  let refused: { readonly result: T } | undefined;
  const sql = journalStatementsOf(database);
  try {
    const value = await database.transaction(async (session) => {
      const outcome = await body(journalTxnClient(session, sql));
      if (outcome.commit) return outcome.result;
      refused = { result: outcome.result };
      throw ROLLBACK_FRAME;
    });
    return { ran: true, value };
  } catch (error) {
    if (error === ROLLBACK_FRAME && refused !== undefined) {
      return { ran: true, value: refused.result };
    }
    const refusal = storageRefusalOf(error);
    return refusal === undefined ? { ran: false } : { ran: false, refusal };
  }
}

/** `memory-journal.ts:92-101` — exact key-set equality, order-insensitive. */
function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value).sort();
  return keys.length === expected.length && keys.every((key, index) => key === expected[index]);
}

const COMMIT_KEYS = Object.freeze(["encodedResult", "kind"]);
const ROLLBACK_KEYS = Object.freeze(["kind"]);

/**
 * `memory-journal.ts:161-195` transcribed. A returned decision that is not
 * exactly `{kind:"rollback"}`, `{kind:"keep-open"}` or `{kind:"commit"|"discard-and-commit",
 * encodedResult:<canonical>}` is `invalid-value` — distinct from a THROWN callback, which is
 * `adapter-failure`.
 */
function copyAttemptWork(raw: JournalAttemptWork): JournalAttemptWork | undefined {
  try {
    const copied = structuralCopyAndFreeze(raw, JOURNAL_WALK_OPTIONS);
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
      !decodeOperationResult(value["encodedResult"], JOURNAL_WALK_OPTIONS).ok
    ) {
      return undefined;
    }
    return { kind: value["kind"], encodedResult: value["encodedResult"] };
  } catch {
    return undefined;
  }
}

/**
 * `openAttempt`'s body. Fence allocation is a conditional
 * `UPDATE … RETURNING` under the row lock, NEVER a sequence: sequences gap on
 * rollback and the coordinator requires a dense, 1-based, gap-free attempt array
 * with `maxFence === attempts.length` (`execution.ts:349-362`).
 *
 * Steps 3 and 4 are one transaction, and that is load-bearing far beyond this
 * method: `get`'s read is atomic only because every writer is. Against a
 * deliberately non-atomic writer, 419 of 621 single-statement reads observed
 * `maxFence !== attempts.length`.
 */
export async function openAttemptBody(
  client: JournalTxnClient,
  invocationId: InvocationId,
): Promise<TxnOutcome<JournalResult<{ fence: number }>>> {
  const id = String(invocationId);
  const locked = await client.query(client.sql.lockForOpen, [id]);
  if (locked.rows.length === 0) return refuse("not-found");
  const row = locked.rows[0]!;
  const phase = row["phase"];
  // Guard order is transcribed from memory-journal.ts:371-383 and is observable:
  // a SETTLED record answers `already-committed`, not `already-settled`.
  if (phase === "committed" || phase === "settled" || isPresent(row["committedFence"])) {
    return refuse("already-committed");
  }
  // Defensive: unreachable through this adapter (CHECK I6 makes a terminal
  // without `phase='settled'` impossible) but reachable for a writer that
  // bypassed it. Fail closed rather than allocate a fence past a terminal.
  if (isPresent(row["terminalKind"])) return refuse("already-settled");

  const open = await client.query(client.sql.selectOpenAttempt, [id]);
  if (open.rows.length > 0) return refuse("attempt-already-open");

  const bumped = await client.query(client.sql.bumpFence, [id]);
  // Unreachable under the lock: a 0-row conditional UPDATE
  // downstream of the locked read is a genuine invariant violation, never a
  // guessed reason.
  if (bumped.rows.length !== 1) return adapterFailure();
  const fence = bumped.rows[0]!["maxFence"];
  if (!validFence(fence)) return adapterFailure();

  try {
    // NO `on conflict` clause. Without a conflict target that clause swallows
    // ANY unique violation — including `invocation_attempts_one_open` — so a
    // second open attempt would be silently skipped and the transaction would
    // commit a "maxFence" bump with no matching attempt row (a trap).
    await client.query(client.sql.insertOpenAttempt, [id, fence]);
  } catch (error) {
    if (await anotherAttemptIsOpen(client, error, id)) {
      return refuse("attempt-already-open");
    }
    throw error; // → template rollback → adapter-failure; no driver error crosses
  }
  return { commit: true, result: { ok: true, value: { fence } } };
}

/**
 * The abort path: mark `rolled-back` and COMMIT, under the row lock, which is
 * never released while the attempt is `open`.
 *
 * `commit: true` on a refusal is deliberate and is the one exception to the
 * template's default: the mark is durable state contract tests 6/7/8 require to
 * survive. Rolling the frame back here would lose it and re-open the window in
 * which a concurrent client enters the still-`open` fence and commits it while
 * this caller reports `rolled-back`.
 */
async function abortAttempt<T>(
  client: JournalTxnClient,
  id: string,
  fence: number,
  result: JournalResult<T>,
): Promise<TxnOutcome<JournalResult<T>>> {
  const marked = await client.query(client.sql.markAttemptRolledBack, [id, fence]);
  if (marked.rows.length !== 1) return adapterFailure();
  return { commit: true, result };
}

/**
 * Lock the invocation and check that `fence` is its open attempt, in memory-journal.ts's order.
 * A refusal is a locked read that wrote nothing; `undefined` means the lock is held on the open fence
 * until the frame's COMMIT or ROLLBACK.
 */
async function lockOpenFence<T>(
  client: JournalTxnClient,
  id: string,
  fence: number,
): Promise<TxnOutcome<JournalResult<T>> | undefined> {
  const locked = await client.query(client.sql.lockForTransact, [id]);
  if (locked.rows.length === 0) return refuse("not-found");
  const row = locked.rows[0]!;
  const phase = row["phase"];
  if (phase === "committed" || phase === "settled" || isPresent(row["committedFence"])) {
    return refuse("already-committed");
  }
  if (row["maxFence"] !== fence) return refuse("stale-fence");
  const attempt = await client.query(client.sql.selectAttemptStatus, [id, fence]);
  if (attempt.rows.length === 0 || attempt.rows[0]!["status"] !== "open") {
    return refuse("attempt-not-open");
  }
  return undefined;
}

/**
 * `transactAttempt`'s body, given `work`'s settled result: `work` holds no database capability, so
 * it ran before this frame and held no lock.
 *
 * ONE transaction, ONE COMMIT. It locks and rechecks the open fence first, so work that outlived
 * its fence records nothing. This frame holds only journal writes, and `discard-and-commit` has
 * nothing to discard. Application work joins an attempt through `transactApplicationAttempt`
 * instead.
 */
export async function transactAttemptBody(
  client: JournalTxnClient,
  invocationId: InvocationId,
  fence: number,
  settled: PromiseSettledResult<JournalAttemptWork>,
): Promise<TxnOutcome<JournalResult<JournalAttemptTransactionResult>>> {
  const id = String(invocationId);
  const refused = await lockOpenFence<JournalAttemptTransactionResult>(client, id, fence);
  if (refused !== undefined) return refused;

  if (settled.status === "rejected") {
    // A THROWN callback is `adapter-failure`; a RETURNED bad decision is
    // `invalid-value` (memory-journal.ts). Both mark the attempt `rolled-back`.
    return abortAttempt(client, id, fence, ADAPTER_FAILURE);
  }

  const decision = copyAttemptWork(settled.value);
  if (!decision) {
    return abortAttempt(client, id, fence, {
      ok: false,
      reason: "invalid-value",
    });
  }
  if (decision.kind === "rollback") {
    return abortAttempt(client, id, fence, {
      ok: true,
      value: { kind: "rolled-back" },
    });
  }
  // The attempt stays open, so the frame writes nothing and needs no COMMIT.
  if (decision.kind === "keep-open") {
    return { commit: false, result: { ok: true, value: { kind: "rolled-back" } } };
  }

  // STILL IN THE SAME TRANSACTION, STILL HOLDING THE ROW LOCK.
  const committedAttempt = await client.query(client.sql.markAttemptCommitted, [id, fence]);
  if (committedAttempt.rows.length !== 1) return adapterFailure();
  // CHECK I4 ("encodedResult" is null or "committedFence" is not null) forces
  // both columns into the SAME statement, so the row is never transiently
  // invalid.
  const recorded = await client.query(client.sql.recordCommittedResult, [
    id,
    fence,
    decision.encodedResult,
  ]);
  if (recorded.rows.length !== 1) return adapterFailure();
  return {
    commit: true,
    result: {
      ok: true,
      value: { kind: "committed", encodedResult: decision.encodedResult },
    },
  };
}

/**
 * Named persistence operations required to join one invocation attempt to an
 * already-owned application transaction. No raw query or savepoint capability
 * crosses this seam.
 */
export interface ApplicationInvocationAttemptStore {
  readonly lockInvocation: (invocationId: InvocationId) => Promise<
    | {
        readonly phase: unknown;
        readonly committedFence: unknown;
        readonly maxFence: unknown;
      }
    | undefined
  >;
  readonly readAttemptStatus: (invocationId: InvocationId, fence: number) => Promise<unknown>;
  readonly markAttemptRolledBack: (invocationId: InvocationId, fence: number) => Promise<boolean>;
  readonly markAttemptCommitted: (invocationId: InvocationId, fence: number) => Promise<boolean>;
  readonly recordCommittedResult: (
    invocationId: InvocationId,
    fence: number,
    encodedResult: string,
  ) => Promise<boolean>;
  readonly rollbackBoundary: <T>(callback: () => T | Promise<T>) => Promise<T>;
}

/** Internal result: the assembler, not its caller, applies the outer decision. */
export interface ApplicationInvocationAttemptRun {
  readonly result: JournalResult<JournalAttemptTransactionResult>;
  readonly rollbackOuter: boolean;
}

/**
 * Invocation-attempt semantics over an application transaction. The row lock
 * is acquired before the private rollback boundary and remains held while a
 * rolled-back attempt is durably marked. Domain work never receives a query
 * facade; it can use only the surrounding named application facets.
 */
export async function transactApplicationAttempt(
  store: ApplicationInvocationAttemptStore,
  invocationId: InvocationId,
  fence: number,
  work: () => Promise<JournalAttemptWork>,
): Promise<ApplicationInvocationAttemptRun> {
  if (!isInvocationId(invocationId)) {
    return {
      result: { ok: false, reason: "not-found" },
      rollbackOuter: true,
    };
  }
  if (!validFence(fence)) {
    return {
      result: { ok: false, reason: "invalid-fence" },
      rollbackOuter: true,
    };
  }
  if (typeof work !== "function") {
    return {
      result: { ok: false, reason: "invalid-value" },
      rollbackOuter: true,
    };
  }

  let locked: Awaited<ReturnType<ApplicationInvocationAttemptStore["lockInvocation"]>>;
  try {
    locked = await store.lockInvocation(invocationId);
  } catch {
    return { result: ADAPTER_FAILURE, rollbackOuter: true };
  }
  if (locked === undefined) {
    return {
      result: { ok: false, reason: "not-found" },
      rollbackOuter: true,
    };
  }
  if (
    locked.phase === "committed" ||
    locked.phase === "settled" ||
    isPresent(locked.committedFence)
  ) {
    return {
      result: { ok: false, reason: "already-committed" },
      rollbackOuter: true,
    };
  }
  if (locked.maxFence !== fence) {
    return {
      result: { ok: false, reason: "stale-fence" },
      rollbackOuter: true,
    };
  }

  let status: unknown;
  try {
    status = await store.readAttemptStatus(invocationId, fence);
  } catch {
    return { result: ADAPTER_FAILURE, rollbackOuter: true };
  }
  if (status !== "open") {
    return {
      result: { ok: false, reason: "attempt-not-open" },
      rollbackOuter: true,
    };
  }

  const rolledBack = Object.freeze({ kind: "rolled-back" as const });
  let rollbackResult: JournalResult<JournalAttemptTransactionResult> | undefined;
  /** A `discard-and-commit` result, recorded after the boundary rolled its work back. */
  let discarded: string | undefined;
  /** `keep-open`: the boundary rolled the work back, and no attempt mark follows. */
  let keepOpen = false;
  const commitFailed = Object.freeze({ kind: "commit-failed" as const });
  /** A stopped store then fails the boundary's rollback too, uncoded, in place of this error. */
  let commitRefusal: PublishedHandlerReject | undefined;
  try {
    return await store.rollbackBoundary(async () => {
      let raw: JournalAttemptWork;
      try {
        raw = await work();
      } catch {
        rollbackResult = ADAPTER_FAILURE;
        throw rolledBack;
      }
      const decision = copyAttemptWork(raw);
      if (decision === undefined) {
        rollbackResult = { ok: false, reason: "invalid-value" };
        throw rolledBack;
      }
      if (decision.kind === "rollback" || decision.kind === "keep-open") {
        keepOpen = decision.kind === "keep-open";
        rollbackResult = { ok: true, value: { kind: "rolled-back" } };
        throw rolledBack;
      }
      if (decision.kind === "discard-and-commit") {
        discarded = decision.encodedResult;
        throw rolledBack;
      }
      try {
        if (!(await store.markAttemptCommitted(invocationId, fence))) {
          throw commitFailed;
        }
        if (!(await store.recordCommittedResult(invocationId, fence, decision.encodedResult))) {
          throw commitFailed;
        }
      } catch (error) {
        commitRefusal = storageRefusalOf(error);
        throw error;
      }
      return {
        result: {
          ok: true,
          value: { kind: "committed", encodedResult: decision.encodedResult },
        },
        rollbackOuter: false,
      };
    });
  } catch (error) {
    if (error !== rolledBack) {
      return { result: journalFailure(commitRefusal), rollbackOuter: true };
    }
  }

  if (keepOpen) {
    return { result: rollbackResult ?? ADAPTER_FAILURE, rollbackOuter: true };
  }

  if (discarded !== undefined) {
    try {
      if (
        !(await store.markAttemptCommitted(invocationId, fence)) ||
        !(await store.recordCommittedResult(invocationId, fence, discarded))
      ) {
        return { result: ADAPTER_FAILURE, rollbackOuter: true };
      }
    } catch {
      return { result: ADAPTER_FAILURE, rollbackOuter: true };
    }
    return {
      result: { ok: true, value: { kind: "committed", encodedResult: discarded } },
      rollbackOuter: false,
    };
  }

  try {
    if (!(await store.markAttemptRolledBack(invocationId, fence))) {
      return { result: ADAPTER_FAILURE, rollbackOuter: true };
    }
  } catch (error) {
    return { result: journalFailure(storageRefusalOf(error)), rollbackOuter: true };
  }
  return {
    result: rollbackResult ?? ADAPTER_FAILURE,
    rollbackOuter: false,
  };
}

/**
 * `rollbackAttempt`'s body. It takes the SAME `FOR UPDATE` lock as
 * `transactAttempt`'s transaction, so it waits for one that has begun for that
 * fence; a fence it marks then records nothing, though work that had not yet
 * begun its transaction may still run (`JournalPort.rollbackAttempt`).
 *
 * It deliberately does NOT check `phase`: Memory inspects only the attempt's
 * status (`memory-journal.ts:519-530`) and adding a phase guard changes an
 * observable reason in contract test 18. The 0-row conditional UPDATE is the one
 * place ambiguity is acceptable — "no such attempt" and "not open" are the same
 * reason by the oracle's own mapping.
 */
export async function rollbackAttemptBody(
  client: JournalTxnClient,
  invocationId: InvocationId,
  fence: number,
): Promise<TxnOutcome<JournalResult>> {
  const id = String(invocationId);
  const locked = await client.query(client.sql.lockForRollback, [id]);
  if (locked.rows.length === 0) return refuse("not-found");
  // A settled immediate attempt stays open, and a rollback mark would misstate its writes.
  if (isPresent(locked.rows[0]!["terminalKind"])) return refuse("attempt-not-open");
  const marked = await client.query(client.sql.markAttemptRolledBack, [id, fence]);
  if (marked.rows.length === 0) return refuse("attempt-not-open");
  if (marked.rows.length > 1) return adapterFailure();
  return { commit: true, result: { ok: true, value: undefined } };
}
