import {
  createQueryRuntime,
  queryVersionId,
  type QueryContract,
  type QueryProducerEvent,
  type QueryProducerPort,
  type QuerySelectResult,
  type QuerySelection,
  type QueryRuntime,
  type QueryScopeId,
  type QueryState,
  type QueryStateListener,
  type SanitizedQueryFault,
} from "@karst/server-operation/query";
import {
  createFakeQueryHost,
  type ControlledProducerRecord,
  type FakeQueryHost,
} from "@karst/server-operation/query/testing/query-host";
import {
  MemoryQueryFacet,
  type QueryFacet,
  type QueryFacetCorrelation,
  type QueryFacetEvent,
  type QueryFacetRequest,
  type QueryFacetReport,
  type QueryFacetSink,
} from "@karst/server-operation/query/testing/queries";
import {
  queryFacetTraceScenario,
  type QueryFacetTraceAxis,
  type QueryFacetTraceScenario,
} from "@karst/server-operation/query/testing/query-traces";
import { expect } from "vitest";

import {
  createQueryOccurrence as createProductionQueryOccurrence,
  type CreateQueryOccurrenceOptions,
  type CreateQueryOccurrenceResult,
  type QueryOccurrence,
  type QueryOccurrenceRuntimePort,
} from "../src/query-occurrence";
import { ManagedResourceRegistry } from "../src/managed-resources.js";

const QUERY_PROJECTION_MODE = process.env.KARST_QUERY_PROJECTION;
const QUERY_MUTATION = process.env.KARST_QUERY_MUTATION;
const usesThinQueryRuntime = QUERY_PROJECTION_MODE === "thin";
const mutationEnabled = (name: string): boolean => QUERY_MUTATION === name;

/**
 * Test-only, deliberately thin correct projection of the client-runtime query
 * occurrence module. The whole family can select it with
 * KARST_QUERY_PROJECTION=thin. KARST_QUERY_MUTATION deletes exactly one
 * guard at a time so the focused coverage cases can prove that they bite.
 */
function createThinQueryOccurrence<Result = unknown>(
  options: CreateQueryOccurrenceOptions,
): CreateQueryOccurrenceResult<Result> {
  const identity = {
    owner: mutationEnabled("occurrence.owner") ? `${options.owner}-mutated` : options.owner,
    occurrence: mutationEnabled("occurrence.identity")
      ? `${options.occurrence}-mutated`
      : options.occurrence,
  };
  const opened = options.runtime.openBinding<Result>(
    mutationEnabled("occurrence.identity-freeze") ? identity : Object.freeze(identity),
  );
  if (!opened.ok) {
    if (mutationEnabled("occurrence.open-refusal")) {
      throw new Error("deleted open refusal");
    }
    return opened;
  }

  const { binding } = opened;
  let disposed = false;
  const release = (): void => {
    if (!mutationEnabled("occurrence.release-idempotence") && disposed) return;
    if (!mutationEnabled("occurrence.dispose-order")) disposed = true;
    if (!mutationEnabled("occurrence.binding-dispose")) {
      if (mutationEnabled("occurrence.dispose-error")) {
        try {
          binding.dispose();
        } catch {
          // Deliberate mutation: make a failing disposal invisible.
        }
      } else {
        binding.dispose();
      }
    }
    if (mutationEnabled("occurrence.dispose-order")) disposed = true;
  };
  const token = mutationEnabled("occurrence.registration")
    ? -1
    : options.resources.register(options.owner, "cleanup", release);

  const occurrence = Object.assign(
    (): Result | undefined => (mutationEnabled("occurrence.value") ? undefined : binding.value()),
    {
      identity: mutationEnabled("occurrence.surface-identity")
        ? Object.freeze({ owner: "wrong", occurrence: "wrong" })
        : binding.identity,
      select: <Args extends readonly unknown[]>(
        selection: QuerySelection<Args, Result> | undefined,
      ): QuerySelectResult =>
        mutationEnabled("occurrence.select") ? { ok: true } : binding.select(selection),
      state: (): QueryState<Result> =>
        mutationEnabled("occurrence.state")
          ? ({ status: "unresolved" } as QueryState<Result>)
          : binding.state(),
      latest: (): Result | undefined =>
        mutationEnabled("occurrence.latest") ? undefined : binding.latest(),
      error: (): QueryState<Result>["error"] =>
        mutationEnabled("occurrence.error") ? undefined : binding.error(),
      onStateChange: (listener: QueryStateListener<Result>): (() => void) =>
        mutationEnabled("occurrence.on-state-change")
          ? () => undefined
          : binding.onStateChange(listener),
      refetch: (): boolean => (mutationEnabled("occurrence.refetch") ? false : binding.refetch()),
      captureSnapshotTarget: () => binding.captureSnapshotTarget(),
      captureActiveSnapshot: () => binding.captureActiveSnapshot(),
      dispose: (): void => {
        if (!mutationEnabled("occurrence.explicit-idempotence") && disposed) {
          return;
        }
        if (mutationEnabled("occurrence.consume-order")) {
          release();
        }
        if (!mutationEnabled("occurrence.consume")) {
          options.resources.consume(options.owner, token);
        }
        if (
          !mutationEnabled("occurrence.explicit-release") &&
          !mutationEnabled("occurrence.consume-order")
        ) {
          release();
        }
      },
    },
  );
  const projectedOccurrence = mutationEnabled("occurrence.surface-freeze")
    ? occurrence
    : Object.freeze(occurrence);
  const result = {
    ok: true as const,
    occurrence: projectedOccurrence,
  };
  return mutationEnabled("occurrence.result-freeze") ? result : Object.freeze(result);
}

export const queryOccurrenceSurface = Object.freeze({
  createQueryOccurrence: usesThinQueryRuntime
    ? createThinQueryOccurrence
    : createProductionQueryOccurrence,
});

export interface TodoRow {
  readonly id: string;
  readonly title: string;
  readonly rank: number;
}

export const STRING_LIST_CONTRACT: QueryContract<readonly [string], readonly string[]> =
  Object.freeze({
    versionId: queryVersionId("client-runtime.strings.v1"),
    arguments: Object.freeze({
      elements: Object.freeze([{ kind: "string" as const }]),
    }),
    result: Object.freeze({
      kind: "array" as const,
      element: Object.freeze({ kind: "string" as const }),
    }),
  });

export const STRING_LIST_V2_CONTRACT: QueryContract<readonly [string], readonly string[]> =
  Object.freeze({
    ...STRING_LIST_CONTRACT,
    versionId: queryVersionId("client-runtime.strings.v2"),
  });

export const TODO_LIST_CONTRACT: QueryContract<readonly [string], readonly TodoRow[]> =
  Object.freeze({
    versionId: queryVersionId("client-runtime.todos.v1"),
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
          rank: Object.freeze({ kind: "number" as const }),
        }),
      }),
    }),
  });

export const RETRYABLE_FAILURE = Object.freeze({
  code: "QUERY_OFFLINE",
  // The query failure channel moved off the package-internal "query"
  // token onto the diagnostics registry's user|system axis (HRD-070). These
  // fixtures were written before that landed and are reconciled at the lane
  // merge, which is the only place both halves are visible.
  fault: "system" as const,
  message: "query producer offline",
  retryable: true,
});

export const NON_RETRYABLE_FAILURE = Object.freeze({
  code: "QUERY_DENIED",
  fault: "system" as const,
  message: "query requires repair",
  retryable: false,
});

/**
 * All red-family constructors pass through this assertion. Placeholder
 * bodies therefore fail as an explicit "must be implemented" assertion, not
 * as an uncaught import/type/fixture error.
 */
export function expectImplemented<Value>(label: string, factory: () => Value): Value {
  let value: Value | undefined;
  expect(() => {
    value = factory();
  }, `${label} must be implemented`).not.toThrow();
  if (value === undefined) {
    throw new Error(`${label} returned no value`);
  }
  return value;
}

export interface QueryOccurrenceHarness<Result> {
  readonly host: FakeQueryHost;
  readonly runtime: QueryRuntime;
  readonly scope: QueryScopeId;
  readonly registry: ManagedResourceRegistry;
  readonly faults: SanitizedQueryFault[];
  readonly occurrence: QueryOccurrence<Result>;
}

export function createOccurrenceHarness<Result = unknown>(
  owner = "owner",
  occurrenceName = "query-read",
  existing?: {
    readonly host: FakeQueryHost;
    readonly runtime: QueryRuntime;
    readonly scope: QueryScopeId;
    readonly registry: ManagedResourceRegistry;
    readonly faults: SanitizedQueryFault[];
  },
): QueryOccurrenceHarness<Result> {
  const host = existing?.host ?? createFakeQueryHost();
  const faults = existing?.faults ?? [];
  const runtime =
    existing?.runtime ??
    createQueryRuntime({
      producer: host.producer,
      onFault: (fault) => faults.push(fault),
    });
  const scope = existing?.scope ?? host.mintScope("default");
  const registry = existing?.registry ?? new ManagedResourceRegistry();
  const created = expectImplemented("createQueryOccurrence", () =>
    queryOccurrenceSurface.createQueryOccurrence<Result>({
      owner,
      occurrence: occurrenceName,
      runtime: runtime as QueryOccurrenceRuntimePort,
      resources: registry,
    }),
  );
  expect(created.ok, "the occurrence binding should open").toBe(true);
  if (!created.ok) {
    throw new Error("query occurrence binding refused");
  }
  return {
    host,
    runtime,
    scope,
    registry,
    faults,
    occurrence: created.occurrence,
  };
}

export function sharedOccurrenceHarness<Result>(
  base: QueryOccurrenceHarness<Result>,
  owner: string,
  occurrenceName = "query-read",
): QueryOccurrenceHarness<Result> {
  return createOccurrenceHarness<Result>(owner, occurrenceName, base);
}

export function latestProducer<Result>(
  harness: QueryOccurrenceHarness<Result>,
): ControlledProducerRecord {
  const record = harness.host.producer.records().at(-1);
  expect(record, "selection should open a producer generation").toBeDefined();
  if (record === undefined) throw new Error("missing producer generation");
  return record;
}

type QueryProducerEventWithoutGeneration = QueryProducerEvent extends infer Event
  ? Event extends QueryProducerEvent
    ? Omit<Event, "generation">
    : never
  : never;

export function publish(
  record: ControlledProducerRecord,
  event: QueryProducerEventWithoutGeneration,
): void {
  record.sink.publish({
    ...event,
    generation: record.request.generation,
  } as QueryProducerEvent);
}

export function publishSnapshot(record: ControlledProducerRecord, value: unknown): void {
  publish(record, {
    type: "snapshot",
    authority: "server-committed",
    completeness: "complete",
    value,
  });
}

export interface MemoryAdapterHarness {
  readonly producer: QueryProducerPort;
  readonly facet: MemoryQueryFacet;
  readonly host: FakeQueryHost;
  readonly scenario: QueryFacetTraceScenario;
  readonly request: {
    readonly versionId: ReturnType<typeof queryVersionId>;
    readonly arguments: readonly [string];
    readonly encodedArguments: string;
    readonly scope: QueryScopeId;
    readonly generation: number;
  };
  readonly correlation: QueryFacetCorrelation;
  readonly events: QueryFacetEvent[];
}

export interface MemoryOccurrenceHarness<Result> {
  readonly producer: QueryProducerPort;
  readonly facet: MemoryQueryFacet;
  readonly runtime: QueryRuntime;
  readonly scope: QueryScopeId;
  readonly registry: ManagedResourceRegistry;
  readonly faults: SanitizedQueryFault[];
  readonly occurrence: QueryOccurrence<Result>;
  readonly lastOpen: () => QueryFacetRequest | undefined;
}

export function createMemoryAdapterHarness(
  axis: Exclude<QueryFacetTraceAxis, "baseline">,
): MemoryAdapterHarness {
  const host = createFakeQueryHost();
  const facet = new MemoryQueryFacet();
  const scenario = queryFacetTraceScenario(axis);
  const scope = host.mintScope(axis);
  const request = Object.freeze({
    versionId: queryVersionId(`client-runtime.${scenario.key}`),
    arguments: Object.freeze([scenario.key] as const),
    encodedArguments: JSON.stringify([scenario.key]),
    scope,
    generation: scenario.generations[0],
  });
  const correlation: QueryFacetCorrelation = Object.freeze({
    versionId: request.versionId,
    encodedArguments: request.encodedArguments,
    scope,
    generation: request.generation,
  });
  return {
    producer: facet,
    facet,
    host,
    scenario,
    request,
    correlation,
    events: [],
  };
}

/**
 * Full client-runtime composition: occurrence -> server-query runtime ->
 * MemoryQueryFacet as the producer.
 */
export function createMemoryOccurrenceHarness<Result = unknown>(
  owner = "memory-owner",
  occurrenceName = "memory-query-read",
): MemoryOccurrenceHarness<Result> {
  const host = createFakeQueryHost();
  const facet = new MemoryQueryFacet();
  let lastOpen: QueryFacetRequest | undefined;
  const recordingFacet: QueryFacet = Object.freeze({
    open: (request: QueryFacetRequest, sink: QueryFacetSink) => {
      lastOpen = request;
      return facet.open(request, sink);
    },
  });
  const faults: SanitizedQueryFault[] = [];
  const runtime = createQueryRuntime({
    producer: recordingFacet,
    onFault: (fault) => faults.push(fault),
  });
  const scope = host.mintScope("memory-occurrence");
  const registry = new ManagedResourceRegistry();
  const created = expectImplemented("createQueryOccurrence", () =>
    queryOccurrenceSurface.createQueryOccurrence<Result>({
      owner,
      occurrence: occurrenceName,
      runtime,
      resources: registry,
    }),
  );
  expect(created.ok, "the Memory-backed occurrence binding should open").toBe(true);
  if (!created.ok) {
    throw new Error("Memory-backed query occurrence binding refused");
  }
  return {
    producer: recordingFacet,
    facet,
    runtime,
    scope,
    registry,
    faults,
    occurrence: created.occurrence,
    lastOpen: () => lastOpen,
  };
}

export function hostileFacetReport(
  correlation: QueryFacetCorrelation,
  value: unknown,
): QueryFacetReport {
  return {
    ...correlation,
    type: "snapshot",
    authority: "provisional",
    completeness: "partial",
    value,
  } as unknown as QueryFacetReport;
}
