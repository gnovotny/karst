/**
 * Durable `JournalPort` on the journal tables of the port's engine, Postgres or SQLite. Design:
 * docs/specs/data.md#invocation-journal.
 * `JournalErr` is closed (16 reasons); `get`/`recover` have no error channel.
 * `copyDurableRecord` is an exact-key check — extra object keys fail
 * `adapter-failure`. No in-process record cache.
 */

import {
  decodeOperationResult,
  decodeTransportTuple,
  decodeTransportValue,
  encodeTransportValue,
  structuralCopyAndFreeze,
  validateCallableContract,
  type ServerCallableContract,
} from "@karst/server-operation";
import {
  copyImmediateTerminal,
  isInvocationId,
  systemFault4723,
  KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  validateAndSanitizePublishedFault,
  validatePublishedHandlerReject,
  type DurableJournalRecord,
  type InvocationId,
  type JournalAcceptRecord,
  type JournalCorrelationClaim,
  type JournalCorrelationRequest,
  type JournalCorrelationResult,
  type JournalAttempt,
  type JournalAttemptTransactionResult,
  type JournalAttemptWork,
  type JournalPort,
  type JournalResult,
  type JournalTerminalOutcome,
  type SanitizedFault,
} from "@karst/server-operation/host";

import {
  ADAPTER_FAILURE,
  journalFailure,
  JOURNAL_WALK_OPTIONS,
  openAttemptBody,
  rollbackAttemptBody,
  journalStatementsOf,
  transactAttemptBody,
  validFence,
  withJournalTxn,
  type JournalTxnClient,
  type TxnOutcome,
} from "./invocation-attempts.js";
import type { DatabasePort } from "./database-port.js";
import type { JournalStatements } from "./invocation-journal-sql.js";
import {
  decodeInvocationCorrelationOwner,
  decodeInvocationCorrelationRequest,
  invocationCorrelationDigest,
} from "./invocation-correlation.js";

export interface InvocationJournalPgOptions {
  /**
   * The database this journal writes, with no ambient access of its own. Write
   * methods run through the ONE transaction template (`withJournalTxn`), and
   * `get`/`recover` through one `readStatement`. The port may not be entered from
   * inside another transaction on the same async path.
   *
   * Query results are written through this port, so the host passes one with
   * `hostWritten: true`, which sets no parameter byte limit.
   */
  readonly database: DatabasePort;
  /**
   * Required sink for divergences that the closed `JournalErr` reason set has no
   * channel for — today exactly one: a duplicate `accept` whose stored envelope
   * differs from the offered one. It is
   * REQUIRED rather than defaulted, because a default no-op would be the silent
   * path the decision exists to forbid.
   *
   * Called OUTSIDE the database transaction, after it settled — it is
   * host-supplied code and must not sit between `begin` and `commit`.
   * If it throws, `accept` answers `adapter-failure`, NOT `duplicate-accept`: a
   * throwing sink means the divergence was not recorded, and answering a clean
   * duplicate would be the silent acceptance the journal forbids.
   */
  readonly reportSystemFault: (fault: SanitizedFault) => void;
}

/**
 * Boot DDL for the two journal tables. Idempotent: safe to re-apply on every
 * host start. Design of record + rationale per column and per CHECK:
 * (applied and probed live before it was written down).
 *
 * A NEW constant rather than an append to renderKarstMetadataDdl, because the
 * at-most-one-open-attempt guarantee is a PARTIAL UNIQUE INDEX and renderKarstMetadataDdl
 * may contain no "create index" (packages/app-host/test/write-stage.test.ts:393).
 * Applied after renderKarstMetadataDdl in `applyBootDdl` (it needs the karst
 * schema). Boot-order is asserted in
 * packages/app-host/test/boot-ddl.test.ts.
 *
 * "create table if not exists" lists every column; a table from an older format is not
 * converged (no "add column"). CHECK constraints use catalog-guarded add-if-missing
 * blocks, so a warm shared database is never exposed to a drop/recreate window while
 * another lane is using it.
 *
 * SCALE DEBT (1): there is deliberately NO scan index. get/recover are
 * primary-key lookups and openAttempt/transactAttempt/rollbackAttempt/settle all
 * reach the row by primary key, so nothing here scans. A future recovery SWEEP
 * over unfinished invocations (where "phase" in ('accepted','attempting')) would
 * want a partial index on ("phase"); a seq scan is fine for V0.1
 * `disposable-local` single-user volume — the same posture and the same reasoning
 * as packages/db/src/shape/projection.ts.
 *
 * SCALE DEBT (2): there is no retention sweeper. "createdAt" exists so that one
 * becomes possible later; without the column retention would be permanently
 * unimplementable. karst.request_records grows
 * unbounded by the same design.
 */
export { INVOCATION_JOURNAL_DDL } from "./invocation-journal-ddl.js";

// ── read-path errors ────────────────────────────────────────────────────────
//
// `get`/`recover` return `DurableJournalRecord | undefined` and have NO error
// channel (`packages/server-operation/src/journal.ts:134-137`). Returning
// `undefined` for a row that exists would be a silent lie ("not found") — the
// exact failure class makes fix-now. So the read path THROWS a named
// error carrying no row data, and the coordinator's `callAdapter` codes it
// (`packages/server-operation/src/execution.ts:232-238` → `readDurable`
// `{ok:false}` → `adapter-failure`).

const INVOCATION_JOURNAL_READ_FAILED = "invocation journal read failed";
const INVOCATION_JOURNAL_CORRUPT = "invocation journal row failed re-validation";

/** Infrastructure failure on the read path. Carries no driver payload. */
export class InvocationJournalReadError extends Error {
  constructor() {
    super(INVOCATION_JOURNAL_READ_FAILED);
    this.name = "InvocationJournalReadError";
  }
}

/**
 * A stored row that no longer re-validates — most concretely a `"terminalFault"`
 * that fails `validateAndSanitizePublishedFault`. The message is a module
 * constant carrying NO row data, so nothing from the database crosses.
 */
export class InvocationJournalCorruptError extends Error {
  constructor() {
    super(INVOCATION_JOURNAL_CORRUPT);
    this.name = "InvocationJournalCorruptError";
  }
}

// ── envelope validation (pure TS; runs BEFORE any connection is acquired) ────

const ACCEPT_KEYS = Object.freeze([
  "callableId",
  "encodedArgs",
  "encodedBinding",
  "invocationId",
  "version",
]);
const SUCCEEDED_KEYS = Object.freeze(["encodedResult", "kind"]);
const FAILED_KEYS = Object.freeze(["fault", "fence", "kind"]);
const REJECTED_KEYS = Object.freeze(["fence", "kind", "reject"]);

const PHASES = new Set<DurableJournalRecord["phase"]>([
  "accepted",
  "attempting",
  "committed",
  "settled",
]);
const ATTEMPT_STATUSES = new Set<JournalAttempt["status"]>(["open", "rolled-back", "committed"]);

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value).sort();
  return keys.length === expected.length && keys.every((key, index) => key === expected[index]);
}

/**
 * `decodeCallableBinding` reconstructed from PUBLIC primitives
 * (for host-surface parity). The real one is an internal module export of
 * `packages/server-operation/src/canonical-codec.ts:252-256`, reachable from no
 * barrel, and `@karst/server-operation` is read-only to this lane.
 *
 * `decodeTransportValue` already refuses contract test 2's
 * `ENCODED_BINDING.replace("\n", "\n ")` non-canonical body before this
 * function reaches the re-encode. The final byte-compare is retained as
 * harmless defense-in-depth and read-side parity: if the decoder or contract
 * validator later admits a value while normalizing its bytes, acceptance still
 * fails closed instead of storing a blob the coordinator would reject.
 */
function decodeBinding(encoded: string): ServerCallableContract | undefined {
  const decoded = decodeTransportValue(encoded, JOURNAL_WALK_OPTIONS);
  if (!decoded.ok) return undefined;
  const checked = validateCallableContract(decoded.value, JOURNAL_WALK_OPTIONS);
  if (!checked.ok) return undefined;
  const reencoded = encodeTransportValue(checked.contract, JOURNAL_WALK_OPTIONS);
  return reencoded.ok && reencoded.encoded === encoded ? checked.contract : undefined;
}

/** `memory-journal.ts:115-159` transcribed, with `decodeBinding` for host-surface parity. */
function copyAcceptRecord(raw: JournalAcceptRecord): JournalAcceptRecord | undefined {
  try {
    const copied = structuralCopyAndFreeze(raw, JOURNAL_WALK_OPTIONS);
    if (copied === null || typeof copied !== "object" || Array.isArray(copied)) {
      return undefined;
    }
    const value = copied as Record<string, unknown>;
    const { requester, ...identity } = value;
    if (!hasExactKeys(identity, ACCEPT_KEYS)) return undefined;
    if (requester !== undefined && requester !== "agent") return undefined;
    if (!isInvocationId(value["invocationId"])) return undefined;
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
    const binding = decodeBinding(value["encodedBinding"]);
    if (
      !binding ||
      binding.callableId !== value["callableId"] ||
      binding.version !== value["version"]
    ) {
      return undefined;
    }
    if (!decodeTransportTuple(value["encodedArgs"], JOURNAL_WALK_OPTIONS).ok) {
      return undefined;
    }
    return value as unknown as JournalAcceptRecord;
  } catch {
    return undefined;
  }
}

const CORRELATION_REQUEST_KEYS = Object.freeze([
  "callableId",
  "encodedArgs",
  "encodedBinding",
  "owner",
  "request",
  "token",
  "user",
  "version",
]);
const CORRELATION_CLAIM_KEYS = Object.freeze([...CORRELATION_REQUEST_KEYS, "invocationId"].sort());

function copyCorrelationRequest<T extends JournalCorrelationRequest>(
  raw: T,
  claim: boolean,
): T | undefined {
  try {
    const value = structuralCopyAndFreeze(raw, JOURNAL_WALK_OPTIONS) as Record<string, unknown>;
    if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
    const { requester, ...request } = value;
    if (
      !hasExactKeys(request, claim ? CORRELATION_CLAIM_KEYS : CORRELATION_REQUEST_KEYS) ||
      (requester !== undefined && (!claim || requester !== "agent"))
    )
      return undefined;
    if (
      typeof value["token"] !== "string" ||
      !/^[0-9a-f]{32}$/.test(value["token"]) ||
      typeof value["owner"] !== "string" ||
      decodeInvocationCorrelationOwner(value["owner"]) === undefined ||
      typeof value["request"] !== "string" ||
      decodeInvocationCorrelationRequest(value["request"]) === undefined ||
      !(value["user"] === null || (typeof value["user"] === "string" && value["user"].length > 0))
    )
      return undefined;
    const record = copyAcceptRecord({
      invocationId: claim
        ? (value["invocationId"] as InvocationId)
        : ("correlation-lookup" as InvocationId),
      callableId: value["callableId"] as string,
      version: value["version"] as string,
      encodedBinding: value["encodedBinding"] as string,
      encodedArgs: value["encodedArgs"] as string,
    });
    return record ? (value as unknown as T) : undefined;
  } catch {
    return undefined;
  }
}

function correlationStatus(
  row: Readonly<Record<string, unknown>>,
  request: JournalCorrelationRequest,
  inserted: boolean,
): JournalCorrelationResult {
  if (
    typeof row["correlation_owner"] !== "string" ||
    decodeInvocationCorrelationOwner(row["correlation_owner"]) === undefined ||
    typeof row["correlation_request"] !== "string" ||
    decodeInvocationCorrelationRequest(row["correlation_request"]) === undefined
  ) {
    return { state: "adapter-failure" };
  }
  // Another user's token is absent to this caller: not a refusal, which would say it exists.
  if (row["correlation_user"] !== request.user) return { state: "unknown" };
  if (
    row["correlation_owner"] !== request.owner ||
    row["correlation_request"] !== request.request ||
    row["callableId"] !== request.callableId ||
    row["version"] !== request.version ||
    row["encodedBinding"] !== request.encodedBinding ||
    row["encodedArgs"] !== request.encodedArgs
  ) {
    return { state: "refused" };
  }
  const invocationId = row["invocationId"];
  if (!isInvocationId(invocationId)) return { state: "adapter-failure" };
  if (row["terminalKind"] !== null) {
    if (
      row["terminalKind"] !== "succeeded" &&
      row["terminalKind"] !== "failed" &&
      row["terminalKind"] !== "rejected" &&
      row["terminalKind"] !== "kept-writes" &&
      row["terminalKind"] !== "outcome-unknown"
    ) {
      return { state: "adapter-failure" };
    }
    return { state: "terminal", invocationId };
  }
  if (row["committedFence"] !== null) return { state: "committed", invocationId };
  if (row["phase"] !== "accepted" && row["phase"] !== "attempting")
    return { state: "adapter-failure" };
  return { state: inserted ? "accepted" : "joined", invocationId };
}

/**
 * `memory-journal.ts:197-266` transcribed. The published failure fault is
 * REBUILT from constants by `validateAndSanitizePublishedFault` — a caller
 * message like `"password=hunter2"` is replaced by `MSG_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN` and
 * `repair.params` is rebound to the locked row's authority.
 */
function copyTerminal(
  raw: JournalTerminalOutcome,
  authority: {
    readonly invocationId: InvocationId;
    readonly expectedFence: number;
  },
):
  | { readonly ok: true; readonly value: JournalTerminalOutcome }
  | { readonly ok: false; readonly reason: "invalid-value" | "invalid-fault" } {
  let copied: unknown;
  try {
    copied = structuralCopyAndFreeze(raw, JOURNAL_WALK_OPTIONS);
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
      !decodeOperationResult(value["encodedResult"], JOURNAL_WALK_OPTIONS).ok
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
      fault: validated.fault,
    }),
  };
}

// ── the read path ─────────────────────────────────────────────────

/*
 * `selectRecord` is ONE statement through the port's `readStatement`, no lock.
 *
 * A single SQL command executes under a single snapshot, including its correlated
 * scalar subquery, so a concurrent commit cannot slip between the record and its
 * attempts. Two `SELECT`s under READ COMMITTED would not have this: measured, 119
 * torn reads in 178 against the same writer this statement read 527 times with 0
 * tears.
 *
 * PAIRED OBLIGATION: read atomicity is necessary, not sufficient. It yields a
 * consistent record only because every writer publishes `"maxFence"` and its
 * attempt row in one transaction; against a non-atomic writer the same statement
 * tore 419 of 621 times.
 *
 * No `FOR UPDATE`/`FOR SHARE`: a reader must never block a writer.
 */

function requireString(row: Readonly<Record<string, unknown>>, key: string): string {
  const value = row[key];
  if (typeof value !== "string") throw new InvocationJournalCorruptError();
  return value;
}

function optionalString(row: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = row[key];
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "string") throw new InvocationJournalCorruptError();
  return value;
}

function optionalFence(row: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const value = row[key];
  if (value === null || value === undefined) return undefined;
  if (!validFence(value)) throw new InvocationJournalCorruptError();
  return value;
}

/** The row with its JSON columns as values. JSON that does not parse is a corrupt row. */
function decodedRecordRow(
  row: Readonly<Record<string, unknown>>,
  sql: JournalStatements,
): Readonly<Record<string, unknown>> {
  try {
    return {
      ...row,
      attempts: sql.decodeJson(row["attempts"]),
      terminalFault: sql.decodeJson(row["terminalFault"]),
    };
  } catch {
    throw new InvocationJournalCorruptError();
  }
}

/**
 * Project one row into the EXACT object `copyDurableRecord` allows.
 *
 * Absent optional keys are OMITTED, never set to `undefined`: the transport
 * walker refuses `undefined` VALUES outright (`transport-walk.ts:18`), so
 * `committedFence: undefined` would throw inside `structuralCopyAndFreeze` and
 * turn the read into `adapter-failure`; and vitest's `not.toHaveProperty` fails
 * on a present-but-undefined key (contract test 6).
 *
 * `"createdAt"`, `"terminalKind"`, `"terminalEncodedResult"`, `"terminalFence"`
 * and `"terminalFault"` are projection INPUTS, never output keys.
 */
function projectRecord(
  invocationId: InvocationId,
  row: Readonly<Record<string, unknown>>,
): DurableJournalRecord {
  const phase = row["phase"];
  if (typeof phase !== "string" || !PHASES.has(phase as DurableJournalRecord["phase"])) {
    throw new InvocationJournalCorruptError();
  }
  const maxFence = row["maxFence"];
  if (typeof maxFence !== "number" || !Number.isSafeInteger(maxFence) || maxFence < 0) {
    throw new InvocationJournalCorruptError();
  }
  const rawAttempts = row["attempts"];
  if (!Array.isArray(rawAttempts)) throw new InvocationJournalCorruptError();
  const attempts = Object.freeze(
    rawAttempts.map((entry): JournalAttempt => {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        throw new InvocationJournalCorruptError();
      }
      const attempt = entry as Record<string, unknown>;
      const fence = attempt["fence"];
      const status = attempt["status"];
      if (
        !validFence(fence) ||
        typeof status !== "string" ||
        !ATTEMPT_STATUSES.has(status as JournalAttempt["status"])
      ) {
        throw new InvocationJournalCorruptError();
      }
      return Object.freeze({
        fence,
        status: status as JournalAttempt["status"],
      });
    }),
  );

  const committedFence = optionalFence(row, "committedFence");
  const encodedResult = optionalString(row, "encodedResult");
  const terminal = projectTerminal(row, invocationId, maxFence);

  return Object.freeze({
    invocationId,
    callableId: requireString(row, "callableId"),
    version: requireString(row, "version"),
    encodedBinding: requireString(row, "encodedBinding"),
    encodedArgs: requireString(row, "encodedArgs"),
    phase: phase as DurableJournalRecord["phase"],
    attempts,
    maxFence,
    ...(committedFence !== undefined ? { committedFence } : {}),
    ...(encodedResult !== undefined ? { encodedResult } : {}),
    ...(terminal !== undefined ? { terminal } : {}),
  });
}

/**
 * The terminal is re-validated on read with the ROW's own authority and the
 * REBUILT fault is published — never the raw `jsonb`. A `message` or extra key
 * injected straight into the column therefore
 * cannot escape; a fault that fails re-validation throws
 * `InvocationJournalCorruptError`, which the coordinator codes as
 * `adapter-failure`.
 */
function projectTerminal(
  row: Readonly<Record<string, unknown>>,
  invocationId: InvocationId,
  maxFence: number,
): JournalTerminalOutcome | undefined {
  const kind = row["terminalKind"];
  if (kind === null || kind === undefined) return undefined;
  if (kind === "succeeded") {
    const encodedResult = row["terminalEncodedResult"];
    if (typeof encodedResult !== "string") {
      throw new InvocationJournalCorruptError();
    }
    return Object.freeze({ kind: "succeeded", encodedResult });
  }
  if (kind === "rejected") {
    const fence = row["terminalFence"];
    if (!validFence(fence)) throw new InvocationJournalCorruptError();
    const reject = validatePublishedHandlerReject(row["terminalFault"]);
    if (reject === undefined) throw new InvocationJournalCorruptError();
    return Object.freeze({ kind: "rejected", fence, reject });
  }
  if (kind === "kept-writes" || kind === "outcome-unknown") {
    // `terminalFault` holds `{fault}` or `{reject}` for kept writes, whichever it carries.
    const stored = row["terminalFault"];
    const terminal = copyImmediateTerminal(
      kind === "outcome-unknown"
        ? { kind, fence: row["terminalFence"], fault: stored }
        : { kind, fence: row["terminalFence"], ...(stored as object) },
      { invocationId: String(invocationId), fence: maxFence },
    );
    if (terminal === undefined) throw new InvocationJournalCorruptError();
    return terminal;
  }
  if (kind !== "failed") throw new InvocationJournalCorruptError();
  const fence = row["terminalFence"];
  if (!validFence(fence)) throw new InvocationJournalCorruptError();
  const validated = validateAndSanitizePublishedFault(row["terminalFault"], {
    invocationId: String(invocationId),
    fence: maxFence,
  });
  if (!validated.ok || validated.fault.code !== KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN) {
    throw new InvocationJournalCorruptError();
  }
  return Object.freeze({ kind: "failed", fence, fault: validated.fault });
}

// ── settle ──────────────────────────────────────────────────────

/**
 * The reason ladder is `memory-journal.ts:541-597` transcribed, evaluated in
 * this EXACT order against the locked snapshot. Reordering any two adjacent
 * lines changes an observable reason code; four of the nineteen contract tests
 * (9, 10, 13, 14) exist to catch exactly that.
 *
 * The distinguishing read is taken FIRST, under `FOR UPDATE`: a
 * `where "phase" <> 'settled'` guard alone returns zero rows for BOTH "no such
 * invocation" and "already settled", and mapping that to either reason is a coin
 * flip.
 */
async function settleBody(
  client: JournalTxnClient,
  invocationId: InvocationId,
  outcome: JournalTerminalOutcome,
): Promise<TxnOutcome<JournalResult<JournalTerminalOutcome>>> {
  const id = String(invocationId);
  const locked = await client.query(client.sql.lockForSettle, [id]);
  if (locked.rows.length === 0) {
    return { commit: false, result: { ok: false, reason: "not-found" } };
  }
  const row = locked.rows[0]!;
  const phase = row["phase"];
  const terminalKind = row["terminalKind"];
  // BEFORE outcome validation (memory-journal.ts:542 precedes :545): settling an
  // already-settled record with a garbage fault answers `already-settled`.
  if ((terminalKind !== null && terminalKind !== undefined) || phase === "settled") {
    return { commit: false, result: { ok: false, reason: "already-settled" } };
  }

  const maxFence = row["maxFence"];
  if (typeof maxFence !== "number" || !Number.isSafeInteger(maxFence)) {
    return { commit: false, result: ADAPTER_FAILURE };
  }
  const copied = copyTerminal(outcome, {
    invocationId,
    expectedFence: maxFence,
  });
  if (!copied.ok) {
    return { commit: false, result: { ok: false, reason: copied.reason } };
  }
  const terminal = copied.value;
  const committedFence = row["committedFence"];
  const encodedResult = row["encodedResult"];

  if ((committedFence !== null && committedFence !== undefined) || phase === "committed") {
    if (terminal.kind !== "succeeded") {
      return {
        commit: false,
        result: { ok: false, reason: "committed-cannot-fail" },
      };
    }
    // Ladder order matters: swap the next two checks and the corruption seam's
    // obligation (16) reports `commit-result-mismatch` instead of
    // `missing-committed-data`.
    if (typeof encodedResult !== "string") {
      return {
        commit: false,
        result: { ok: false, reason: "missing-committed-data" },
      };
    }
    if (terminal.encodedResult !== encodedResult) {
      return {
        commit: false,
        result: { ok: false, reason: "commit-result-mismatch" },
      };
    }
    // I5 (`terminal_shape_ck`) forbids `terminalFence` on a `succeeded`
    // terminal; I6 (`settled_ck`) forbids splitting `phase` and `terminalKind`
    // across two statements, in either order.
    const published = await client.query(client.sql.publishSucceeded, [id, encodedResult]);
    if (published.rows.length !== 1) {
      return { commit: false, result: ADAPTER_FAILURE };
    }
    return {
      commit: true,
      result: {
        ok: true,
        value: Object.freeze({ kind: "succeeded", encodedResult }),
      },
    };
  }

  if (terminal.kind === "succeeded") {
    return { commit: false, result: { ok: false, reason: "not-committed" } };
  }
  if (terminal.fence !== maxFence) {
    return { commit: false, result: { ok: false, reason: "stale-fence" } };
  }
  const attempt = await client.query(client.sql.selectAttemptStatus, [id, terminal.fence]);
  if (attempt.rows.length === 0) {
    return { commit: false, result: { ok: false, reason: "attempt-not-open" } };
  }
  const status = attempt.rows[0]!["status"];
  if (terminal.kind === "kept-writes") {
    if (status !== "open") {
      return { commit: false, result: { ok: false, reason: "attempt-not-open" } };
    }
  } else if (terminal.kind !== "outcome-unknown" && status !== "rolled-back") {
    // The port's refusal to INVENT rollback proof: a live open
    // attempt cannot be settled as failed.
    return {
      commit: false,
      result: { ok: false, reason: "rollback-not-confirmed" },
    };
  }
  // `and "committedFence" is null` makes the guard and CHECK I7 agree; without
  // it a race surfaces as a raw 23514 instead of `committed-cannot-fail`.
  // `$3` is the REBUILT payload, never the caller's object.
  const payload =
    terminal.kind === "rejected"
      ? terminal.reject
      : terminal.kind !== "kept-writes"
        ? terminal.fault
        : "reject" in terminal
          ? { reject: terminal.reject }
          : { fault: terminal.fault };
  const published = await client.query(client.sql.publishFailed, [
    id,
    terminal.fence,
    JSON.stringify(payload),
    terminal.kind,
  ]);
  if (published.rows.length !== 1) {
    return { commit: false, result: ADAPTER_FAILURE };
  }
  return { commit: true, result: { ok: true, value: terminal } };
}

// ── the adapter ─────────────────────────────────────────────────────────────

/**
 * Build the Postgres `JournalPort` over one database port. Write methods run in
 * its transactions and reads as its one-statement reads. Nothing is cached in process.
 */
export function createInvocationJournalPg(options: InvocationJournalPgOptions): JournalPort {
  const { database, reportSystemFault } = options;
  const sql = journalStatementsOf(database);

  const port: JournalPort = {
    async claimCorrelation(raw: JournalCorrelationClaim): Promise<JournalCorrelationResult> {
      const claim = copyCorrelationRequest(raw, true);
      if (!claim) return { state: "invalid-value" };
      const digest = invocationCorrelationDigest(claim.token)!;
      let newClaim = false;
      const run = await withJournalTxn(database, async (client) => {
        // A known token's insert writes nothing, so a refusal of this statement is a new claim's.
        newClaim = true;
        const inserted = await client.query(sql.claimCorrelation, [
          claim.invocationId,
          claim.callableId,
          claim.version,
          claim.encodedBinding,
          claim.encodedArgs,
          digest,
          claim.owner,
          claim.user,
          claim.request,
          claim.requester ?? "person",
        ]);
        newClaim = inserted.rows.length === 1;
        const rows = await client.query(sql.selectCorrelation, [digest]);
        if (rows.rows.length !== 1)
          return {
            commit: false,
            result: { state: "adapter-failure" } as JournalCorrelationResult,
          };
        const result = correlationStatus(rows.rows[0]!, claim, newClaim);
        return { commit: newClaim, result };
      });
      if (run.ran) return run.value;
      // Only a new claim is refused for sure: a known token's invocation may already have committed.
      return newClaim && run.refusal !== undefined
        ? { state: "adapter-failure", refusal: run.refusal }
        : { state: "adapter-failure" };
    },

    async resolveCorrelation(raw: JournalCorrelationRequest): Promise<JournalCorrelationResult> {
      const request = copyCorrelationRequest(raw, false);
      if (!request) return { state: "invalid-value" };
      const run = await withJournalTxn(database, async (client) => {
        const rows = await client.query(sql.selectCorrelation, [
          invocationCorrelationDigest(request.token)!,
        ]);
        if (rows.rows.length === 0)
          return { commit: false, result: { state: "unknown" } as JournalCorrelationResult };
        if (rows.rows.length !== 1)
          return {
            commit: false,
            result: { state: "adapter-failure" } as JournalCorrelationResult,
          };
        return { commit: false, result: correlationStatus(rows.rows[0]!, request, false) };
      });
      return run.ran ? run.value : { state: "adapter-failure" };
    },

    /**
     * A CLAIM, not an upsert:
     * `insert … on conflict do nothing returning` with 0 rows means
     * `duplicate-accept`.
     *
     * Step 0 runs entirely BEFORE the database is reached, which is what makes
     * contract test 2's "and atomic" clause true — nine malformed envelopes each
     * leave `get(id) === undefined`.
     */
    async accept(raw: JournalAcceptRecord): Promise<JournalResult> {
      const record = copyAcceptRecord(raw);
      if (!record) return { ok: false, reason: "invalid-value" };
      const id = String(record.invocationId);
      let newRecord = false;

      const run = await withJournalTxn(database, async (client) => {
        // A known id's insert writes nothing, so a refusal of this statement is a new record's.
        newRecord = true;
        const inserted = await client.query(sql.insertAccepted, [
          id,
          record.callableId,
          record.version,
          record.encodedBinding,
          record.encodedArgs,
          record.requester ?? "person",
        ]);
        newRecord = inserted.rows.length === 1;
        if (newRecord) {
          return {
            commit: true,
            result: {
              result: { ok: true, value: undefined } as JournalResult,
              divergent: false,
            },
          };
        }
        if (inserted.rows.length > 1) {
          return {
            commit: false,
            result: { result: ADAPTER_FAILURE, divergent: false },
          };
        }
        // `on conflict do nothing` WAITS for a concurrent claimant, so the loser
        // sees the winner's committed row.
        const stored = await client.query(sql.selectAccepted, [id]);
        if (stored.rows.length === 0) {
          // The conflicting row vanished — impossible without a bypassing writer.
          return {
            commit: false,
            result: { result: ADAPTER_FAILURE, divergent: false },
          };
        }
        const held = stored.rows[0]!;
        const divergent =
          held["callableId"] !== record.callableId ||
          held["version"] !== record.version ||
          held["encodedBinding"] !== record.encodedBinding ||
          held["encodedArgs"] !== record.encodedArgs;
        return {
          commit: false,
          result: {
            result: { ok: false, reason: "duplicate-accept" } as JournalResult,
            divergent,
          },
        };
      });
      if (!run.ran) return journalFailure(newRecord ? run.refusal : undefined);
      if (!run.value.divergent) return run.value.result;

      // OUTSIDE the frame, after it settled: the sink is
      // host-supplied code and must not sit between `begin` and `commit`. If it
      // throws the divergence was NOT recorded, and answering a clean
      // `duplicate-accept` would be exactly the silent acceptance plan
      // the journal forbids — so the wire answer degrades to the coded floor.
      try {
        reportSystemFault(systemFault4723({ phase: "accept", invocationId: id }));
      } catch {
        return ADAPTER_FAILURE;
      }
      return run.value.result;
    },

    async openAttempt(invocationId: InvocationId): Promise<JournalResult<{ fence: number }>> {
      // memory-journal.ts:367 — a non-id answers `not-found` before any SQL.
      if (!isInvocationId(invocationId)) {
        return { ok: false, reason: "not-found" };
      }
      const run = await withJournalTxn(database, (client) => openAttemptBody(client, invocationId));
      return run.ran ? run.value : journalFailure(run.refusal);
    },

    async transactAttempt(
      invocationId: InvocationId,
      fence: number,
      work: (context: undefined) => Promise<JournalAttemptWork>,
    ): Promise<JournalResult<JournalAttemptTransactionResult>> {
      // Precedence is POSITIONAL and is copied from memory-journal.ts:399-406:
      // `isInvocationId` first (a non-id ⇒ `not-found` whatever the fence), then
      // `validFence`, then `work`. Only then does the database see anything.
      if (!isInvocationId(invocationId)) {
        return { ok: false, reason: "not-found" };
      }
      if (!validFence(fence)) return { ok: false, reason: "invalid-fence" };
      if (typeof work !== "function") {
        return { ok: false, reason: "invalid-value" };
      }
      // `work` gets no database, so it runs before the frame and holds no lock. This unlocked read
      // keeps it from running on a fence that is not open; the frame locks and rechecks, so work
      // that outlived its fence records nothing.
      let current: DurableJournalRecord | undefined;
      try {
        current = await port.get(invocationId);
      } catch {
        return ADAPTER_FAILURE;
      }
      if (current === undefined) return { ok: false, reason: "not-found" };
      if (
        current.phase === "committed" ||
        current.phase === "settled" ||
        current.committedFence !== undefined
      ) {
        return { ok: false, reason: "already-committed" };
      }
      if (current.maxFence !== fence) return { ok: false, reason: "stale-fence" };
      if (current.attempts.find((attempt) => attempt.fence === fence)?.status !== "open") {
        return { ok: false, reason: "attempt-not-open" };
      }
      let settled: PromiseSettledResult<JournalAttemptWork>;
      try {
        settled = { status: "fulfilled", value: await work(undefined) };
      } catch (reason) {
        settled = { status: "rejected", reason };
      }
      const run = await withJournalTxn(database, (client) =>
        transactAttemptBody(client, invocationId, fence, settled),
      );
      return run.ran ? run.value : journalFailure(run.refusal);
    },

    async rollbackAttempt(invocationId: InvocationId, fence: number): Promise<JournalResult> {
      // memory-journal.ts:515-518, same positional order.
      if (!isInvocationId(invocationId)) {
        return { ok: false, reason: "not-found" };
      }
      if (!validFence(fence)) return { ok: false, reason: "invalid-fence" };
      const run = await withJournalTxn(database, (client) =>
        rollbackAttemptBody(client, invocationId, fence),
      );
      return run.ran ? run.value : ADAPTER_FAILURE;
    },

    async settle(
      invocationId: InvocationId,
      outcome: JournalTerminalOutcome,
    ): Promise<JournalResult<JournalTerminalOutcome>> {
      if (!isInvocationId(invocationId)) {
        return { ok: false, reason: "not-found" };
      }
      const run = await withJournalTxn(database, (client) =>
        settleBody(client, invocationId, outcome),
      );
      return run.ran ? run.value : journalFailure(run.refusal);
    },

    async get(invocationId: InvocationId): Promise<DurableJournalRecord | undefined> {
      if (!isInvocationId(invocationId)) return undefined;
      let rows: ReadonlyArray<Readonly<Record<string, unknown>>>;
      try {
        const result = await database.readStatement({
          sql: sql.selectRecord,
          params: [String(invocationId)],
          result: "rows",
        });
        rows = result.rows as ReadonlyArray<Readonly<Record<string, unknown>>>;
      } catch {
        // No driver error crosses the port, on the read path either. Projection
        // runs after this, so corruption stays its own error.
        throw new InvocationJournalReadError();
      }
      // Zero rows is the contract's "not found" (`journal.ts:134`).
      if (rows.length === 0) return undefined;
      if (rows.length > 1) throw new InvocationJournalCorruptError();
      return projectRecord(invocationId, decodedRecordRow(rows[0]!, sql));
    },

    /**
     * `recover` is THE SAME READ as `get`; Memory aliases them and
     * contract test 19 asserts the identity including frozenness. It REPORTS: it
     * performs no write, marks no attempt `rolled-back`, allocates no
     * replacement fence, and applies no timeout, TTL, lease or heartbeat. The
     * `open → rolled-back` transition is performed ONLY by `rollbackAttempt`.
     * Inventing rollback proof is forbidden in terms.
     */
    async recover(invocationId: InvocationId): Promise<DurableJournalRecord | undefined> {
      return port.get(invocationId);
    },
  };

  return port;
}
