/**
 * Request record. One `karst.request_records` row per served
 * request: codes only (`ok` or `{ rejected | aborted }` + KST_ name),
 * never args (only `argsHash`; docs/specs/data.md#request-records-and-pins). `appendRecord` is transaction-agnostic.
 */
import type { SubstrateTxn } from "@karst/db/shape";

/** Per-request resource accounting stamped on the record (metering). */
export interface Meters {
  readonly fuelUsed: number;
  readonly allocUnits: number;
  readonly wallMs: number;
}

/**
 * Who chose the served version — a closed vocabulary, versioned. `preview`: the host ran the request
 * on a server preview's provisional image, whose version `v` names a candidate no save accepted.
 */
export type PinSource = "default" | "policy" | "operator" | "preview";

/**
 * Version-pin provenance.
 * NOT the determinism seeds — those are {@link RequestRecord.pins}. `p` is an unused
 * field reserved for the deleted compile lane's lane-policy pin; nothing sets it. `policyRef` names the
 * pin-policy artifact when `source !== "default"`.
 */
export type RequestPin = { readonly p?: string } & (
  | { readonly source: "default"; readonly policyRef?: undefined }
  | { readonly source: "policy"; readonly policyRef: string }
  | { readonly source: "operator"; readonly policyRef?: undefined }
  | { readonly source: "preview"; readonly policyRef?: undefined }
);

/**
 * One taped boundary crossing, in call order. Reads only; writes are
 * never taped (the data feed carries them). `kind` is a closed one-member
 * vocabulary for now — `"external"` arrives with a later broker.
 */
export interface TapeEntry {
  readonly n: number; // 0-based call order
  readonly kind: "substrate-read";
  readonly entity: string;
  readonly id: string;
  /** Exactly what `fetchRow` returned (null miss taped verbatim). */
  readonly result: Record<string, unknown> | null;
}

/**
 * The request record. `pins` is the sampled determinism seed — the pin
 * invariant: what was SAMPLED/MINTED at serve time is exactly what
 * is RECORDED, so a replay is bit-identical. Grant tokens are plural and retain
 * mint order. `pin` (singular) is the version-pin
 * provenance ({@link RequestPin}) — a different axis entirely. `capture` / `args`
 * / `tape` are the A10 full-capture shapes: absent = args-hash
 * default. `substrateTxn` identifies the transaction that wrote the
 * record, not a commit order (absent on read-only requests). `outcome` is a code, never prose (see
 * {@link serializeOutcome}).
 */
export interface RequestRecord {
  readonly requestId: string;
  readonly tenantId: string;
  readonly route: string;
  readonly v: string;
  readonly pins?: {
    readonly now?: number;
    readonly prngSeed?: string;
    readonly grants?: readonly string[];
  };
  readonly meters: Meters;
  readonly substrateTxn?: SubstrateTxn;
  readonly outcome: "ok" | { readonly rejected: string } | { readonly aborted: string };
  readonly argsHash: string;
  readonly pin?: RequestPin;
  /** Full-capture class marker. Absent = args-hash default. */
  readonly capture?: "full";
  /** Full-capture only: verbatim replay input. */
  readonly args?: unknown;
  /** Full-capture only: ordered substrate-read tape. */
  readonly tape?: readonly TapeEntry[];
}

export interface PreparedRequestRecordWrite {
  readonly __preparedRequestRecordWrite: unique symbol;
}

export type PreparedJsonValue =
  | { readonly kind: "sql-null" }
  | { readonly kind: "json"; readonly value: unknown };

export interface RequestRecordStorageValues {
  readonly requestId: string;
  readonly tenantId: string;
  readonly route: string;
  readonly v: string;
  readonly pins: PreparedJsonValue;
  readonly meters: PreparedJsonValue & { readonly kind: "json" };
  readonly substrateTxn: PreparedJsonValue;
  readonly outcome: string;
  readonly argsHash: string;
  readonly pin: PreparedJsonValue;
  readonly capture: "full" | null;
  readonly tape: PreparedJsonValue;
  readonly args: PreparedJsonValue;
}

export interface RequestRecordStore {
  append(values: PreparedRequestRecordWrite): Promise<void>;
}

const PREPARED_RECORDS = new WeakMap<object, RequestRecordStorageValues>();
const SQL_NULL: PreparedJsonValue = Object.freeze({ kind: "sql-null" });
const DIAGNOSTIC_CODE = /^KST_[A-Z0-9_]+$/;

function recordInvariant(): Error {
  return Object.assign(
    new Error("KST_REQUEST_RECORD_WRITE_FAILED: request record invariant failed"),
    {
      code: "KST_REQUEST_RECORD_WRITE_FAILED" as const,
      fault: "system" as const,
    },
  );
}

function freezeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    for (const entry of value) freezeJson(entry);
    return Object.freeze(value);
  }
  if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) freezeJson(entry);
    return Object.freeze(value);
  }
  return value;
}

function json(value: unknown): PreparedJsonValue & { readonly kind: "json" } {
  let encoded: string | undefined;
  try {
    encoded = JSON.stringify(value);
  } catch {
    throw recordInvariant();
  }
  if (encoded === undefined) throw recordInvariant();
  return Object.freeze({ kind: "json", value: freezeJson(JSON.parse(encoded)) });
}

function optionalJson(value: unknown): PreparedJsonValue {
  return value === undefined ? SQL_NULL : json(value);
}

/**
 * The `karst.request_records` column order (`renderKarstMetadataDdl`). Exported so
 * `appendRecord` and its conformance test share ONE source of truth — the record
 * serialization is asserted against this list, never a hand-copied string.
 *
 * Append-only after `"pin"`: `alter table … add column` appends, so a converged
 * legacy table and a fresh `create table` agree on column order.
 */
export const REQUEST_RECORD_COLUMNS = [
  "requestId",
  "tenantId",
  "route",
  "v",
  "pins",
  "meters",
  "substrateTxn",
  "outcome",
  "argsHash",
  "pin",
  // A10 §10.2 full-capture (doc 60) — after pin so the pin-last legacy
  // convergence and a fresh create agree.
  "capture",
  "tape",
  "args",
] as const;

function requireString(value: unknown): string {
  if (typeof value !== "string") throw recordInvariant();
  return value;
}

function validatedOutcome(outcome: unknown): string {
  if (outcome === "ok") return outcome;
  if (typeof outcome !== "object" || outcome === null) throw recordInvariant();
  if ("rejected" in outcome) {
    if (typeof outcome.rejected !== "string" || !DIAGNOSTIC_CODE.test(outcome.rejected)) {
      throw recordInvariant();
    }
    if ("deny" in outcome) throw recordInvariant();
    return `rejected:${outcome.rejected}`;
  }
  if (
    !("aborted" in outcome) ||
    typeof outcome.aborted !== "string" ||
    !DIAGNOSTIC_CODE.test(outcome.aborted)
  ) {
    throw recordInvariant();
  }
  return `aborted:${outcome.aborted}`;
}

export function prepareRequestRecordWrite(record: RequestRecord): PreparedRequestRecordWrite {
  if (typeof record !== "object" || record === null) throw recordInvariant();
  const capture = record.capture;
  if (capture !== undefined && capture !== "full") throw recordInvariant();
  const values: RequestRecordStorageValues = Object.freeze({
    requestId: requireString(record.requestId),
    tenantId: requireString(record.tenantId),
    route: requireString(record.route),
    v: requireString(record.v),
    pins: optionalJson(record.pins),
    meters: json(record.meters),
    substrateTxn: optionalJson(record.substrateTxn),
    outcome: validatedOutcome(record.outcome),
    argsHash: requireString(record.argsHash),
    pin: optionalJson(record.pin),
    capture: capture ?? null,
    tape: optionalJson(record.tape),
    args: optionalJson(record.args),
  });
  const prepared = Object.freeze({}) as PreparedRequestRecordWrite;
  PREPARED_RECORDS.set(prepared, values);
  return prepared;
}

export function readPreparedRequestRecordWrite(
  prepared: PreparedRequestRecordWrite,
): RequestRecordStorageValues | undefined {
  return PREPARED_RECORDS.get(prepared);
}

/**
 * Serialize `outcome` to the single `text` column value. A success is the bare
 * token `"ok"`; a rejection/abort is `"<kind>:<code>"` where `<code>` is a stable
 * `KST_` diagnostic code. The result is ALWAYS a code token: every segment is a
 * stable code or a fixed enum, so it can never contain a human message, an argument,
 * or whitespace (the "codes, never prose" invariant is structural, not a convention
 * the caller must remember).
 */
export function serializeOutcome(outcome: RequestRecord["outcome"]): string {
  return validatedOutcome(outcome);
}

function legacyJsonb(value: PreparedJsonValue): string | null {
  return value.kind === "sql-null" ? null : JSON.stringify(value.value);
}

/**
 * The positional `values` bound to the `appendRecord` INSERT, in
 * {@link REQUEST_RECORD_COLUMNS} order. Split out so the offline conformance test
 * can assert the row projection WITHOUT a live database.
 */
export function recordValues(record: RequestRecord): readonly unknown[] {
  const prepared = prepareRequestRecordWrite(record);
  const values = readPreparedRequestRecordWrite(prepared)!;
  return [
    values.requestId,
    values.tenantId,
    values.route,
    values.v,
    legacyJsonb(values.pins),
    legacyJsonb(values.meters),
    legacyJsonb(values.substrateTxn),
    values.outcome,
    values.argsHash,
    legacyJsonb(values.pin),
    // capture is plain text (or SQL NULL when absent); tape/args are jsonb.
    values.capture,
    legacyJsonb(values.tape),
    legacyJsonb(values.args),
  ];
}

/** The parameterized INSERT text, derived mechanically from the column list. */
export const APPEND_RECORD_SQL = `insert into karst.request_records (${REQUEST_RECORD_COLUMNS.map(
  (c) => `"${c}"`,
).join(", ")}) values (${REQUEST_RECORD_COLUMNS.map((_, i) => `$${i + 1}`).join(", ")})`;

/**
 * Append one request record. Transaction-agnostic: pass the [write]-stage's
 * in-transaction client to make write + record atomic, or a pooled
 * connection to record a read-only request outside any data transaction.
 *
 * Surfacing rule: a failed record write is KST_REQUEST_RECORD_WRITE_FAILED (an invariant break — every
 * served request must be recorded) and is NEVER swallowed; the caller escalates.
 */
export async function appendRecordToStore(
  store: RequestRecordStore,
  record: RequestRecord,
): Promise<void> {
  await store.append(prepareRequestRecordWrite(record));
}
