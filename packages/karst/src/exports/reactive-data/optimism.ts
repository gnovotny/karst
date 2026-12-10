import {
  createEffect,
  createMemo,
  createOptimistic,
  createOptimisticStore,
  createSignal,
  getOwner,
  onCleanup,
} from "solid-js";
import type { Action } from "@solidjs/router";
import { selectedProvider, type QueryReference } from "./provider.js";
import { createManagedOptimisticView } from "./managed-optimism.js";

type Key = string | number;
type Fields = Record<string, unknown>;
export type Prediction<K extends Key = Key, Row extends Fields = Fields, Result = unknown> =
  | { readonly op: "set"; readonly key: K; readonly fields: Partial<Row> }
  | { readonly op: "add"; readonly by: number }
  | { readonly op: "add"; readonly key: K; readonly field: keyof Row & string; readonly by: number }
  | { readonly op: "remove"; readonly key: K }
  | {
      readonly op: "insert";
      readonly row: Row;
      readonly resultKey: (result: Result) => K | undefined;
    };

export type SubmissionProvenance = Readonly<{
  submission: number;
  sequence: number;
  operation: number;
  target: Key | string | undefined;
  status: "native-held" | "pending" | "awaiting-data" | "outcome-unknown" | "target-missing";
}>;

export type OptimisticPredictionRepairParams = Readonly<{
  view: string;
  mapping: string;
  operation: number;
  reason:
    | "invalid-record"
    | "invalid-key"
    | "invalid-result-key"
    | "missing-field"
    | "field-type"
    | "non-finite-delta"
    | "numeric-overflow";
  field?: string;
}>;
export type OptimisticCapacityRepairParams = Readonly<{
  view: string;
  axis:
    | "owner-records"
    | "session-records"
    | "prediction-bytes"
    | "coverage-tokens"
    | "coverage-bytes"
    | "request-header-bytes";
  actual: number;
  limit: number;
}>;
export type OptimisticFault = Readonly<
  | {
      code: "KST_OPTIMISTIC_PREDICTION_INVALID";
      message: string;
      fault: "user";
      params: OptimisticPredictionRepairParams;
      repair: { id: "fix-optimistic-prediction"; params: OptimisticPredictionRepairParams };
    }
  | {
      code: "KST_OPTIMISTIC_PREDICTION_TOO_LARGE";
      message: string;
      fault: "user";
      params: OptimisticCapacityRepairParams;
      repair: { id: "reduce-optimistic-projection"; params: OptimisticCapacityRepairParams };
    }
>;

/** A managed query receipt failed the checked producer/adapter contract. */
export type ManagedEvidenceFault = Readonly<{
  code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN";
  message: "authoritative query producer invariant";
  fault: "system";
  params?: never;
  repair: {
    id: "report-system-fault";
    params: {
      phase: "adapter";
      reason: "query-event-nonconforming";
    };
  };
}>;
export type OptimisticViewFault = OptimisticFault | ManagedEvidenceFault;

export type DisplayRow<
  Row extends object,
  K extends Key,
  KeyField extends keyof Row = never,
> = Readonly<{
  key: string;
  id: K | undefined;
  data: Omit<Row, KeyField>;
  provisional: boolean;
  submissions: readonly SubmissionProvenance[];
}>;

export type OptimisticListView<
  Row extends object,
  K extends Key,
  KeyField extends keyof Row = never,
> = Readonly<{
  mode: "native" | "managed";
  rows: () => readonly DisplayRow<Row, K, KeyField>[];
  pending: () => readonly SubmissionProvenance[];
  fault: () => OptimisticViewFault | null;
}>;

export type OptimisticScalarView = Readonly<{
  mode: "native" | "managed";
  value: () => number | undefined;
  pending: () => readonly SubmissionProvenance[];
  fault: () => OptimisticViewFault | null;
}>;

type Update<Args extends unknown[], Result> = Readonly<{
  query: QueryReference;
  args: (args: Args) => readonly unknown[];
  predict: (args: Args) => readonly Prediction<Key, Fields, Result>[];
}>;

type ActionLike<Args extends unknown[]> = Action<Args, unknown, Args>;
type QueryRow<Q extends QueryReference> =
  Awaited<ReturnType<Q>> extends readonly (infer Row)[] ? Extract<Row, object> : never;
type NativePrediction = Prediction<Key, Fields, any>;
type NativeRecord = {
  sequence: number;
  operations: readonly NativePrediction[];
  held: () => boolean;
};
type NativeView = {
  query: QueryReference;
  keyFor: string;
  submit: (sequence: number, operations: readonly NativePrediction[], mapping: string) => void;
  fail: (fault: OptimisticFault) => void;
};

const OPTIMISM_METADATA = Symbol.for("karst.reactive-data.optimism.v1");
const activeViews = new Set<NativeView>();
let nextSequence = 0;

class PredictionError extends TypeError {
  constructor(
    message: string,
    readonly operation: number,
    readonly reason: OptimisticPredictionRepairParams["reason"] = "invalid-record",
  ) {
    super(message);
  }
}
class CapacityError extends RangeError {
  constructor(
    message: string,
    readonly axis: OptimisticCapacityRepairParams["axis"],
    readonly actual: number,
    readonly limit: number,
  ) {
    super(message);
  }
}

function fault(error: unknown, view: string, mapping: string): OptimisticFault {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof CapacityError) {
    const params = Object.freeze({
      view,
      axis: error.axis,
      actual: error.actual,
      limit: error.limit,
    });
    return Object.freeze({
      code: "KST_OPTIMISTIC_PREDICTION_TOO_LARGE",
      message,
      fault: "user",
      params,
      repair: Object.freeze({ id: "reduce-optimistic-projection", params }),
    });
  }
  const params = Object.freeze({
    view,
    mapping,
    operation: error instanceof PredictionError ? error.operation : 0,
    reason: error instanceof PredictionError ? error.reason : ("invalid-record" as const),
  });
  return Object.freeze({
    code: "KST_OPTIMISTIC_PREDICTION_INVALID",
    message,
    fault: "user",
    params,
    repair: Object.freeze({ id: "fix-optimistic-prediction", params }),
  });
}

function copyData(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return Object.freeze(value.map(copyData));
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError("prediction fields must contain plain data");
  }
  const output: Record<string, unknown> = {};
  for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (!("value" in descriptor) || name === "__proto__") {
      throw new TypeError("prediction fields must contain own data properties");
    }
    output[name] = copyData(descriptor.value);
  }
  return Object.freeze(output);
}

function validKey(value: unknown): value is Key {
  return typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

function snapshotPredictions(input: readonly NativePrediction[]): readonly NativePrediction[] {
  if (!Array.isArray(input)) throw new PredictionError("predict must return an array", 0);
  const operations = input.map((raw, operation): NativePrediction => {
    try {
      if (raw === null || typeof raw !== "object") throw new TypeError("invalid prediction");
      switch (raw.op) {
        case "set": {
          if (
            !validKey(raw.key) ||
            raw.fields === null ||
            typeof raw.fields !== "object" ||
            Array.isArray(raw.fields)
          ) {
            throw new TypeError("set requires a key and plain fields");
          }
          return Object.freeze({ op: "set", key: raw.key, fields: copyData(raw.fields) as Fields });
        }
        case "add": {
          if (
            !Number.isFinite(raw.by) ||
            ("key" in raw && !validKey(raw.key)) ||
            ("key" in raw && (typeof raw.field !== "string" || raw.field.length === 0))
          ) {
            throw new TypeError("add requires a finite delta and valid target");
          }
          return Object.freeze(
            "key" in raw
              ? { op: "add", key: raw.key, field: raw.field, by: raw.by }
              : { op: "add", by: raw.by },
          );
        }
        case "remove":
          if (!validKey(raw.key)) throw new TypeError("remove requires a key");
          return Object.freeze({ op: "remove", key: raw.key });
        case "insert":
          if (
            raw.row === null ||
            typeof raw.row !== "object" ||
            Array.isArray(raw.row) ||
            typeof raw.resultKey !== "function"
          ) {
            throw new TypeError("insert requires a plain row and result-key projection");
          }
          return Object.freeze({
            op: "insert",
            row: copyData(raw.row) as Fields,
            resultKey: raw.resultKey,
          });
        default:
          throw new TypeError("unsupported prediction operation");
      }
    } catch (error) {
      throw new PredictionError(error instanceof Error ? error.message : String(error), operation);
    }
  });
  const bytes = new TextEncoder().encode(JSON.stringify(operations)).length;
  if (bytes > 65_536)
    throw new CapacityError(
      "prediction batch exceeds 65536 bytes",
      "prediction-bytes",
      bytes,
      65_536,
    );
  return Object.freeze(operations);
}

function applyListPredictions(
  draft: Fields[],
  operations: readonly NativePrediction[],
  rowKey: string,
  sequence: number,
  startOrdinal = 0,
): void {
  for (const [ordinal, op] of operations.entries()) {
    try {
      if (op.op === "set" && rowKey in op.fields) throw new TypeError("set cannot edit entity key");
      if (op.op === "add" && !("key" in op)) throw new TypeError("list view requires a row target");
      const index = "key" in op ? draft.findIndex((row) => row[rowKey] === op.key) : -1;
      if (op.op === "insert") {
        if (rowKey in op.row) throw new TypeError("insert cannot provide entity key");
        draft.push({
          ...op.row,
          __karstPreview: `temporary:${sequence}:${startOrdinal + ordinal}`,
        });
      } else if (index >= 0) {
        if (op.op === "set") {
          Object.assign(draft[index]!, op.fields);
        } else if (op.op === "add" && "key" in op) {
          const prior = draft[index]![op.field];
          const next = typeof prior === "number" ? prior + op.by : NaN;
          if (!Number.isFinite(next)) throw new TypeError("row prediction is not finite");
          draft[index]![op.field] = next;
        } else if (op.op === "remove") draft.splice(index, 1);
      }
    } catch (error) {
      const reason =
        error instanceof Error && error.message.includes("finite")
          ? "numeric-overflow"
          : "field-type";
      throw new PredictionError(
        error instanceof Error ? error.message : String(error),
        startOrdinal + ordinal,
        reason,
      );
    }
  }
}

export function withOptimism<T extends ActionLike<any[]>>(
  action: T,
  options: { readonly updates: readonly Update<Parameters<T>, Awaited<ReturnType<T>>>[] },
): T {
  const updates = Object.freeze(options.updates.map((update) => Object.freeze({ ...update })));
  Object.defineProperty(action, OPTIMISM_METADATA, {
    value: Object.freeze({ revision: 1, updates }),
    enumerable: false,
    configurable: false,
    writable: false,
  });
  action.onSubmit((...args: Parameters<T>) => {
    const sequence = ++nextSequence;
    const targets: Array<{ view: NativeView; operations: readonly NativePrediction[] }> = [];
    const seen = new Map<QueryReference, Set<string>>();
    for (const update of updates) {
      try {
        const queryArgs = update.args(args);
        if (!Array.isArray(queryArgs)) throw new TypeError("query args must be an array");
        const keyFor = update.query.keyFor(...queryArgs);
        let keys = seen.get(update.query);
        if (keys === undefined) seen.set(update.query, (keys = new Set()));
        if (keys.has(keyFor)) throw new TypeError("duplicate prediction mapping");
        keys.add(keyFor);
        const matched = [...activeViews].filter(
          (view) => view.query === update.query && view.keyFor === keyFor,
        );
        if (matched.length === 0) continue;
        const operations = snapshotPredictions(update.predict(args));
        for (const view of matched) targets.push({ view, operations });
      } catch (error) {
        const affected = new Set<NativeView>(targets.map((target) => target.view));
        for (const view of activeViews) if (view.query === update.query) affected.add(view);
        for (const view of affected) view.fail(fault(error, view.keyFor, action.url));
        return;
      }
    }
    for (const { view, operations } of targets) view.submit(sequence, operations, action.url);
  });
  return action;
}

function nativeView<Q extends QueryReference>(
  query: Q,
  args: () => Parameters<Q>,
  key?: string,
): OptimisticListView<Fields, Key> | OptimisticScalarView {
  const source = createMemo(() => query(...args()));
  const [revision, announce] = createSignal(0);
  const [currentFault, setFault] = createSignal<OptimisticFault | null>(null);
  const records: NativeRecord[] = [];
  let live = true;
  const keyFor = createMemo(() => query.keyFor(...args()));
  const recordPending = (): SubmissionProvenance[] => {
    revision();
    return records.flatMap((record) =>
      record.held()
        ? record.operations.map((op, operation) =>
            Object.freeze({
              submission: record.sequence,
              sequence: record.sequence,
              operation,
              target:
                "key" in op
                  ? op.key
                  : op.op === "insert"
                    ? `temporary:${record.sequence}:${operation}`
                    : undefined,
              status: "native-held" as const,
            }),
          )
        : [],
    );
  };
  const notify = () =>
    queueMicrotask(() => {
      if (live) announce((value) => value + 1);
    });
  const publishFault = (diagnosis: OptimisticFault) =>
    queueMicrotask(() => {
      if (live) setFault(diagnosis);
    });
  createEffect(
    () => {
      revision();
      return records.map((record) => record.held());
    },
    (held) => {
      for (let index = held.length - 1; index >= 0; index--) {
        if (!held[index]) records.splice(index, 1);
      }
    },
  );

  if (key === undefined) {
    const [value, writeValue] = createOptimistic<number>(() => source() as number);
    const view: NativeView = {
      query,
      get keyFor() {
        return keyFor();
      },
      fail: publishFault,
      submit(sequence, operations, mapping) {
        try {
          let simulated = value();
          for (const [operation, op] of operations.entries()) {
            if (op.op !== "add" || "key" in op)
              throw new PredictionError("scalar view requires scalar add", operation, "field-type");
            if (typeof simulated === "number") {
              simulated += op.by;
              if (!Number.isFinite(simulated))
                throw new PredictionError(
                  "scalar prediction overflows",
                  operation,
                  "numeric-overflow",
                );
            }
          }
          if (records.length >= 16)
            throw new CapacityError(
              "owner prediction limit exceeded",
              "owner-records",
              records.length + 1,
              16,
            );
        } catch (error) {
          publishFault(fault(error, keyFor(), mapping));
          return;
        }
        const [held, setHeld] = createOptimistic(false);
        setHeld(true);
        records.push({ sequence, operations, held });
        notify();
        Reflect.apply(writeValue, undefined, [
          (previous: number) => {
            if (typeof previous !== "number") return previous;
            return operations.reduce((result, op) => result + (op as { by: number }).by, previous);
          },
        ]);
      },
    };
    activeViews.add(view);
    onCleanup(() => {
      live = false;
      activeViews.delete(view);
      records.length = 0;
    });
    return Object.freeze({
      mode: "native" as const,
      value,
      pending: recordPending,
      fault: currentFault,
    });
  }

  const rowKey = key as string;
  const [rows, writeRows] = createOptimisticStore<Fields[]>(
    () => (source() as Fields[]).map((row) => ({ ...row })),
    [],
    { key: rowKey },
  );
  const view: NativeView = {
    query,
    get keyFor() {
      return keyFor();
    },
    fail: publishFault,
    submit(sequence, operations, mapping) {
      try {
        // Validate on the key column plus each `add` operation's own field. Reading another
        // submission's guessed field here would entangle the two holds (Solid D-33, #4788): neither
        // could then revert while the other is out.
        const simulated: Fields[] = rows.map((row) => ({ [rowKey]: row[rowKey] }));
        for (const op of operations) {
          if (op.op !== "add" || !("key" in op)) continue;
          const index = rows.findIndex((row) => row[rowKey] === op.key);
          if (index >= 0) simulated[index]![op.field] = rows[index]![op.field];
        }
        applyListPredictions(simulated, operations, rowKey, sequence);
        if (records.length >= 16)
          throw new CapacityError(
            "owner prediction limit exceeded",
            "owner-records",
            records.length + 1,
            16,
          );
      } catch (error) {
        publishFault(fault(error, keyFor(), mapping));
        return;
      }
      const [held, setHeld] = createOptimistic(false);
      setHeld(true);
      records.push({ sequence, operations, held });
      notify();
      for (const [ordinal, operation] of operations.entries()) {
        Reflect.apply(writeRows, undefined, [
          (draft: Fields[]) => {
            applyListPredictions(draft, [operation], rowKey, sequence, ordinal);
          },
        ]);
      }
    },
  };
  activeViews.add(view);
  onCleanup(() => {
    live = false;
    activeViews.delete(view);
    records.length = 0;
  });
  // A memo, not a plain accessor: readers then never subscribe to the optimistic store directly.
  // Solid 2.0 (rc.21 and 2.0.0) leaves a render effect that reads the store, another async source
  // and a guess-only hold (a missing-target submission) pending forever on the store's settled
  // derive node when the store's source lands first, so that hold never lands and its action
  // never settles (BUGS #1513).
  const displayRows = createMemo((): readonly DisplayRow<Fields, Key>[] => {
    const pending = recordPending();
    return rows.map((row) => {
      const id = row[rowKey] as Key | undefined;
      const preview = row.__karstPreview as string | undefined;
      const data = { ...row };
      delete data[rowKey];
      delete data.__karstPreview;
      const submissions = pending.filter(
        (item) =>
          (item.target === id && id !== undefined) ||
          (item.target === preview && preview !== undefined),
      );
      return Object.freeze({
        key: preview ?? `entity:${typeof id}:${String(id)}`,
        id,
        data,
        provisional: preview !== undefined || submissions.length > 0,
        submissions,
      });
    });
  });
  return Object.freeze({
    mode: "native" as const,
    rows: displayRows,
    pending: recordPending,
    fault: currentFault,
  });
}

export function createOptimisticView<
  Q extends QueryReference,
  KeyField extends keyof QueryRow<Q> & string,
>(
  query: Q,
  args: () => Parameters<Q>,
  options: { readonly key: KeyField },
): OptimisticListView<QueryRow<Q>, Extract<QueryRow<Q>[KeyField], Key>, KeyField>;
export function createOptimisticView<Q extends QueryReference>(
  query: Q,
  args: () => Parameters<Q>,
  options?: { readonly key?: undefined },
): OptimisticScalarView;
export function createOptimisticView<Q extends QueryReference>(
  query: Q,
  args: () => Parameters<Q>,
  options: { readonly key?: string } = {},
): OptimisticListView<Fields, Key> | OptimisticScalarView {
  if (getOwner() === null) throw new TypeError("createOptimisticView requires a Solid owner");
  const driver = selectedProvider()?.optimism;
  if (driver !== undefined) {
    return createManagedOptimisticView(query, args, options, driver);
  }
  return nativeView(query, args, options.key);
}
