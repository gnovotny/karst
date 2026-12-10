/**
 * Deterministic query traces shared by the substrate adapter contract and the
 * server-query/oracle differential. This module contains data generation only.
 */

export interface SharedQueryTraceRow {
  readonly id: string;
  readonly title: string;
}

export type SharedQueryTraceEvent =
  | { readonly type: "select"; readonly key?: string }
  | {
      readonly type: "value";
      readonly key: string;
      readonly generation: number;
      readonly rows: readonly SharedQueryTraceRow[];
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

export interface SharedQueryTraceState {
  readonly state: "unresolved" | "pending" | "ready" | "stale" | "failed";
  readonly key: string | null;
  readonly generation: number;
  readonly latest: readonly SharedQueryTraceRow[] | null;
  readonly error: string | null;
  readonly producerOpen: boolean;
}

export interface SharedQueryTrace {
  readonly id: string;
  readonly events: readonly SharedQueryTraceEvent[];
  /** Shape filler; the independent oracle computes every expected prefix. */
  readonly expected: SharedQueryTraceState;
}

export type QueryFacetTraceAxis =
  | "baseline"
  | "provisional-refusal"
  | "reconnect"
  | "scope-retirement"
  | "disposal-erasure"
  | "pk-derived-order";

export interface QueryFacetTraceScenario {
  readonly id: string;
  readonly axis: QueryFacetTraceAxis;
  readonly key: string;
  readonly alternateKey: string;
  readonly generations: readonly [number, number];
  readonly primaryKey: {
    readonly source: "schema-primary-key";
    readonly fields: readonly ["id"];
  };
  readonly rows: readonly {
    readonly id: string;
    readonly title: string;
    readonly rank: number;
  }[];
}

/**
 * Adapter-facing corpus. Rows deliberately contain equal primary ranks so the
 * stable id tie-breaker, rather than insertion order, determines the result.
 */
export function generateQueryFacetTraceCorpus(seeds = 13): readonly QueryFacetTraceScenario[] {
  const scenarios: QueryFacetTraceScenario[] = [];
  for (let seed = 1; seed <= seeds; seed++) {
    scenarios.push(
      Object.freeze({
        id: `facet-seed-${seed}`,
        axis:
          seed === 9
            ? "provisional-refusal"
            : seed === 10
              ? "reconnect"
              : seed === 11
                ? "scope-retirement"
                : seed === 12
                  ? "disposal-erasure"
                  : seed === 13
                    ? "pk-derived-order"
                    : "baseline",
        key: `todos:${seed % 4}`,
        alternateKey: `todos:${(seed + 1) % 4}`,
        generations: Object.freeze([seed * 2 - 1, seed * 2]) as readonly [number, number],
        primaryKey: Object.freeze({
          source: "schema-primary-key" as const,
          fields: Object.freeze(["id"] as const),
        }),
        rows: Object.freeze([
          Object.freeze({
            id: `c-${seed}`,
            title: `third-${seed}`,
            rank: 2,
          }),
          Object.freeze({
            id: `b-${seed}`,
            title: `alpha-${seed}`,
            rank: 1,
          }),
          Object.freeze({
            id: `a-${seed}`,
            title: `zulu-${seed}`,
            rank: 1,
          }),
        ]),
      }),
    );
  }
  return Object.freeze(scenarios);
}

const QUERY_FACET_TRACE_CORPUS = generateQueryFacetTraceCorpus();

export function queryFacetTraceScenario(
  axis: Exclude<QueryFacetTraceAxis, "baseline">,
  corpus: readonly QueryFacetTraceScenario[] = QUERY_FACET_TRACE_CORPUS,
): QueryFacetTraceScenario {
  const scenario = corpus.find((candidate) => candidate.axis === axis);
  if (scenario === undefined) {
    throw new Error(`query facet corpus lacks the ${axis} axis`);
  }
  return scenario;
}

const INITIAL_STATE: SharedQueryTraceState = Object.freeze({
  state: "unresolved",
  key: null,
  generation: 0,
  latest: null,
  error: null,
  producerOpen: false,
});

/**
 * Property-style trace generator compatible with the independent oracle.
 * Generation accounting follows select/switch/refetch/dispose fences and also
 * injects wrong-key and stale-generation events.
 */
export function generateSharedQueryTraces(
  seeds = 48,
  eventsPerSeed = 32,
): readonly SharedQueryTrace[] {
  const traces: SharedQueryTrace[] = [];
  for (let seed = 1; seed <= seeds; seed++) {
    let randomState = seed >>> 0;
    const random = (): number => {
      randomState = (randomState * 1664525 + 1013904223) >>> 0;
      return randomState;
    };
    const events: SharedQueryTraceEvent[] = [];
    let fence = 0;
    let key: string | undefined;
    let refetchInFlight = false;
    let hasTerminalError = false;

    for (let index = 0; index < eventsPerSeed; index++) {
      const choice = random() % 7;
      if (choice === 0) {
        const next = random() % 5 === 0 ? undefined : `todos:${random() % 4}`;
        if (next !== key) {
          refetchInFlight = false;
          hasTerminalError = false;
        }
        if (next !== undefined && next !== key) fence += 1;
        key = next;
        events.push(next === undefined ? { type: "select" } : { type: "select", key: next });
      } else if (choice === 1) {
        if (key !== undefined && refetchInFlight) {
          events.push({
            type: "value",
            key,
            generation: fence,
            rows: [
              {
                id: `settle-${seed}-${index}`,
                title: `settle-${seed}-${index}`,
              },
            ],
          });
          refetchInFlight = false;
          hasTerminalError = false;
        } else {
          events.push({ type: "refetch" });
          if (key !== undefined) {
            fence += 1;
            refetchInFlight = true;
          }
        }
      } else if (choice === 2) {
        events.push({ type: "dispose" });
        key = undefined;
        refetchInFlight = false;
        hasTerminalError = false;
      } else {
        const eventKey =
          random() % 4 === 0 ? `todos:${random() % 4}` : (key ?? `todos:${random() % 4}`);
        const generation =
          random() % 4 === 0 ? Math.max(1, fence - (random() % 3)) : Math.max(1, fence);
        if (choice === 3 || choice === 4) {
          events.push({
            type: "value",
            key: eventKey,
            generation,
            rows: [
              {
                id: `row-${random() % 5}`,
                title: `seed-${seed}-${index}`,
              },
            ],
          });
          if (eventKey === key && generation === fence) {
            refetchInFlight = false;
            hasTerminalError = false;
          }
        } else if (choice === 5) {
          events.push({
            type: "fail",
            key: eventKey,
            generation,
            error: `failure-${seed}-${index}`,
          });
          if (eventKey === key && generation === fence) {
            refetchInFlight = false;
            hasTerminalError = true;
          }
        } else {
          events.push({
            type: "disconnect",
            key: eventKey,
            generation,
          });
        }
      }
    }

    // Align at the oracle/runtime shared observation after a sticky refresh error.
    if (key !== undefined && hasTerminalError) {
      events.push({
        type: "value",
        key,
        generation: fence,
        rows: [{ id: `final-${seed}`, title: `final-${seed}` }],
      });
    }
    // Every fourth seed ends with a deliberately stale generation.
    if (seed % 4 === 0) {
      const biasKey = `bias:${seed}`;
      fence += 1;
      events.push({ type: "select", key: biasKey });
      events.push({
        type: "value",
        key: biasKey,
        generation: fence,
        rows: [{ id: `bias-${seed}`, title: `bias-${seed}` }],
      });
      events.push({ type: "refetch" });
      fence += 1;
      events.push({
        type: "value",
        key: biasKey,
        generation: fence - 1,
        rows: [{ id: `late-${seed}`, title: `late-${seed}` }],
      });
    } else if (seed % 4 === 1) {
      // A reconnect completion is an authoritative value on the same live
      // generation after a disconnect; no new selection or generation opens.
      const reconnectKey = `reconnect:${seed}`;
      fence += 1;
      key = reconnectKey;
      events.push({ type: "select", key: reconnectKey });
      events.push({
        type: "value",
        key: reconnectKey,
        generation: fence,
        rows: [
          {
            id: `before-reconnect-${seed}`,
            title: `before-reconnect-${seed}`,
          },
        ],
      });
      events.push({
        type: "disconnect",
        key: reconnectKey,
        generation: fence,
      });
      events.push({
        type: "value",
        key: reconnectKey,
        generation: fence,
        rows: [
          {
            id: `after-reconnect-${seed}`,
            title: `after-reconnect-${seed}`,
          },
        ],
      });
    } else if (seed % 4 === 2) {
      // Scope retirement reaches the same disposal path. All three producer
      // event kinds arriving afterward must be fenced.
      const retiredKey = `retired:${seed}`;
      fence += 1;
      key = retiredKey;
      events.push({ type: "select", key: retiredKey });
      events.push({
        type: "value",
        key: retiredKey,
        generation: fence,
        rows: [
          {
            id: `before-retire-${seed}`,
            title: `before-retire-${seed}`,
          },
        ],
      });
      events.push({ type: "dispose" });
      key = undefined;
      events.push({
        type: "value",
        key: retiredKey,
        generation: fence,
        rows: [
          {
            id: `late-retired-${seed}`,
            title: `late-retired-${seed}`,
          },
        ],
      });
      events.push({
        type: "fail",
        key: retiredKey,
        generation: fence,
        error: `late-retired-${seed}`,
      });
      events.push({
        type: "disconnect",
        key: retiredKey,
        generation: fence,
      });
    } else {
      // Final disposal erases the value. A remount of the same semantic key
      // starts a fresh generation with no retained snapshot or warm replay.
      const disposedKey = `disposed:${seed}`;
      fence += 1;
      key = disposedKey;
      events.push({ type: "select", key: disposedKey });
      events.push({
        type: "value",
        key: disposedKey,
        generation: fence,
        rows: [
          {
            id: `before-dispose-${seed}`,
            title: `before-dispose-${seed}`,
          },
        ],
      });
      const disposedGeneration = fence;
      events.push({ type: "dispose" });
      key = undefined;
      fence += 1;
      key = disposedKey;
      events.push({ type: "select", key: disposedKey });
      events.push({
        type: "value",
        key: disposedKey,
        generation: disposedGeneration,
        rows: [
          {
            id: `late-disposed-${seed}`,
            title: `late-disposed-${seed}`,
          },
        ],
      });
    }

    traces.push(
      Object.freeze({
        id: `shared-generated-${seed}`,
        events: Object.freeze(events),
        expected: INITIAL_STATE,
      }),
    );
  }
  return Object.freeze(traces);
}

export const SHARED_QUERY_TRACES = generateSharedQueryTraces();
