export interface QueryTodo {
  readonly id: string;
  readonly title: string;
}

export type QueryStateKind = "unresolved" | "pending" | "ready" | "stale" | "failed";

export interface QueryOracleState {
  readonly state: QueryStateKind;
  readonly key: string | null;
  readonly generation: number;
  readonly latest: readonly QueryTodo[] | null;
  readonly error: string | null;
  readonly producerOpen: boolean;
}

export type QueryTraceEvent =
  | { readonly type: "select"; readonly key?: string }
  | {
      readonly type: "value";
      readonly key: string;
      readonly generation: number;
      readonly rows: readonly QueryTodo[];
    }
  | {
      readonly type: "fail";
      readonly key: string;
      readonly generation: number;
      readonly error: string;
    }
  | { readonly type: "disconnect"; readonly key: string; readonly generation: number }
  | { readonly type: "refetch" }
  | { readonly type: "dispose" };

export interface QueryTraceFixture {
  readonly id: string;
  readonly events: readonly QueryTraceEvent[];
  readonly expected: QueryOracleState;
}

const INITIAL_QUERY_STATE: QueryOracleState = {
  state: "unresolved",
  key: null,
  generation: 0,
  latest: null,
  error: null,
  producerOpen: false,
};

interface InternalQueryState extends QueryOracleState {
  readonly fence: number;
}

const INITIAL_INTERNAL_QUERY_STATE: InternalQueryState = {
  ...INITIAL_QUERY_STATE,
  fence: 0,
};

function stepQuery(state: InternalQueryState, event: QueryTraceEvent): InternalQueryState {
  if (event.type === "select") {
    if (event.key === undefined) {
      return {
        ...INITIAL_INTERNAL_QUERY_STATE,
        fence: state.fence,
      };
    }
    if (event.key === state.key) return state;
    const generation = state.fence + 1;
    return {
      state: "pending",
      key: event.key,
      generation,
      latest: null,
      error: null,
      producerOpen: true,
      fence: generation,
    };
  }
  if (event.type === "dispose") {
    return {
      ...INITIAL_INTERNAL_QUERY_STATE,
      fence: state.fence,
    };
  }
  if (event.type === "refetch") {
    if (state.key === null || !state.producerOpen) return state;
    const generation = state.fence + 1;
    return {
      ...state,
      state: state.latest === null ? "pending" : "stale",
      generation,
      fence: generation,
      error: null,
    };
  }
  if (event.key !== state.key || event.generation !== state.generation || !state.producerOpen) {
    return state;
  }
  if (event.type === "value") {
    const latest = Object.freeze(event.rows.map((row) => Object.freeze({ ...row })));
    return { ...state, state: "ready", latest, error: null };
  }
  if (event.type === "disconnect") {
    return { ...state, state: state.latest === null ? "pending" : "stale" };
  }
  return {
    ...state,
    state: state.latest === null ? "failed" : "stale",
    error: event.error,
  };
}

const ROW_A = { id: "a", title: "A" } as const;
const ROW_B = { id: "b", title: "B" } as const;

export const V01_QUERY_TRACES: readonly QueryTraceFixture[] = [
  {
    id: "initial-ready",
    events: [
      { type: "select", key: "todos:v1" },
      { type: "value", key: "todos:v1", generation: 1, rows: [ROW_A] },
    ],
    expected: {
      state: "ready",
      key: "todos:v1",
      generation: 1,
      latest: [ROW_A],
      error: null,
      producerOpen: true,
    },
  },
  {
    id: "initial-failure",
    events: [
      { type: "select", key: "todos:v1" },
      { type: "fail", key: "todos:v1", generation: 1, error: "offline" },
    ],
    expected: {
      state: "failed",
      key: "todos:v1",
      generation: 1,
      latest: null,
      error: "offline",
      producerOpen: true,
    },
  },
  {
    id: "stale-recovery",
    events: [
      { type: "select", key: "todos:v1" },
      { type: "value", key: "todos:v1", generation: 1, rows: [ROW_A] },
      { type: "refetch" },
      { type: "fail", key: "todos:v1", generation: 2, error: "refresh-failed" },
      { type: "refetch" },
      { type: "value", key: "todos:v1", generation: 3, rows: [ROW_A, ROW_B] },
    ],
    expected: {
      state: "ready",
      key: "todos:v1",
      generation: 3,
      latest: [ROW_A, ROW_B],
      error: null,
      producerOpen: true,
    },
  },
  {
    id: "exact-switch-late-event",
    events: [
      { type: "select", key: "todos:v1" },
      { type: "value", key: "todos:v1", generation: 1, rows: [ROW_A] },
      { type: "select", key: "todos:v2" },
      { type: "value", key: "todos:v1", generation: 1, rows: [{ id: "old", title: "old" }] },
      { type: "value", key: "todos:v2", generation: 2, rows: [ROW_B] },
    ],
    expected: {
      state: "ready",
      key: "todos:v2",
      generation: 2,
      latest: [ROW_B],
      error: null,
      producerOpen: true,
    },
  },
  {
    id: "reselect-key-late-generation",
    events: [
      { type: "select", key: "todos:a" },
      { type: "value", key: "todos:a", generation: 1, rows: [ROW_A] },
      { type: "select", key: "todos:b" },
      { type: "select", key: "todos:a" },
      {
        type: "value",
        key: "todos:a",
        generation: 1,
        rows: [{ id: "late", title: "late" }],
      },
      {
        type: "value",
        key: "todos:a",
        generation: 3,
        rows: [{ id: "fresh", title: "fresh" }],
      },
    ],
    expected: {
      state: "ready",
      key: "todos:a",
      generation: 3,
      latest: [{ id: "fresh", title: "fresh" }],
      error: null,
      producerOpen: true,
    },
  },
  {
    id: "dispose-reselect-late-generation",
    events: [
      { type: "select", key: "todos:a" },
      { type: "value", key: "todos:a", generation: 1, rows: [ROW_A] },
      { type: "dispose" },
      { type: "select", key: "todos:a" },
      {
        type: "value",
        key: "todos:a",
        generation: 1,
        rows: [{ id: "late", title: "late" }],
      },
      {
        type: "value",
        key: "todos:a",
        generation: 2,
        rows: [{ id: "fresh", title: "fresh" }],
      },
    ],
    expected: {
      state: "ready",
      key: "todos:a",
      generation: 2,
      latest: [{ id: "fresh", title: "fresh" }],
      error: null,
      producerOpen: true,
    },
  },
  {
    id: "final-disposal",
    events: [
      { type: "select", key: "todos:v1" },
      { type: "value", key: "todos:v1", generation: 1, rows: [ROW_A] },
      { type: "dispose" },
      { type: "value", key: "todos:v1", generation: 1, rows: [ROW_B] },
    ],
    expected: INITIAL_QUERY_STATE,
  },
];

export function runQueryTrace(trace: QueryTraceFixture): QueryOracleState {
  const { fence: _fence, ...result } = trace.events.reduce(stepQuery, INITIAL_INTERNAL_QUERY_STATE);
  return result;
}

export type QueryTraceCandidate = (trace: QueryTraceFixture) => QueryOracleState;

export function findQueryTraceCounterexample(
  candidate: QueryTraceCandidate,
): QueryTraceFixture | undefined {
  return V01_QUERY_TRACES.find(
    (trace) => JSON.stringify(candidate(trace)) !== JSON.stringify(trace.expected),
  );
}

/**
 * Independent query facet oracle. These declarations intentionally do not
 * import the substrate contract: agreement is checked only at test
 * boundaries, so a production defect cannot make this model agree by
 * construction.
 */
export interface QueryFacetOracleRow {
  readonly id: string;
  readonly title: string;
  readonly rank: number;
}

export type QueryFacetOracleEvent =
  | {
      readonly type: "snapshot";
      readonly authority: "server-committed" | "provisional";
      readonly completeness: "complete" | "partial";
      readonly rows: readonly QueryFacetOracleRow[];
    }
  | { readonly type: "disconnect" }
  | { readonly type: "reconnect" }
  | { readonly type: "retire-scope" }
  | { readonly type: "dispose-final" };

export type QueryFacetOracleEmission =
  | {
      readonly type: "snapshot";
      readonly rows: readonly QueryFacetOracleRow[];
    }
  | { readonly type: "disconnect" }
  | { readonly type: "close" };

export interface QueryFacetOracleState {
  readonly latest: readonly QueryFacetOracleRow[] | null;
  readonly connected: boolean;
  readonly active: boolean;
  readonly retainedSnapshot: boolean;
  readonly emissions: readonly QueryFacetOracleEmission[];
}

export interface QueryFacetTraceFixture {
  readonly id:
    | "provisional-refusal"
    | "pk-derived-order"
    | "disconnect-reconnect"
    | "scope-retired-late-events"
    | "final-disposal-erasure";
  readonly primaryKey: readonly string[];
  readonly events: readonly QueryFacetOracleEvent[];
  readonly expected: QueryFacetOracleState;
}

const FACET_ROW_A = { id: "a", title: "Zulu", rank: 1 } as const;
const FACET_ROW_B = { id: "b", title: "Alpha", rank: 1 } as const;
const FACET_ROW_C = { id: "c", title: "C", rank: 2 } as const;
const FACET_LOCAL = { id: "local", title: "local", rank: 0 } as const;
const FACET_LATE = { id: "late", title: "late", rank: 0 } as const;
const FACET_PRIMARY_KEY = Object.freeze(["id"] as const);

export const V01_QUERY_FACET_TRACES: readonly QueryFacetTraceFixture[] = [
  {
    id: "provisional-refusal",
    primaryKey: FACET_PRIMARY_KEY,
    events: [
      {
        type: "snapshot",
        authority: "provisional",
        completeness: "complete",
        rows: [FACET_LOCAL],
      },
    ],
    expected: {
      latest: null,
      connected: true,
      active: true,
      retainedSnapshot: false,
      emissions: [],
    },
  },
  {
    id: "pk-derived-order",
    primaryKey: FACET_PRIMARY_KEY,
    events: [
      {
        type: "snapshot",
        authority: "server-committed",
        completeness: "complete",
        rows: [FACET_ROW_C, FACET_ROW_B, FACET_ROW_A],
      },
    ],
    expected: {
      latest: [FACET_ROW_A, FACET_ROW_B, FACET_ROW_C],
      connected: true,
      active: true,
      retainedSnapshot: true,
      emissions: [
        {
          type: "snapshot",
          rows: [FACET_ROW_A, FACET_ROW_B, FACET_ROW_C],
        },
      ],
    },
  },
  {
    id: "disconnect-reconnect",
    primaryKey: FACET_PRIMARY_KEY,
    events: [
      {
        type: "snapshot",
        authority: "server-committed",
        completeness: "complete",
        rows: [FACET_ROW_A],
      },
      { type: "disconnect" },
      { type: "reconnect" },
    ],
    expected: {
      latest: [FACET_ROW_A],
      connected: true,
      active: true,
      retainedSnapshot: true,
      emissions: [
        { type: "snapshot", rows: [FACET_ROW_A] },
        { type: "disconnect" },
        { type: "snapshot", rows: [FACET_ROW_A] },
      ],
    },
  },
  {
    id: "scope-retired-late-events",
    primaryKey: FACET_PRIMARY_KEY,
    events: [
      {
        type: "snapshot",
        authority: "server-committed",
        completeness: "complete",
        rows: [FACET_ROW_A],
      },
      { type: "retire-scope" },
      {
        type: "snapshot",
        authority: "server-committed",
        completeness: "complete",
        rows: [FACET_LATE],
      },
      { type: "disconnect" },
    ],
    expected: {
      latest: null,
      connected: false,
      active: false,
      retainedSnapshot: false,
      emissions: [{ type: "snapshot", rows: [FACET_ROW_A] }, { type: "close" }],
    },
  },
  {
    id: "final-disposal-erasure",
    primaryKey: FACET_PRIMARY_KEY,
    events: [
      {
        type: "snapshot",
        authority: "server-committed",
        completeness: "complete",
        rows: [FACET_ROW_A],
      },
      { type: "dispose-final" },
      { type: "reconnect" },
      {
        type: "snapshot",
        authority: "server-committed",
        completeness: "complete",
        rows: [FACET_LATE],
      },
    ],
    expected: {
      latest: null,
      connected: false,
      active: false,
      retainedSnapshot: false,
      emissions: [{ type: "snapshot", rows: [FACET_ROW_A] }],
    },
  },
];

const INITIAL_QUERY_FACET_STATE: QueryFacetOracleState = {
  latest: null,
  connected: true,
  active: true,
  retainedSnapshot: false,
  emissions: [],
};

export function runQueryFacetTrace(trace: QueryFacetTraceFixture): QueryFacetOracleState {
  let state = INITIAL_QUERY_FACET_STATE;
  for (const event of trace.events) {
    if (!state.active) continue;
    if (event.type === "snapshot") {
      if (event.authority !== "server-committed" || event.completeness !== "complete") {
        continue;
      }
      const rows = independentlyOrderFacetRows(event.rows, trace.primaryKey);
      if (rows === undefined) continue;
      state = {
        ...state,
        latest: rows,
        connected: true,
        retainedSnapshot: true,
        emissions: Object.freeze([
          ...state.emissions,
          Object.freeze({ type: "snapshot" as const, rows }),
        ]),
      };
    } else if (event.type === "disconnect") {
      state = {
        ...state,
        connected: false,
        emissions: Object.freeze([
          ...state.emissions,
          Object.freeze({ type: "disconnect" as const }),
        ]),
      };
    } else if (event.type === "reconnect") {
      if (state.connected || state.latest === null) continue;
      state = {
        ...state,
        connected: true,
        emissions: Object.freeze([
          ...state.emissions,
          Object.freeze({
            type: "snapshot" as const,
            rows: state.latest,
          }),
        ]),
      };
    } else if (event.type === "retire-scope") {
      state = {
        latest: null,
        connected: false,
        active: false,
        retainedSnapshot: false,
        emissions: Object.freeze([...state.emissions, Object.freeze({ type: "close" as const })]),
      };
    } else {
      state = {
        ...state,
        latest: null,
        connected: false,
        active: false,
        retainedSnapshot: false,
      };
    }
  }
  return Object.freeze({
    ...state,
    emissions: Object.freeze(state.emissions),
  });
}

function independentlyOrderFacetRows(
  rows: readonly QueryFacetOracleRow[],
  primaryKey: readonly string[],
): readonly QueryFacetOracleRow[] | undefined {
  if (primaryKey.length === 0 || new Set(primaryKey).size !== primaryKey.length) {
    return undefined;
  }
  const copied = rows.map((row) => Object.freeze({ ...row }));
  const seen = new Set<string>();
  for (const row of copied) {
    const key = independentlyEncodePrimaryKey(row, primaryKey);
    if (key === undefined || seen.has(key)) return undefined;
    seen.add(key);
  }
  return Object.freeze(
    copied.sort((left, right) => {
      const primary = left.rank - right.rank;
      if (primary !== 0) return primary;
      for (const field of primaryKey) {
        const leftValue = left[field as keyof QueryFacetOracleRow];
        const rightValue = right[field as keyof QueryFacetOracleRow];
        if (leftValue < rightValue) return -1;
        if (leftValue > rightValue) return 1;
      }
      return 0;
    }),
  );
}

function independentlyEncodePrimaryKey(
  row: QueryFacetOracleRow,
  primaryKey: readonly string[],
): string | undefined {
  const parts: string[] = [];
  for (const field of primaryKey) {
    if (!Object.prototype.hasOwnProperty.call(row, field)) return undefined;
    const value = row[field as keyof QueryFacetOracleRow];
    if (
      typeof value !== "string" &&
      typeof value !== "boolean" &&
      !(typeof value === "number" && Number.isFinite(value))
    ) {
      return undefined;
    }
    parts.push(`${typeof value}:${JSON.stringify(value)}`);
  }
  return JSON.stringify(parts);
}

export type QueryFacetTraceCandidate = (trace: QueryFacetTraceFixture) => QueryFacetOracleState;

export function findQueryFacetTraceCounterexample(
  candidate: QueryFacetTraceCandidate,
): QueryFacetTraceFixture | undefined {
  return V01_QUERY_FACET_TRACES.find(
    (trace) => JSON.stringify(candidate(trace)) !== JSON.stringify(trace.expected),
  );
}
