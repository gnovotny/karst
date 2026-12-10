import type { QueryFailure } from "./failure";

export type QueryStatus = "unresolved" | "pending" | "ready" | "stale" | "failed";

export interface UnresolvedQueryState {
  readonly status: "unresolved";
  readonly latest: undefined;
  readonly error: undefined;
}

export interface PendingQueryState {
  readonly status: "pending";
  readonly latest: undefined;
  readonly error: undefined;
}

export interface ReadyQueryState<Result> {
  readonly status: "ready";
  readonly value: Result;
  readonly latest: Result;
  readonly error: undefined;
}

export interface StaleQueryState<Result> {
  readonly status: "stale";
  readonly value: Result;
  readonly latest: Result;
  readonly error: QueryFailure | undefined;
}

export interface FailedQueryState {
  readonly status: "failed";
  readonly latest: undefined;
  readonly error: QueryFailure;
}

export type QueryState<Result = unknown> =
  | UnresolvedQueryState
  | PendingQueryState
  | ReadyQueryState<Result>
  | StaleQueryState<Result>
  | FailedQueryState;

export const UNRESOLVED_QUERY_STATE: UnresolvedQueryState = Object.freeze({
  status: "unresolved",
  latest: undefined,
  error: undefined,
});

export const PENDING_QUERY_STATE: PendingQueryState = Object.freeze({
  status: "pending",
  latest: undefined,
  error: undefined,
});

export function readyQueryState<Result>(value: Result): ReadyQueryState<Result> {
  return Object.freeze({
    status: "ready",
    value,
    latest: value,
    error: undefined,
  });
}

export function staleQueryState<Result>(
  value: Result,
  error?: QueryFailure,
): StaleQueryState<Result> {
  return Object.freeze({
    status: "stale",
    value,
    latest: value,
    error,
  });
}

export function failedQueryState(error: QueryFailure): FailedQueryState {
  return Object.freeze({
    status: "failed",
    latest: undefined,
    error,
  });
}

export function currentQueryValue<Result>(state: QueryState<Result>): Result | undefined {
  return state.status === "ready" || state.status === "stale" ? state.value : undefined;
}
