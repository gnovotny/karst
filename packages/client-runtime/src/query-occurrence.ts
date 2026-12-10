/**
 * Owner-bound server-query lifecycle. Names neither a store-node kind nor a
 * side table — one callable occurrence, one injected `QueryBinding`.
 */
import type {
  ActiveQuerySnapshotCapture,
  QueryRuntime,
  QuerySelectResult,
  QuerySelection,
  QuerySnapshotTarget,
  QueryState,
  QueryStateListener,
  QuerySubscriberIdentity,
  SanitizedQueryFault,
} from "@karst/server-operation/query";

/**
 * The only query-lifecycle capability an occurrence needs.
 *
 * `QueryRuntime` satisfies this structurally. Scope retirement and shutdown
 * remain host/runtime concerns and are deliberately absent from this narrower
 * injected port.
 */
export type QueryOccurrenceRuntimePort = Pick<QueryRuntime, "openBinding">;

/**
 * The structural-disposal capability an occurrence needs.
 *
 * `ManagedResourceRegistry` satisfies this structurally. Registering as `cleanup`
 * makes owner teardown → `releaseOwner(owner)` the one structural disposal
 * path. `consume` lets an explicit occurrence disposal remove its ledger
 * token without invoking it twice.
 */
export interface QueryOccurrenceResourcePort {
  readonly register: (owner: string, kind: "cleanup", release: () => void) => number;
  readonly consume: (owner: string, token: number) => void;
}

export interface CreateQueryOccurrenceOptions {
  /** Exact runtime owner id used by the structural resource ledger. */
  readonly owner: string;
  /** Exact query-use carrier identity within that owner. */
  readonly occurrence: string;
  /** Injected deep lifecycle; never discovered from ambient state. */
  readonly runtime: QueryOccurrenceRuntimePort;
  /** Injected owner resource ledger; never replaced by a query-local ledger. */
  readonly resources: QueryOccurrenceResourcePort;
}

/**
 * Callable current-value projection plus the complete query state fact.
 *
 * State is imported from `@karst/server-operation/query`; this surface does not
 * translate it into another vocabulary or introduce a sixth state. `latest` and `error` are
 * always fields of the current exact key.
 */
export interface QueryOccurrence<Result = unknown> {
  (): Result | undefined;
  readonly identity: QuerySubscriberIdentity;
  readonly select: <Args extends readonly unknown[]>(
    selection: QuerySelection<Args, Result> | undefined,
  ) => QuerySelectResult;
  readonly state: () => QueryState<Result>;
  readonly latest: () => Result | undefined;
  readonly error: () => QueryState<Result>["error"];
  readonly onStateChange: (listener: QueryStateListener<Result>) => () => void;
  readonly refetch: () => boolean;
  readonly captureSnapshotTarget: () => QuerySnapshotTarget | undefined;
  readonly captureActiveSnapshot: () => ActiveQuerySnapshotCapture | undefined;
  readonly dispose: () => void;
}

export type CreateQueryOccurrenceResult<Result = unknown> =
  | {
      readonly ok: true;
      readonly occurrence: QueryOccurrence<Result>;
    }
  | {
      readonly ok: false;
      readonly fault: SanitizedQueryFault;
    };

/**
 * Bind one exact runtime owner/read occurrence to the injected query runtime.
 *
 * Projects a {@link QueryBinding}; it does not cache, translate, or
 * independently transition query state.
 */
export function createQueryOccurrence<Result = unknown>(
  options: CreateQueryOccurrenceOptions,
): CreateQueryOccurrenceResult<Result> {
  const opened = options.runtime.openBinding<Result>(
    Object.freeze({
      owner: options.owner,
      occurrence: options.occurrence,
    }),
  );
  if (!opened.ok) return opened;

  const { binding } = opened;
  let disposed = false;

  const release = (): void => {
    if (disposed) return;
    disposed = true;
    binding.dispose();
  };
  const token = options.resources.register(options.owner, "cleanup", release);

  const occurrence = Object.assign((): Result | undefined => binding.value(), {
    identity: binding.identity,
    select: <Args extends readonly unknown[]>(
      selection: QuerySelection<Args, Result> | undefined,
    ): QuerySelectResult => binding.select(selection),
    state: (): QueryState<Result> => binding.state(),
    latest: (): Result | undefined => binding.latest(),
    error: (): QueryState<Result>["error"] => binding.error(),
    onStateChange: (listener: QueryStateListener<Result>): (() => void) =>
      binding.onStateChange(listener),
    refetch: (): boolean => binding.refetch(),
    captureSnapshotTarget: (): QuerySnapshotTarget | undefined => binding.captureSnapshotTarget(),
    captureActiveSnapshot: (): ActiveQuerySnapshotCapture | undefined =>
      binding.captureActiveSnapshot(),
    dispose: (): void => {
      if (disposed) return;
      options.resources.consume(options.owner, token);
      release();
    },
  });

  return Object.freeze({
    ok: true,
    occurrence: Object.freeze(occurrence),
  });
}
