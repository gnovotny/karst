/** Revision history and milestone diagnostics. Parameter unions are owned by the diagnostic registry. */
export type HistoryRequestReasonV1 =
  | "request-shape"
  | "metadata"
  | "bound"
  | "unsupported-operation";
export type HistoryStateReasonV1 =
  | "missing-revision"
  | "missing-milestone"
  | "completed-milestone"
  | "empty-milestone"
  | "stale-observation"
  | "dirty-draft"
  | "dirty-workspace"
  | "historical-mode"
  | "invocation-conflict"
  | "target-mismatch";
export type HistoryActivationReasonV1 =
  | "artifacts-unavailable"
  | "runtime-incompatible"
  | "activation-failed"
  | "superseded";

export class HistoryRequestError extends Error {
  readonly code = "KST_HISTORY_REQUEST_INVALID";
  readonly fault = "user";
  readonly repair;
  constructor(
    readonly reason: HistoryRequestReasonV1,
    message: string,
    field?: string,
  ) {
    super(message);
    this.name = "HistoryRequestError";
    this.repair = Object.freeze({
      id: "fix-history-request" as const,
      params: Object.freeze({ reason, ...(field === undefined ? {} : { field }) }),
    });
  }
}

/**
 * KST_HISTORY_STATE_CONFLICT, or for `database-unavailable` the system fault
 * KST_SHAPE_ASSESSMENT_DATABASE_UNAVAILABLE: the history paths carry both as one refusal.
 */
export class HistoryStateError extends Error {
  readonly code: "KST_HISTORY_STATE_CONFLICT" | "KST_SHAPE_ASSESSMENT_DATABASE_UNAVAILABLE";
  readonly fault: "user" | "system";
  readonly repair;
  constructor(
    readonly reason: HistoryStateReasonV1 | "database-unavailable",
    message: string,
  ) {
    super(message);
    this.name = "HistoryStateError";
    const unavailable = reason === "database-unavailable";
    this.code = unavailable
      ? "KST_SHAPE_ASSESSMENT_DATABASE_UNAVAILABLE"
      : "KST_HISTORY_STATE_CONFLICT";
    this.fault = unavailable ? "system" : "user";
    this.repair = Object.freeze({
      id: unavailable ? ("retry-after" as const) : ("resolve-history-state" as const),
      params: Object.freeze({ reason }),
    });
  }
}

export class HistoryActivationError extends Error {
  readonly code = "KST_HISTORY_TARGET_NOT_ACTIVATABLE";
  readonly fault = "user";
  readonly repair;
  constructor(
    readonly reason: HistoryActivationReasonV1,
    message: string,
  ) {
    super(message);
    this.name = "HistoryActivationError";
    this.repair = Object.freeze({
      id: "choose-history-target" as const,
      params: Object.freeze({ reason }),
    });
  }
}

/**
 * The project database cannot be read for an admission's shape assessment right now (stopped while
 * the application runs, or a worker in transition): KST_SHAPE_ASSESSMENT_DATABASE_UNAVAILABLE. Retry once it settles.
 */
export function projectDatabaseUnavailable(detail: string): HistoryStateError {
  return new HistoryStateError(
    "database-unavailable",
    `The project database is unavailable for the shape assessment: ${detail}. Retry once it settles.`,
  );
}
