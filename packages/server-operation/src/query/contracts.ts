import type { TransportTupleContract, TransportValueContract } from "../index";

import type { QueryScopeId, QueryVersionId } from "./identity";
import type { ChangeCursor } from "./change-stream";
import type { QueryFailure, SanitizedQueryFault } from "./failure";

/**
 * Immutable, graph-derived contract for one semantic query version.
 *
 * A version commits the vehicle, ordering, contracts, authority, and other
 * meaning-bearing pins. The lifecycle does not inspect or reconstruct those
 * ingredients.
 */
export interface QueryContract<
  Args extends readonly unknown[] = readonly unknown[],
  Result = unknown,
> {
  readonly versionId: QueryVersionId;
  readonly arguments: TransportTupleContract;
  readonly result: TransportValueContract;
  /** Type-only witnesses; no values or authority are stored here. */
  readonly __types?: {
    readonly args: Args;
    readonly result: Result;
  };
}

export interface PreparedQuerySelection<
  Args extends readonly unknown[] = readonly unknown[],
  Result = unknown,
> {
  readonly contract: QueryContract<Args, Result>;
  readonly arguments: Args;
  readonly encodedArguments: string;
  readonly scope: QueryScopeId;
}

/** Correlation supplied to the sole authoritative live producer. */
export interface QueryProducerRequest {
  /** Start a new authoritative read; cached/in-flight pre-commit values cannot satisfy it. */
  readonly afterCommit?: true;
  readonly versionId: QueryVersionId;
  readonly arguments: readonly unknown[];
  readonly encodedArguments: string;
  readonly scope: QueryScopeId;
  readonly generation: number;
}

export interface AuthoritativeSnapshot {
  readonly type: "snapshot";
  readonly generation: number;
  readonly authority: "server-committed";
  readonly completeness: "complete";
  readonly value: unknown;
  /** Stream head paired with this exact value by its response metadata; absent when unknown. */
  readonly head?: ChangeCursor;
}

declare const QUERY_SNAPSHOT_TARGET: unique symbol;

/** Runtime-local, non-serializable authority to one exact active query generation. */
export interface QuerySnapshotTarget {
  readonly [QUERY_SNAPSHOT_TARGET]: never;
}

/**
 * One synchronous capture of the binding selected at mutation dispatch.
 *
 * The opaque target retains scope and producer-generation authority inside
 * QueryRuntime. Only the already-validated arguments and semantic version are
 * exposed for the generated active-key request; the host scope itself never
 * becomes serializable client data.
 */
export interface ActiveQuerySnapshotCapture {
  readonly target: QuerySnapshotTarget;
  readonly versionId: QueryVersionId;
  readonly arguments: readonly unknown[];
  readonly encodedArguments: string;
}

/**
 * A committed snapshot delivered outside the live producer callback.
 *
 * `target` is minted from an active binding before dispatch. It binds the
 * semantic identity, opaque host scope and producer generation without
 * putting any of them on the response. `sequence` is reconstructed from the
 * matching submission ledger record. The response contributes only `value`.
 */
export interface QuerySnapshotOffer {
  readonly target: QuerySnapshotTarget;
  /** Monotonic order from the matching local submission record. */
  readonly sequence: number;
  readonly value: unknown;
  /** Stream head paired with `value` by its response metadata; absent when unknown. */
  readonly head?: ChangeCursor;
}

export type QuerySnapshotOfferResult =
  | { readonly status: "installed" }
  | { readonly status: "superseded" }
  /**
   * The target's entry closed because its last view left (not a scope retirement): no view
   * remains to cover, so the value is not installed and the offer is obsolete, not pending. A live
   * entry of the same key mounted since then is refetched instead.
   */
  | { readonly status: "departed" }
  | {
      readonly status: "refused";
      readonly fault: SanitizedQueryFault;
    };

/**
 * An adapter-reduced ordered delta.
 *
 * The adapter reports the complete result deterministically obtained by
 * applying its ordered delta. This lifecycle validates that result exactly as
 * it validates a snapshot; provisional or partial values have no event shape.
 */
export interface AuthoritativeDelta {
  readonly type: "delta";
  readonly generation: number;
  readonly authority: "server-committed";
  readonly completeness: "complete";
  readonly value: unknown;
}

export interface QueryDisconnect {
  readonly type: "disconnect";
  readonly generation: number;
}

export interface QueryTerminalFailure {
  readonly type: "failure";
  readonly generation: number;
  readonly failure: QueryFailure;
}

export interface QueryProducerClose {
  readonly type: "close";
  readonly generation: number;
}

export type QueryProducerEvent =
  | AuthoritativeSnapshot
  | AuthoritativeDelta
  | QueryDisconnect
  | QueryTerminalFailure
  | QueryProducerClose;

export interface QueryProducerSink {
  readonly publish: (event: QueryProducerEvent) => void;
}

export interface QueryProducerSubscription {
  /** Must be idempotent. Correctness never depends on physical cancellation. */
  readonly dispose: () => void;
}

/**
 * Sole port consumed by the deep lifecycle. The neutral facet is
 * structurally aligned to this port without importing this package.
 */
export interface QueryProducerPort {
  readonly open: (
    request: QueryProducerRequest,
    sink: QueryProducerSink,
  ) => QueryProducerSubscription;
}

/**
 * Explicit negative surface. These capabilities are not runtime
 * methods and must be introduced only by a later accepted delivery layer.
 */
export const DEFERRED_QUERY_FEATURES = Object.freeze([
  "preload",
  "ssr",
  "hydration",
  "retained-snapshot",
  "remount-retention",
  "hot-version-carryover",
  "one-shot-fallback",
  "dynamic-query-selection",
  "cross-principal-caching",
] as const);

export type DeferredQueryFeature = (typeof DEFERRED_QUERY_FEATURES)[number];
