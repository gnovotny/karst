import { createMemo, createProjection, createSignal, onCleanup, untrack } from "solid-js";
import type { QueryReference, OptimismDriverV1 } from "./provider.js";
import type {
  DisplayRow,
  OptimisticFault,
  OptimisticViewFault,
  OptimisticListView,
  OptimisticScalarView,
  SubmissionProvenance,
} from "./optimism.js";

type Key = string | number;
type Fields = Record<string, unknown>;
type ResultKeyPath = Readonly<{ path: readonly string[]; optional: boolean }>;

/** Expanded, closed records. The client adapter never passes template callbacks into the fold. */
export type ManagedPredictionV1 =
  | Readonly<{ op: "set"; key: Key; fields: Fields }>
  | Readonly<{ op: "add"; by: number }>
  | Readonly<{ op: "add"; key: Key; field: string; by: number }>
  | Readonly<{ op: "remove"; key: Key }>
  | Readonly<{ op: "insert"; row: Fields; resultKey: ResultKeyPath }>;

export interface ManagedSubmissionV1 {
  readonly token: string;
  readonly submission: number;
  readonly sequence: number;
  readonly mapping: string;
  readonly operations: readonly ManagedPredictionV1[];
}

export type ManagedCoverageRowV1 =
  | Readonly<{ token: string; status: "covered"; result: unknown }>
  | Readonly<{ token: string; status: "uncovered" | "unknown" }>;

/** Value and evidence from one already checked query response, never a Router cache observation. */
export interface ManagedBaseV1 {
  readonly value: unknown;
  readonly head: Readonly<{ streamId: string; position: string }>;
  readonly rosterRevision: number;
  readonly roster: readonly string[];
  readonly coverage: readonly ManagedCoverageRowV1[] | null;
  readonly coverageFault?: Readonly<{
    axis: "coverage-tokens" | "coverage-bytes" | "request-header-bytes";
    actual: number;
    limit: number;
  }>;
}

export interface ManagedOptimisticViewSinkV1 {
  /** Clear the previous query lifetime before accepting a new key or generation. */
  readonly reset: () => void;
  /** Report a template expansion refusal for this view without refusing the action. */
  readonly reportPredictionFault: (
    input: Readonly<{
      mapping: string;
      operation: number;
      reason: ManagedPredictionFaultReasonV1;
      message: string;
    }>,
  ) => void;
  /** Suppress this view's guesses when a complete coverage roster cannot be sent. */
  readonly reportCapacity: (
    input: Readonly<{
      axis: "coverage-tokens" | "coverage-bytes" | "request-header-bytes";
      actual: number;
      limit: number;
    }>,
  ) => void;
  /** True only when this live view enrolled a nonempty, frozen prediction batch. */
  readonly dispatch: (submission: ManagedSubmissionV1) => boolean;
  readonly outcome: (token: string, status: "awaiting-data" | "outcome-unknown" | "failed") => void;
  readonly base: (
    receipt: ManagedBaseV1,
  ) => Readonly<{ accepted: boolean; retired: readonly string[] }>;
}

type RecordState = {
  readonly token: string;
  readonly submission: number;
  readonly sequence: number;
  readonly mapping: string;
  readonly operations: readonly ManagedPredictionV1[];
  status: "pending" | "awaiting-data" | "outcome-unknown";
  suppressed: boolean;
  retired: boolean;
};
type Publication = Readonly<{
  /** True once a paired receipt was accepted; before that the view stays pending. */
  based: boolean;
  value: number | undefined;
  rows: readonly DisplayRow<Fields, Key>[];
  pending: readonly SubmissionProvenance[];
  fault: OptimisticViewFault | null;
}>;

const TOKEN = /^[0-9a-f]{32}$/;
const POSITION = /^(0|[1-9][0-9]*)$/;
const MAX_PREDICTION_BYTES = 65_536;
const MAX_ROSTER = 256;
const encoder = new TextEncoder();
const NO_BASE = Object.freeze({ accepted: false, retired: Object.freeze([]) });
const EMPTY: Publication = Object.freeze({
  based: false,
  value: undefined,
  rows: Object.freeze([]),
  pending: Object.freeze([]),
  fault: null,
});

export type ManagedPredictionFaultReasonV1 =
  | "invalid-record"
  | "invalid-key"
  | "invalid-result-key"
  | "missing-field"
  | "field-type"
  | "non-finite-delta"
  | "numeric-overflow";

class ProjectionError extends TypeError {
  constructor(
    message: string,
    readonly operation: number,
    readonly reason: ManagedPredictionFaultReasonV1,
  ) {
    super(message);
  }
}

function predictionFault(error: unknown, view: string, mapping: string): OptimisticFault {
  const message = error instanceof Error ? error.message : String(error);
  const params = Object.freeze({
    view,
    mapping,
    operation: error instanceof ProjectionError ? error.operation : 0,
    reason: error instanceof ProjectionError ? error.reason : ("invalid-record" as const),
  });
  return Object.freeze({
    code: "KST_OPTIMISTIC_PREDICTION_INVALID",
    message,
    fault: "user",
    params,
    repair: Object.freeze({ id: "fix-optimistic-prediction", params }),
  });
}

function capacityFault(
  view: string,
  actual: number,
  limit: number,
  axis: "prediction-bytes" | "coverage-tokens" | "coverage-bytes" | "request-header-bytes",
): OptimisticFault {
  const params = Object.freeze({ view, axis, actual, limit });
  return Object.freeze({
    code: "KST_OPTIMISTIC_PREDICTION_TOO_LARGE",
    message: `${axis} exceeds ${limit}`,
    fault: "user",
    params,
    repair: Object.freeze({ id: "reduce-optimistic-projection", params }),
  });
}

function evidenceFault(): OptimisticViewFault {
  return Object.freeze({
    code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
    message: "authoritative query producer invariant",
    fault: "system",
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ phase: "adapter", reason: "query-event-nonconforming" }),
    }),
  });
}

function plain(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return Object.freeze(value.map(plain));
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError("managed prediction requires plain data");
  }
  const copy: Fields = {};
  for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (name === "__proto__" || !("value" in descriptor))
      throw new TypeError("managed prediction requires own data fields");
    copy[name] = plain(descriptor.value);
  }
  return Object.freeze(copy);
}

function validKey(value: unknown): value is Key {
  return typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

function keyOf(value: Key): string {
  return `entity:${typeof value}:${String(Object.is(value, -0) ? 0 : value)}`;
}

function snapshotOperations(input: readonly ManagedPredictionV1[]): readonly ManagedPredictionV1[] {
  if (!Array.isArray(input))
    throw new ProjectionError("operations must be an array", 0, "invalid-record");
  const output = input.map((raw, operation): ManagedPredictionV1 => {
    if (raw === null || typeof raw !== "object")
      throw new ProjectionError("invalid operation", operation, "invalid-record");
    if (raw.op === "set") {
      if (!validKey(raw.key))
        throw new ProjectionError("invalid set key", operation, "invalid-key");
      const fields = plain(raw.fields) as Fields;
      if (!isRecord(fields))
        throw new ProjectionError("invalid set fields", operation, "invalid-record");
      return Object.freeze({ op: "set", key: raw.key, fields });
    }
    if (raw.op === "add") {
      if (!Number.isFinite(raw.by))
        throw new ProjectionError("non-finite delta", operation, "non-finite-delta");
      if ("key" in raw) {
        if (!validKey(raw.key))
          throw new ProjectionError("invalid add key", operation, "invalid-key");
        if (typeof raw.field !== "string" || raw.field.length === 0)
          throw new ProjectionError("invalid add field", operation, "missing-field");
        return Object.freeze({ op: "add", key: raw.key, field: raw.field, by: raw.by });
      }
      return Object.freeze({ op: "add", by: raw.by });
    }
    if (raw.op === "remove") {
      if (!validKey(raw.key))
        throw new ProjectionError("invalid remove key", operation, "invalid-key");
      return Object.freeze({ op: "remove", key: raw.key });
    }
    if (raw.op === "insert") {
      const row = plain(raw.row) as Fields;
      if (!isRecord(row))
        throw new ProjectionError("invalid inserted row", operation, "invalid-record");
      const resultKey = raw.resultKey;
      if (
        !resultKey ||
        !Array.isArray(resultKey.path) ||
        resultKey.path.length === 0 ||
        resultKey.path.some(
          (name: unknown) => typeof name !== "string" || name.length === 0 || name === "__proto__",
        ) ||
        typeof resultKey.optional !== "boolean"
      ) {
        throw new ProjectionError("invalid result-key path", operation, "invalid-result-key");
      }
      return Object.freeze({
        op: "insert",
        row,
        resultKey: Object.freeze({
          path: Object.freeze([...resultKey.path]),
          optional: resultKey.optional,
        }),
      });
    }
    throw new ProjectionError("unsupported operation", operation, "invalid-record");
  });
  return Object.freeze(output);
}

function resultKey(result: unknown, path: ResultKeyPath, operation: number): Key | undefined {
  let current = result;
  for (const field of path.path) {
    if (
      current === null ||
      typeof current !== "object" ||
      !Object.prototype.hasOwnProperty.call(current, field)
    ) {
      if (path.optional) return undefined;
      throw new ProjectionError(
        "committed result lacks create key",
        operation,
        "invalid-result-key",
      );
    }
    const descriptor = Object.getOwnPropertyDescriptor(current, field);
    if (!descriptor || !("value" in descriptor))
      throw new ProjectionError(
        "committed result key is not data",
        operation,
        "invalid-result-key",
      );
    current = descriptor.value;
  }
  if (current === undefined && path.optional) return undefined;
  if (!validKey(current))
    throw new ProjectionError("committed create key is invalid", operation, "invalid-result-key");
  return current;
}

function compareHead(a: ManagedBaseV1["head"], b: ManagedBaseV1["head"]): number {
  if (a.streamId !== b.streamId)
    throw new TypeError("managed query stream changed within one view");
  if (!POSITION.test(a.position) || !POSITION.test(b.position))
    throw new TypeError("invalid managed query stream position");
  const left = BigInt(a.position),
    right = BigInt(b.position);
  return left < right ? -1 : left > right ? 1 : 0;
}

function validHead(head: ManagedBaseV1["head"]): boolean {
  return (
    typeof head?.streamId === "string" &&
    head.streamId.length > 0 &&
    head.streamId.length <= 128 &&
    POSITION.test(head.position) &&
    BigInt(head.position) <= (1n << 63n) - 1n
  );
}

function matchingCoverage(receipt: ManagedBaseV1): Map<string, ManagedCoverageRowV1> | null {
  if (
    !Number.isSafeInteger(receipt.rosterRevision) ||
    receipt.rosterRevision < 1 ||
    new Set(receipt.roster).size !== receipt.roster.length ||
    receipt.roster.some((token) => !TOKEN.test(token))
  )
    throw new TypeError("invalid managed coverage roster");
  if (receipt.roster.length > MAX_ROSTER)
    throw new RangeError("managed coverage roster exceeds limit");
  if (receipt.coverage === null) return null;
  if (receipt.coverage.length !== receipt.roster.length)
    throw new TypeError("managed coverage roster mismatch");
  const rows = new Map<string, ManagedCoverageRowV1>();
  for (let i = 0; i < receipt.roster.length; i++) {
    const row = receipt.coverage[i]!;
    if (
      row.token !== receipt.roster[i] ||
      !["covered", "uncovered", "unknown"].includes(row.status)
    ) {
      throw new TypeError("managed coverage roster mismatch");
    }
    if (row.status === "covered" && !Object.prototype.hasOwnProperty.call(row, "result")) {
      throw new TypeError("covered row lacks committed result");
    }
    rows.set(row.token, row);
  }
  return rows;
}

function isRecord(value: unknown): value is Fields {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function checkedBaseValue(value: unknown, key: string | undefined): unknown {
  const copied = plain(value);
  if (key === undefined) {
    if (typeof copied !== "number" || !Number.isFinite(copied))
      throw new TypeError("scalar base must be finite");
  } else {
    if (!Array.isArray(copied)) throw new TypeError("list base must be an array");
    const seen = new Set<string>();
    for (const row of copied) {
      if (!isRecord(row) || !validKey(row[key]))
        throw new TypeError("list base row has no scalar key");
      const identity = keyOf(row[key]);
      if (seen.has(identity)) throw new TypeError("list base has duplicate keys");
      seen.add(identity);
    }
  }
  return copied;
}

/** One live owner. Its driver only supplies checked facts; this is the sole display fold. */
export function createManagedOptimisticView(
  query: QueryReference,
  args: () => readonly unknown[],
  options: { readonly key?: string },
  driver: OptimismDriverV1,
): OptimisticListView<Fields, Key> | OptimisticScalarView {
  // Start the ordinary Router query for loading state. Only paired receipts select display bases.
  const committed = createMemo(() => query(...args()));
  const viewName = query.key;
  const records = new Map<string, RecordState>();
  const aliases = new Map<string, string>();
  let base: ManagedBaseV1 | null = null;
  let fault: OptimisticViewFault | null = null;
  let failedMapping = "managed";
  let live = true;
  let scheduled = false;
  // A receipt the driver delivers while binding (a hydrated or rendered paired read) seeds the
  // initial publication, so the first render shows it. The signal is created after binding, so
  // seeding writes no reactive state inside the component's owned scope.
  let binding = true;
  let seeded = EMPTY;
  let signal: readonly [() => Publication, (next: Publication) => void] | undefined;
  const publication = (): Publication => (signal === undefined ? seeded : signal[0]());
  /** Resolvers of the pending first-base gate (see `based` below). */
  const awaitingBase: Array<(ready: true) => void> = [];
  /** The last published display with a base; held while a new lifetime awaits its base. */
  let shown: Publication | undefined;
  const publish = (next: Publication): void => {
    if (next.based) shown = next;
    if (signal === undefined) seeded = next;
    else signal[1](next);
    if (next.based) for (const ready of awaitingBase.splice(0)) ready(true);
  };

  function pendingEntry(
    record: RecordState,
    operation: number,
    target: Key | string | undefined,
    status: SubmissionProvenance["status"],
  ): SubmissionProvenance {
    return Object.freeze({
      submission: record.submission,
      sequence: record.sequence,
      operation,
      target,
      status,
    });
  }

  function compute(): Publication {
    const active = [...records.values()]
      .filter((record) => !record.retired)
      .sort((a, b) => a.sequence - b.sequence);
    const statuses: SubmissionProvenance[] = [];
    const byRow = new Map<string, SubmissionProvenance[]>();
    const source = base?.value;
    let value: number | undefined;
    const list: Array<{ key: string; id: Key | undefined; data: Fields }> = [];
    if (options.key === undefined) {
      if (source !== undefined) {
        if (typeof source !== "number" || !Number.isFinite(source))
          throw new ProjectionError("scalar base must be finite", 0, "field-type");
        value = source;
      }
    } else if (source !== undefined) {
      if (!Array.isArray(source))
        throw new ProjectionError("list base must be an array", 0, "field-type");
      const seen = new Set<string>();
      for (const [ordinal, raw] of source.entries()) {
        if (!isRecord(raw) || !validKey(raw[options.key]))
          throw new ProjectionError("list base row has no scalar key", ordinal, "invalid-key");
        const id = raw[options.key] as Key;
        const identity = keyOf(id);
        if (seen.has(identity))
          throw new ProjectionError("list base has duplicate keys", ordinal, "invalid-key");
        seen.add(identity);
        const data = { ...raw };
        delete data[options.key];
        list.push({ key: aliases.get(identity) ?? identity, id, data });
      }
    }
    for (const record of active) {
      for (const [operation, op] of record.operations.entries()) {
        failedMapping = record.mapping;
        const target =
          "key" in op
            ? op.key
            : op.op === "insert"
              ? `temporary:${record.sequence}:${operation}`
              : undefined;
        let status: SubmissionProvenance["status"] = record.status;
        if (!record.suppressed) {
          if (options.key === undefined) {
            if (op.op !== "add" || "key" in op)
              throw new ProjectionError("scalar view requires scalar add", operation, "field-type");
            if (value !== undefined) {
              const next = value + op.by;
              if (!Number.isFinite(next))
                throw new ProjectionError(
                  "scalar prediction overflows",
                  operation,
                  "numeric-overflow",
                );
              value = next;
            }
          } else if (op.op === "insert") {
            if (options.key in op.row)
              throw new ProjectionError(
                "insert cannot supply entity key",
                operation,
                "invalid-key",
              );
            list.push({ key: target as string, id: undefined, data: { ...op.row } });
          } else {
            if (op.op === "add" && !("key" in op))
              throw new ProjectionError("list add requires a target", operation, "field-type");
            const index = list.findIndex(
              (row) => row.id !== undefined && keyOf(row.id) === keyOf(op.key),
            );
            if (index < 0) {
              if (op.op === "set" || op.op === "add") status = "target-missing";
            } else {
              const row = list[index]!;
              if (op.op === "set") {
                if (options.key in op.fields)
                  throw new ProjectionError("set cannot edit entity key", operation, "invalid-key");
                Object.assign(row.data, op.fields);
              } else if (op.op === "add") {
                if (op.field === options.key)
                  throw new ProjectionError("add cannot edit entity key", operation, "invalid-key");
                const prior = row.data[op.field];
                if (typeof prior !== "number" || !Number.isFinite(prior))
                  throw new ProjectionError("row field is not finite", operation, "field-type");
                const next = prior + op.by;
                if (!Number.isFinite(next))
                  throw new ProjectionError(
                    "row prediction overflows",
                    operation,
                    "numeric-overflow",
                  );
                row.data[op.field] = next;
              } else if (op.op === "remove") list.splice(index, 1);
            }
          }
        }
        const entry = pendingEntry(record, operation, target, status);
        statuses.push(entry);
        if (!record.suppressed && options.key !== undefined && target !== undefined) {
          const identity = op.op === "insert" ? (target as string) : keyOf(target as Key);
          const entries = byRow.get(identity) ?? [];
          entries.push(entry);
          byRow.set(identity, entries);
        }
      }
    }
    const displayRows = list.map((row) => {
      const submissions =
        row.id === undefined ? (byRow.get(row.key) ?? []) : (byRow.get(keyOf(row.id)) ?? []);
      return Object.freeze({
        key: row.key,
        id: row.id,
        data: Object.freeze(row.data),
        provisional: row.id === undefined || submissions.length > 0,
        submissions: Object.freeze([...submissions]),
      });
    });
    return Object.freeze({
      based: base !== null,
      value,
      rows: Object.freeze(displayRows),
      pending: Object.freeze(statuses),
      fault,
    });
  }

  function flush() {
    scheduled = false;
    if (!live) return;
    try {
      publish(compute());
    } catch (error) {
      fault =
        error instanceof ProjectionError
          ? predictionFault(error, viewName, failedMapping)
          : evidenceFault();
      // A fault suppresses every guess in this view. Publish the admitted base and statuses together.
      const retained = [...records.values()].map((record) => [record, record.suppressed] as const);
      for (const [record] of retained) record.suppressed = true;
      try {
        publish(compute());
      } finally {
        for (const [record, suppressed] of retained) record.suppressed = suppressed;
      }
    }
  }
  function schedule() {
    if (binding) {
      flush();
      return;
    }
    if (scheduled || !live) return;
    scheduled = true;
    queueMicrotask(flush);
  }

  function suppressPredictions() {
    for (const record of records.values()) record.suppressed = true;
  }

  const sink: ManagedOptimisticViewSinkV1 = Object.freeze({
    reset() {
      if (!live) return;
      base = null;
      records.clear();
      aliases.clear();
      fault = null;
      failedMapping = "managed";
      publish(EMPTY);
    },
    reportPredictionFault(
      input: Parameters<ManagedOptimisticViewSinkV1["reportPredictionFault"]>[0],
    ) {
      if (!live) return;
      if (
        typeof input?.mapping !== "string" ||
        input.mapping.length === 0 ||
        !Number.isSafeInteger(input.operation) ||
        input.operation < 0 ||
        typeof input.message !== "string" ||
        input.message.length === 0 ||
        ![
          "invalid-record",
          "invalid-key",
          "invalid-result-key",
          "missing-field",
          "field-type",
          "non-finite-delta",
          "numeric-overflow",
        ].includes(input.reason)
      ) {
        fault = evidenceFault();
      } else {
        fault = predictionFault(
          new ProjectionError(input.message, input.operation, input.reason),
          viewName,
          input.mapping,
        );
      }
      schedule();
    },
    reportCapacity(input: Parameters<ManagedOptimisticViewSinkV1["reportCapacity"]>[0]) {
      if (!live) return;
      if (
        typeof input?.axis !== "string" ||
        !["coverage-tokens", "coverage-bytes", "request-header-bytes"].includes(input.axis) ||
        !Number.isSafeInteger(input.actual) ||
        input.actual < 0 ||
        !Number.isSafeInteger(input.limit) ||
        input.limit < 1 ||
        input.actual <= input.limit
      ) {
        fault = evidenceFault();
      } else {
        suppressPredictions();
        fault = capacityFault(viewName, input.actual, input.limit, input.axis);
      }
      schedule();
    },
    dispatch(input: ManagedSubmissionV1) {
      if (!live) return false;
      try {
        if (
          !TOKEN.test(input.token) ||
          !Number.isSafeInteger(input.sequence) ||
          input.sequence < 1 ||
          !Number.isSafeInteger(input.submission) ||
          input.submission < 1 ||
          records.has(input.token) ||
          [...records.values()].some((record) => record.sequence === input.sequence)
        ) {
          throw new ProjectionError("invalid managed submission", 0, "invalid-record");
        }
        const operations = snapshotOperations(input.operations);
        if (operations.length === 0) return false;
        const bytes = encoder.encode(JSON.stringify(operations)).length;
        if (bytes > MAX_PREDICTION_BYTES) {
          fault = capacityFault(viewName, bytes, MAX_PREDICTION_BYTES, "prediction-bytes");
          schedule();
          return false;
        }
        records.set(input.token, {
          token: input.token,
          submission: input.submission,
          sequence: input.sequence,
          mapping: input.mapping,
          operations,
          status: "pending",
          suppressed: false,
          retired: false,
        });
        fault = null;
      } catch (error) {
        fault = predictionFault(error, viewName, input.mapping);
        schedule();
        return false;
      }
      schedule();
      return true;
    },
    outcome(token: string, status: "awaiting-data" | "outcome-unknown" | "failed") {
      if (!live) return;
      const record = records.get(token);
      if (!record) return;
      if (status === "failed") records.delete(token);
      else {
        record.status = status;
        if (status === "outcome-unknown") record.suppressed = true;
      }
      schedule();
    },
    base(receipt: ManagedBaseV1) {
      if (!live) return NO_BASE;
      let coverage: Map<string, ManagedCoverageRowV1> | null;
      try {
        if (!validHead(receipt.head)) throw new TypeError("invalid managed query stream head");
        if (receipt.roster.length > MAX_ROSTER) {
          suppressPredictions();
          fault = capacityFault(viewName, receipt.roster.length, MAX_ROSTER, "coverage-tokens");
          schedule();
          return NO_BASE;
        }
        if (
          receipt.coverageFault !== undefined &&
          (!Number.isSafeInteger(receipt.coverageFault.actual) ||
            receipt.coverageFault.actual < 0 ||
            !Number.isSafeInteger(receipt.coverageFault.limit) ||
            receipt.coverageFault.limit < 1 ||
            receipt.coverageFault.actual <= receipt.coverageFault.limit ||
            receipt.coverage !== null ||
            !["coverage-tokens", "coverage-bytes", "request-header-bytes"].includes(
              receipt.coverageFault.axis,
            ))
        ) {
          throw new TypeError("invalid managed coverage capacity evidence");
        }
        coverage = matchingCoverage(receipt);
        if (base !== null && compareHead(receipt.head, base.head) < 0) return NO_BASE;
        if (receipt.coverageFault !== undefined) suppressPredictions();
        const required = [...records.values()].filter(
          (record) => !record.retired && !record.suppressed,
        );
        if (
          required.some((record) => {
            const status = coverage?.get(record.token)?.status;
            return status !== "covered" && status !== "uncovered";
          })
        ) {
          if (receipt.coverageFault)
            fault = capacityFault(
              viewName,
              receipt.coverageFault.actual,
              receipt.coverageFault.limit,
              receipt.coverageFault.axis,
            );
          schedule();
          return NO_BASE;
        }
        // Validate create-key projections before any state change. Existing canonical rows win.
        const candidates: Array<{
          identity: string;
          uiKey: string;
          sequence: number;
          ordinal: number;
        }> = [];
        for (const record of required) {
          const row = coverage?.get(record.token);
          if (row?.status !== "covered") continue;
          for (const [ordinal, op] of record.operations.entries()) {
            if (op.op !== "insert") continue;
            failedMapping = record.mapping;
            const id = resultKey(row.result, op.resultKey, ordinal);
            if (id === undefined) continue;
            candidates.push({
              identity: keyOf(id),
              uiKey: `temporary:${record.sequence}:${ordinal}`,
              sequence: record.sequence,
              ordinal,
            });
          }
        }
        const existing = new Set(
          publication()
            .rows.filter((row) => row.id !== undefined)
            .map((row) => keyOf(row.id!)),
        );
        const nextAliases = new Map(aliases);
        candidates.sort((a, b) => a.sequence - b.sequence || a.ordinal - b.ordinal);
        for (const candidate of candidates) {
          if (!existing.has(candidate.identity) && !nextAliases.has(candidate.identity)) {
            nextAliases.set(candidate.identity, candidate.uiKey);
          }
        }
        // Snapshot the complete value before committing base, retirement and aliases.
        const value = checkedBaseValue(receipt.value, options.key);
        base = Object.freeze({ ...receipt, value });
        aliases.clear();
        for (const [identity, uiKey] of nextAliases) aliases.set(identity, uiKey);
        const retired: string[] = [];
        for (const record of records.values()) {
          if (coverage?.get(record.token)?.status === "covered") {
            retired.push(record.token);
            records.delete(record.token);
          } else if (
            record.suppressed &&
            coverage?.get(record.token)?.status === "uncovered" &&
            record.status !== "outcome-unknown"
          ) {
            record.suppressed = false;
          }
        }
        fault = receipt.coverageFault
          ? capacityFault(
              viewName,
              receipt.coverageFault.actual,
              receipt.coverageFault.limit,
              receipt.coverageFault.axis,
            )
          : coverage === null &&
              records.size > 0 &&
              fault?.code === "KST_OPTIMISTIC_PREDICTION_TOO_LARGE"
            ? fault
            : null;
        schedule();
        return Object.freeze({ accepted: true, retired: Object.freeze(retired) });
      } catch (error) {
        fault =
          error instanceof ProjectionError
            ? predictionFault(error, viewName, failedMapping)
            : evidenceFault();
        schedule();
        return NO_BASE;
      }
    },
  });
  let dispose: () => void;
  try {
    dispose = driver.bindView(query, args, options, sink);
  } finally {
    binding = false;
  }
  if (typeof dispose !== "function")
    throw new TypeError("managed optimism driver must return a disposer");
  onCleanup(() => {
    if (!live) return;
    live = false;
    dispose();
    records.clear();
    aliases.clear();
  });
  const [read, write] = createSignal<Publication>(seeded);
  signal = [
    read,
    (next) => {
      write(() => next);
    },
  ];
  // Before a first base the view stays pending, even when its query has settled; it
  // never displays that query's value. `based` is the native async source of that state: it
  // settles when a base is published. The server has no reactivity, so its async reads re-pull
  // when this promise settles; the browser also recomputes it from the publication. On both sides
  // it is created at the same point, so hydration ids stay aligned, and it serializes `true`.
  // After a lifetime reset it is pending again; like any Solid source that already had a value,
  // it then holds the last published display until the new lifetime's base.
  const based = createMemo(
    () =>
      publication().based ||
      new Promise<true>((ready) => {
        awaitingBase.push(ready);
      }),
  );
  const current = (): Publication => {
    const next = publication();
    if (next.based) return next;
    committed();
    based();
    return shown ?? next;
  };
  // The display rows derive from the same gated publication, so a server render (which derives a
  // projection once, or again only after an async read settles) sees the published base.
  const rows =
    options.key === undefined
      ? undefined
      : createProjection<DisplayRow<Fields, Key>[]>(() => [...current().rows], [], { key: "key" });

  if (rows !== undefined) {
    // The accessor waits exactly as `current()` does but, once based, tracks only the `based`
    // memo, which stays `true` across publications. Tracking the publication itself re-runs a
    // `<For>` over this projection before the projection re-derives: the pass reads the old length
    // and then the new rows (a removed row reads as `undefined`).
    const gate = (): void => {
      if (!untrack(publication).based) committed();
      based();
    };
    return Object.freeze({
      mode: "managed" as const,
      rows: () => {
        gate();
        return rows;
      },
      pending: () => publication().pending,
      fault: () => publication().fault,
    });
  }
  return Object.freeze({
    mode: "managed" as const,
    value: () => current().value,
    pending: () => publication().pending,
    fault: () => publication().fault,
  });
}
