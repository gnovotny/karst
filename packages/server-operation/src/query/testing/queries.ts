/**
 * Substrate-neutral authoritative live-query facet.
 *
 * This module deliberately has no dependency on the query lifecycle that
 * consumes it. The two ports align structurally: a consumer supplies one exact
 * vehicle/generation request and receives only correlated, authoritative,
 * complete results (or lifecycle signals).
 */

export interface QueryFacetFailure {
  readonly code: string;
  /** A facet fails only as `system`; the type admits the user fault a query's failure may carry. */
  readonly fault: "system" | "user";
  readonly message: string;
  readonly retryable: boolean;
  readonly repair?: {
    readonly id: string;
    readonly params?: QueryFacetRepairParams;
  };
}

export type QueryFacetRepairParam =
  | string
  | number
  | boolean
  | null
  | readonly QueryFacetRepairParam[]
  | QueryFacetRepairParams;

export interface QueryFacetRepairParams {
  readonly [key: string]: QueryFacetRepairParam;
}

export interface QueryFacetRequest {
  readonly versionId: string;
  readonly arguments: readonly unknown[];
  readonly encodedArguments: string;
  readonly scope: object;
  readonly generation: number;
}

export interface QueryFacetCorrelation {
  readonly versionId: string;
  readonly encodedArguments: string;
  readonly scope: object;
  readonly generation: number;
}

export interface QueryFacetSnapshot {
  readonly type: "snapshot";
  readonly generation: number;
  readonly authority: "server-committed";
  readonly completeness: "complete";
  readonly value: unknown;
}

/**
 * A delta report carries the complete post-delta result. Consumers never see a
 * partial patch and validate it through the same result contract as a snapshot.
 */
export interface QueryFacetDelta {
  readonly type: "delta";
  readonly generation: number;
  readonly authority: "server-committed";
  readonly completeness: "complete";
  readonly value: unknown;
}

export interface QueryFacetDisconnect {
  readonly type: "disconnect";
  readonly generation: number;
}

export interface QueryFacetTerminalFailure {
  readonly type: "failure";
  readonly generation: number;
  readonly failure: QueryFacetFailure;
}

export interface QueryFacetClose {
  readonly type: "close";
  readonly generation: number;
}

export type QueryFacetEvent =
  | QueryFacetSnapshot
  | QueryFacetDelta
  | QueryFacetDisconnect
  | QueryFacetTerminalFailure
  | QueryFacetClose;

export interface QueryFacetSink {
  readonly publish: (event: QueryFacetEvent) => void;
}

export interface QueryFacetSubscription {
  /** Idempotent; correctness must still be fenced by the consumer. */
  readonly dispose: () => void;
}

export interface QueryFacet {
  readonly open: (request: QueryFacetRequest, sink: QueryFacetSink) => QueryFacetSubscription;
}

export type QueryFacetReport =
  | (QueryFacetCorrelation & {
      readonly type: "snapshot" | "delta";
      readonly authority: "server-committed";
      readonly completeness: "complete";
      readonly value: unknown;
    })
  | (QueryFacetCorrelation & {
      readonly type: "disconnect";
    })
  | (QueryFacetCorrelation & {
      readonly type: "failure";
      readonly failure: QueryFacetFailure;
    })
  | (QueryFacetCorrelation & {
      readonly type: "close";
    });

/** Backward-compatible Memory adapter name. */
export type MemoryQueryReport = QueryFacetReport;

export type QueryFacetPrimaryKeyValue = string | number | boolean;

export interface QueryFacetSchemaPrimaryKey {
  /** The adapter obtains these columns from its table schema. */
  readonly source: "schema-primary-key";
  readonly fields: readonly string[];
}

interface QueryFacetSchemaOrder<Row> {
  /** Semantic primary ordering committed by the query version. */
  readonly compare: (left: Row, right: Row) => number;
  /**
   * Stable, unique tie-breaker metadata derived from the table schema.
   * Adapters must not choose a substrate-natural or caller-invented tie.
   */
  readonly primaryKey: QueryFacetSchemaPrimaryKey;
  readonly tieBreaker?: never;
}

interface LegacyQueryFacetOrder<Row> {
  readonly compare: (left: Row, right: Row) => number;
  readonly primaryKey?: never;
  /**
   * Compatibility for already-landed callers. New adapter fixtures must
   * use `primaryKey`; the shared query contract never exercises this escape.
   */
  readonly tieBreaker: (row: Row) => string | number;
}

export type QueryFacetOrder<Row> = QueryFacetSchemaOrder<Row> | LegacyQueryFacetOrder<Row>;

/** Backward-compatible Memory adapter name. */
export type MemoryQueryOrder<Row> = QueryFacetOrder<Row>;

export type QueryFacetOrderedChange<Row> =
  | { readonly type: "replace"; readonly rows: readonly Row[] }
  | { readonly type: "upsert"; readonly row: Row }
  | {
      readonly type: "remove";
      readonly primaryKey: readonly QueryFacetPrimaryKeyValue[];
    }
  | {
      /** Compatibility; new adapters remove by schema primary key. */
      readonly type: "remove";
      readonly tieBreaker: string | number;
    };

/** Backward-compatible Memory adapter name. */
export type MemoryOrderedChange<Row> = QueryFacetOrderedChange<Row>;

interface MemorySubscriptionRecord {
  readonly request: QueryFacetRequest;
  readonly sink: QueryFacetSink;
  value: unknown;
  orderedRows: readonly unknown[] | undefined;
  disconnected: boolean;
  terminalFailure: boolean;
  disposed: boolean;
  closeSuppressed: boolean;
}

const INVALID_COPY = Symbol("invalid-query-facet-copy");

/**
 * Offline reference realization of the authoritative facet.
 *
 * Values live only with active producer subscriptions. Final disposal erases
 * the generation-local result, so this adapter is not a retained client cache.
 * Test/server code mutates it only through committed reports.
 */
export class MemoryQueryFacet implements QueryFacet {
  #records = new Set<MemorySubscriptionRecord>();
  #retiredScopes = new WeakSet<object>();

  readonly open = (request: QueryFacetRequest, sink: QueryFacetSink): QueryFacetSubscription => {
    if (!validRequest(request) || !validSink(sink)) {
      throw new TypeError("invalid query facet attachment");
    }
    if (this.#retiredScopes.has(request.scope)) {
      throw new TypeError("retired query facet scope");
    }
    const copiedArguments = copyAndFreeze(request.arguments);
    if (copiedArguments === INVALID_COPY) {
      throw new TypeError("invalid query facet arguments");
    }
    const record: MemorySubscriptionRecord = {
      request: Object.freeze({
        versionId: request.versionId,
        arguments: copiedArguments as readonly unknown[],
        encodedArguments: request.encodedArguments,
        scope: request.scope,
        generation: request.generation,
      }),
      sink,
      value: undefined,
      orderedRows: undefined,
      disconnected: false,
      terminalFailure: false,
      disposed: false,
      closeSuppressed: false,
    };
    this.#records.add(record);

    return Object.freeze({
      dispose: () => {
        if (record.disposed) {
          record.closeSuppressed = true;
          return;
        }
        record.disposed = true;
        record.value = undefined;
        record.orderedRows = undefined;
        this.#records.delete(record);
      },
    });
  };

  /**
   * Accept a low-level adapter report. The public union makes provisional or
   * incomplete data inexpressible, and runtime validation refuses hostile JS.
   */
  report(report: QueryFacetReport): boolean {
    if (!validCorrelation(report)) return false;
    const records = this.#matching(report);
    if (records.length === 0) return false;

    if (report.type === "snapshot" || report.type === "delta") {
      if (report.authority !== "server-committed" || report.completeness !== "complete") {
        return false;
      }
      const value = copyAndFreeze(report.value);
      if (value === INVALID_COPY) return false;
      for (const record of records) {
        if (record.disposed) continue;
        record.value = value;
        record.orderedRows = Array.isArray(value) ? value : undefined;
        record.disconnected = false;
        record.terminalFailure = false;
        record.sink.publish(
          Object.freeze({
            type: report.type,
            generation: record.request.generation,
            authority: "server-committed" as const,
            completeness: "complete" as const,
            value,
          }),
        );
      }
      return true;
    }

    if (report.type === "disconnect") {
      for (const record of records) {
        if (record.disposed) continue;
        record.disconnected = true;
        record.sink.publish(
          Object.freeze({
            type: "disconnect" as const,
            generation: record.request.generation,
          }),
        );
      }
      return true;
    }

    if (report.type === "failure") {
      const failure = copyFailure(report.failure);
      if (failure === undefined) return false;
      for (const record of records) {
        if (record.disposed) continue;
        record.terminalFailure = true;
        record.sink.publish(
          Object.freeze({
            type: "failure" as const,
            generation: record.request.generation,
            failure,
          }),
        );
      }
      return true;
    }

    if (report.type !== "close") return false;
    return this.#closeRecords(records);
  }

  commitSnapshot(correlation: QueryFacetCorrelation, value: unknown): boolean {
    return this.report({
      ...correlation,
      type: "snapshot",
      authority: "server-committed",
      completeness: "complete",
      value,
    });
  }

  commitDelta(correlation: QueryFacetCorrelation, completeValue: unknown): boolean {
    return this.report({
      ...correlation,
      type: "delta",
      authority: "server-committed",
      completeness: "complete",
      value: completeValue,
    });
  }

  disconnect(correlation: QueryFacetCorrelation): boolean {
    return this.report({ ...correlation, type: "disconnect" });
  }

  fail(correlation: QueryFacetCorrelation, failure: QueryFacetFailure): boolean {
    return this.report({ ...correlation, type: "failure", failure });
  }

  close(correlation: QueryFacetCorrelation): boolean {
    return this.report({ ...correlation, type: "close" });
  }

  /**
   * Permanently retire one opaque host scope identity. Every version and
   * generation under that exact scope is fenced before any close sink runs.
   */
  retireScope(scope: object): boolean {
    if (scope === null || typeof scope !== "object" || this.#retiredScopes.has(scope)) {
      return false;
    }
    this.#retiredScopes.add(scope);
    const records = [...this.#records].filter(
      (record) => !record.disposed && record.request.scope === scope,
    );
    this.#closeRecords(records);
    return true;
  }

  /**
   * Reconnect an exact generation. A matching active generation may recover
   * only from its own authoritative complete value.
   */
  reconnect(correlation: QueryFacetCorrelation): boolean {
    if (!validCorrelation(correlation)) return false;
    const records = this.#matching(correlation).filter(
      (record) => record.disconnected && !record.terminalFailure && record.value !== undefined,
    );
    if (records.length === 0) return false;
    for (const record of records) {
      if (record.disposed) continue;
      record.disconnected = false;
      record.sink.publish(
        Object.freeze({
          type: "snapshot" as const,
          generation: record.request.generation,
          authority: "server-committed" as const,
          completeness: "complete" as const,
          value: record.value,
        }),
      );
    }
    return true;
  }

  /**
   * Apply a server-side ordered change and report the complete post-delta
   * collection. Primary ties are resolved only by the stable unique key.
   */
  applyOrderedDelta<Row>(
    correlation: QueryFacetCorrelation,
    change: QueryFacetOrderedChange<Row>,
    order: QueryFacetOrder<Row>,
  ): boolean {
    if (!validCorrelation(correlation)) return false;
    const records = this.#matching(correlation);
    if (records.length === 0) return false;

    // Production opens one producer per generation. The shared suite may
    // stress multiple subscribers; every active record must first receive a
    // complete snapshot/replace before incremental upsert/remove reports.
    const nextByRecord: Array<{
      readonly record: MemorySubscriptionRecord;
      readonly rows: readonly Row[];
    }> = [];
    for (const record of records) {
      let rows: Row[];
      if (change.type === "replace") {
        rows = [...change.rows];
      } else {
        if (record.orderedRows === undefined) return false;
        rows = [...(record.orderedRows as readonly Row[])];
        const target = stableKeyForChange(order, change);
        if (target === undefined) return false;
        const index = rows.findIndex((row) => stableKeyForRow(order, row)?.encoded === target);
        if (change.type === "remove") {
          if (index >= 0) rows.splice(index, 1);
        } else if (index >= 0) {
          rows[index] = change.row;
        } else {
          rows.push(change.row);
        }
      }
      const ordered = orderAndFreeze(rows, order);
      if (ordered === undefined) return false;
      nextByRecord.push({ record, rows: ordered });
    }

    for (const next of nextByRecord) {
      if (next.record.disposed) continue;
      next.record.value = next.rows;
      next.record.orderedRows = next.rows;
      next.record.disconnected = false;
      next.record.terminalFailure = false;
      next.record.sink.publish(
        Object.freeze({
          type: "delta" as const,
          generation: next.record.request.generation,
          authority: "server-committed" as const,
          completeness: "complete" as const,
          value: next.rows,
        }),
      );
    }
    return true;
  }

  #closeRecords(records: readonly MemorySubscriptionRecord[]): boolean {
    if (records.length === 0) return false;
    // Fence the complete generation/scope set before invoking any sink. Keep
    // owner disposal distinct so a sibling disposed re-entrantly is skipped.
    for (const record of records) {
      record.disposed = true;
      record.closeSuppressed = false;
      record.value = undefined;
      record.orderedRows = undefined;
      record.disconnected = false;
      record.terminalFailure = false;
      this.#records.delete(record);
    }
    for (const record of records) {
      if (record.closeSuppressed) continue;
      record.sink.publish(
        Object.freeze({
          type: "close" as const,
          generation: record.request.generation,
        }),
      );
    }
    return true;
  }

  #matching(correlation: QueryFacetCorrelation): MemorySubscriptionRecord[] {
    return [...this.#records].filter(
      (record) =>
        !record.disposed &&
        // Scope is an opaque host-minted identity, matched only by identity.
        record.request.scope === correlation.scope &&
        record.request.versionId === correlation.versionId &&
        record.request.encodedArguments === correlation.encodedArguments &&
        record.request.generation === correlation.generation,
    );
  }
}

function validRequest(value: unknown): value is QueryFacetRequest {
  if (!validCorrelation(value)) return false;
  const request = value as QueryFacetRequest;
  return Array.isArray(request.arguments);
}

function validCorrelation(value: unknown): value is QueryFacetCorrelation {
  if (value === null || typeof value !== "object") return false;
  const correlation = value as QueryFacetCorrelation;
  return (
    typeof correlation.versionId === "string" &&
    correlation.versionId.length > 0 &&
    typeof correlation.encodedArguments === "string" &&
    correlation.scope !== null &&
    typeof correlation.scope === "object" &&
    Number.isSafeInteger(correlation.generation) &&
    correlation.generation > 0
  );
}

function validSink(value: unknown): value is QueryFacetSink {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as QueryFacetSink).publish === "function"
  );
}

function copyFailure(value: unknown): QueryFacetFailure | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const failure = value as QueryFacetFailure;
  if (
    typeof failure.code !== "string" ||
    failure.fault !== "system" ||
    typeof failure.message !== "string" ||
    typeof failure.retryable !== "boolean"
  ) {
    return undefined;
  }
  const repair = failure.repair === undefined ? undefined : copyAndFreeze(failure.repair);
  if (
    repair === INVALID_COPY ||
    (repair !== undefined &&
      (repair === null ||
        typeof repair !== "object" ||
        typeof (repair as { readonly id?: unknown }).id !== "string"))
  ) {
    return undefined;
  }
  return Object.freeze({
    code: failure.code,
    fault: "system",
    message: failure.message,
    retryable: failure.retryable,
    ...(repair === undefined
      ? {}
      : {
          repair: repair as {
            readonly id: string;
            readonly params?: QueryFacetRepairParams;
          },
        }),
  });
}

function orderAndFreeze<Row>(
  input: readonly Row[],
  order: QueryFacetOrder<Row>,
): readonly Row[] | undefined {
  const keyed: Array<{
    readonly row: Row;
    readonly stable: QueryFacetStableKey;
  }> = [];
  const seen = new Set<string>();
  try {
    for (const row of input) {
      const stable = stableKeyForRow(order, row);
      if (stable === undefined || seen.has(stable.encoded)) {
        return undefined;
      }
      seen.add(stable.encoded);
      keyed.push({ row, stable });
    }
    keyed.sort((left, right) => {
      const primary = order.compare(left.row, right.row);
      if (!Number.isFinite(primary)) {
        throw new TypeError("non-finite query ordering");
      }
      if (primary < 0) return -1;
      if (primary > 0) return 1;
      return compareStableKeys(left.stable, right.stable);
    });
  } catch {
    return undefined;
  }
  const copied = copyAndFreeze(keyed.map(({ row }) => row));
  return copied === INVALID_COPY ? undefined : (copied as readonly Row[]);
}

interface QueryFacetStableKey {
  readonly encoded: string;
  readonly values: readonly QueryFacetPrimaryKeyValue[];
}

function stableKeyForRow<Row>(
  order: QueryFacetOrder<Row>,
  row: Row,
): QueryFacetStableKey | undefined {
  if (order.primaryKey !== undefined) {
    const descriptor = order.primaryKey;
    if (
      descriptor.source !== "schema-primary-key" ||
      !Array.isArray(descriptor.fields) ||
      descriptor.fields.length === 0 ||
      new Set(descriptor.fields).size !== descriptor.fields.length ||
      row === null ||
      typeof row !== "object" ||
      Array.isArray(row)
    ) {
      return undefined;
    }
    const values: QueryFacetPrimaryKeyValue[] = [];
    for (const field of descriptor.fields) {
      if (
        typeof field !== "string" ||
        field.length === 0 ||
        !Object.prototype.hasOwnProperty.call(row, field)
      ) {
        return undefined;
      }
      const value = (row as Record<string, unknown>)[field];
      if (!validPrimaryKeyValue(value)) return undefined;
      values.push(normalizePrimaryKeyValue(value));
    }
    return {
      encoded: encodePrimaryKey(values),
      values,
    };
  }
  if (order.tieBreaker === undefined) return undefined;
  try {
    const value = order.tieBreaker(row);
    const encoded = tieKey(value);
    return encoded === undefined
      ? undefined
      : { encoded, values: [normalizePrimaryKeyValue(value)] };
  } catch {
    return undefined;
  }
}

function stableKeyForChange<Row>(
  order: QueryFacetOrder<Row>,
  change: Exclude<QueryFacetOrderedChange<Row>, { readonly type: "replace" }>,
): string | undefined {
  if (change.type === "upsert") {
    return stableKeyForRow(order, change.row)?.encoded;
  }
  if ("primaryKey" in change) {
    if (
      order.primaryKey === undefined ||
      change.primaryKey.length !== order.primaryKey.fields.length ||
      change.primaryKey.some((value) => !validPrimaryKeyValue(value))
    ) {
      return undefined;
    }
    return encodePrimaryKey(change.primaryKey.map(normalizePrimaryKeyValue));
  }
  return tieKey(change.tieBreaker);
}

function compareStableKeys(left: QueryFacetStableKey, right: QueryFacetStableKey): number {
  for (let index = 0; index < left.values.length; index++) {
    const leftValue = left.values[index]!;
    const rightValue = right.values[index]!;
    const leftType = primaryKeyTypeRank(leftValue);
    const rightType = primaryKeyTypeRank(rightValue);
    if (leftType !== rightType) return leftType - rightType;
    if (leftValue < rightValue) return -1;
    if (leftValue > rightValue) return 1;
  }
  return left.values.length - right.values.length;
}

function primaryKeyTypeRank(value: QueryFacetPrimaryKeyValue): number {
  return typeof value === "boolean" ? 0 : typeof value === "number" ? 1 : 2;
}

function validPrimaryKeyValue(value: unknown): value is QueryFacetPrimaryKeyValue {
  return (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function normalizePrimaryKeyValue(value: QueryFacetPrimaryKeyValue): QueryFacetPrimaryKeyValue {
  return typeof value === "number" && Object.is(value, -0) ? 0 : value;
}

function encodePrimaryKey(values: readonly QueryFacetPrimaryKeyValue[]): string {
  return JSON.stringify(values.map((value) => [typeof value, value]));
}

function tieKey(value: string | number | undefined): string | undefined {
  if (typeof value === "string") return `s:${value}`;
  if (typeof value === "number" && Number.isFinite(value)) {
    return `n:${Object.is(value, -0) ? 0 : value}`;
  }
  return undefined;
}

function copyAndFreeze(value: unknown, ancestors = new Set<object>()): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : INVALID_COPY;
  }
  if (typeof value !== "object") return INVALID_COPY;
  if (ancestors.has(value)) return INVALID_COPY;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const result: unknown[] = [];
      for (const item of value) {
        const copied = copyAndFreeze(item, ancestors);
        if (copied === INVALID_COPY) return INVALID_COPY;
        result.push(copied);
      }
      return Object.freeze(result);
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      return INVALID_COPY;
    }
    const result: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(value)) {
      const copied = copyAndFreeze((value as Record<string, unknown>)[key], ancestors);
      if (copied === INVALID_COPY) return INVALID_COPY;
      result[key] = copied;
    }
    return Object.freeze(result);
  } finally {
    ancestors.delete(value);
  }
}
