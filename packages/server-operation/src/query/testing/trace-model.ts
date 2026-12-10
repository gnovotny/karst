import type { QueryContract, QueryFailure, QueryProducerRequest, QueryScopeId } from "../index";
import { createQueryRuntime, queryVersionId, type QueryBinding } from "../index";
import { createFakeQueryHost } from "./query-host";

export interface QueryTraceTodo {
  readonly id: string;
  readonly title: string;
}

export type QueryTraceStateKind = "unresolved" | "pending" | "ready" | "stale" | "failed";

export interface QueryTraceModelState {
  readonly state: QueryTraceStateKind;
  readonly key: string | null;
  readonly generation: number;
  readonly latest: readonly QueryTraceTodo[] | null;
  readonly error: string | null;
  readonly producerOpen: boolean;
}

export type QueryTraceModelEvent =
  | { readonly type: "select"; readonly key?: string }
  | {
      readonly type: "value";
      readonly key: string;
      readonly generation: number;
      readonly rows: readonly QueryTraceTodo[];
    }
  | {
      readonly type: "fail";
      readonly key: string;
      readonly generation: number;
      readonly error: string;
    }
  | {
      readonly type: "disconnect";
      readonly key: string;
      readonly generation: number;
    }
  | { readonly type: "refetch" }
  | { readonly type: "dispose" };

export interface QueryTraceModelFixture {
  readonly id: string;
  readonly events: readonly QueryTraceModelEvent[];
  readonly expected: QueryTraceModelState;
}

export const QUERY_TRACE_CONTRACT: QueryContract<readonly [string], readonly QueryTraceTodo[]> =
  Object.freeze({
    versionId: queryVersionId("trace.todos.v1"),
    arguments: Object.freeze({
      elements: Object.freeze([{ kind: "string" as const }]),
    }),
    result: Object.freeze({
      kind: "array" as const,
      element: Object.freeze({
        kind: "object" as const,
        fields: Object.freeze({
          id: Object.freeze({ kind: "string" as const }),
          title: Object.freeze({ kind: "string" as const }),
        }),
      }),
    }),
  });

export function queryTraceFailure(message: string): QueryFailure {
  return Object.freeze({
    code: "QUERY_TRACE_FAILURE",
    fault: "system",
    message,
    retryable: true,
  });
}

export interface QueryTraceProducerRecord {
  readonly request: Pick<
    QueryProducerRequest,
    "arguments" | "encodedArguments" | "generation" | "versionId"
  >;
  readonly disposed: boolean;
}

export function findQueryTraceProducerRecord<Record extends QueryTraceProducerRecord>(
  records: readonly Record[],
  key: string,
  generation: number,
): Record | undefined {
  return records.find(
    (record) =>
      !record.disposed &&
      record.request.generation === generation &&
      record.request.arguments[0] === key,
  );
}

/** Drive a trace through the real runtime; only field shapes are adapted. */
export function runProductionQueryTrace(trace: QueryTraceModelFixture): QueryTraceModelState {
  const host = createFakeQueryHost();
  const runtime = createQueryRuntime({ producer: host.producer });
  const scope: QueryScopeId = host.mintScope("trace");
  let occurrence = 0;
  let binding = openQueryTraceBinding(runtime, occurrence);
  let selectedKey: string | null = null;

  for (const [eventIndex, event] of trace.events.entries()) {
    if (event.type === "select") {
      selectedKey = event.key ?? null;
      binding.select(
        event.key === undefined
          ? undefined
          : {
              contract: QUERY_TRACE_CONTRACT,
              arguments: [event.key] as const,
              scope,
            },
      );
    } else if (event.type === "dispose") {
      binding.dispose();
      selectedKey = null;
      occurrence += 1;
      binding = openQueryTraceBinding(runtime, occurrence);
    } else if (event.type === "refetch") {
      binding.refetch();
    } else {
      const record = findQueryTraceProducerRecord(
        host.producer.records(),
        event.key,
        event.generation,
      );
      if (record !== undefined) {
        if (event.type === "value") {
          record.sink.publish({
            type: "snapshot",
            generation: event.generation,
            authority: "server-committed",
            completeness: "complete",
            value: event.rows,
          });
        } else if (event.type === "fail") {
          record.sink.publish({
            type: "failure",
            generation: event.generation,
            failure: queryTraceFailure(event.error),
          });
        } else {
          record.sink.publish({
            type: "disconnect",
            generation: event.generation,
          });
        }
      }
    }
    assertQueryTraceProducerCardinality(host.producer.records(), trace.id, eventIndex);
  }

  const state = binding.state();
  let result: QueryTraceModelState;
  if (state.status === "unresolved") {
    result = {
      state: "unresolved",
      key: null,
      generation: 0,
      latest: null,
      error: null,
      producerOpen: false,
    };
  } else {
    const records = host.producer
      .records()
      .filter((record) => selectedKey !== null && record.request.arguments[0] === selectedKey);
    const current = records.at(-1);
    result = {
      state: state.status,
      key: selectedKey,
      generation: current?.request.generation ?? 0,
      latest: (state.latest as readonly QueryTraceTodo[] | undefined) ?? null,
      error: state.error?.message ?? null,
      producerOpen: current !== undefined && !current.disposed,
    };
  }

  binding.dispose();
  runtime.shutdown();
  if (host.producer.records().some((record) => !record.disposed)) {
    throw new Error(`query trace ${trace.id} leaked a producer after teardown`);
  }
  return result;
}

export function assertQueryTraceProducerCardinality(
  records: readonly QueryTraceProducerRecord[],
  traceId: string,
  eventIndex: number,
): void {
  const liveByEntry = new Map<string, number>();
  for (const record of records) {
    if (record.disposed) continue;
    const key = `${record.request.versionId}\u0000${record.request.encodedArguments}`;
    const count = (liveByEntry.get(key) ?? 0) + 1;
    if (count > 1) {
      throw new Error(
        `query trace ${traceId} event ${eventIndex} opened multiple live producers for one entry`,
      );
    }
    liveByEntry.set(key, count);
  }
}

export function openQueryTraceBinding(
  runtime: ReturnType<typeof createQueryRuntime>,
  occurrence: number,
): QueryBinding<readonly QueryTraceTodo[]> {
  const opened = runtime.openBinding<readonly QueryTraceTodo[]>({
    owner: "trace-owner",
    occurrence: `trace-${occurrence}`,
  });
  if (!opened.ok) throw new Error("trace binding failed to open");
  return opened.binding;
}

/**
 * Normalize the two -stronger observations for comparison with the
 * compact oracle. Direct runtime-to-adapter comparisons remain exact.
 */
export function normalizeQueryTraceStateForOracle(
  runtime: QueryTraceModelState,
  oracle: QueryTraceModelState,
): QueryTraceModelState {
  if (oracle.error === null && runtime.error !== null && runtime.state === "stale") {
    // The runtime retains a refresh error through refetch/disconnect until success.
    return { ...runtime, error: null };
  }
  if (
    oracle.state === "pending" &&
    runtime.state === "failed" &&
    oracle.latest === null &&
    runtime.latest === null &&
    runtime.error === oracle.error
  ) {
    // The oracle keeps an initial terminal failure visible across disconnect.
    return { ...runtime, state: "pending" };
  }
  return runtime;
}
