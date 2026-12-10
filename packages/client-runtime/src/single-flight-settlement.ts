import type {
  ChangeCursor,
  QueryRuntime,
  QuerySnapshotOfferResult,
  QuerySnapshotTarget,
  SanitizedQueryFault,
} from "@karst/server-operation/query";
import type { InvocationId } from "@karst/server-operation";

import type { SubmissionId, SubmissionLedger, SubmissionRecord } from "./submission-ledger";

export interface SingleFlightCommittedSnapshot {
  /** Runtime-local target captured from the active query before dispatch. */
  readonly target: QuerySnapshotTarget;
  /** The exact value carried by this action response's flight payload. */
  readonly value: unknown;
  /** Stream head the response's metadata pairs with `value`; absent when unpaired. */
  readonly head?: ChangeCursor;
}

export interface SettleSingleFlightSubmissionInput<Result> {
  readonly ledger: Pick<
    SubmissionLedger,
    "settlementContext" | "settleSucceeded" | "settleCommittedFailure" | "subscribe"
  >;
  readonly queries: Pick<QueryRuntime, "offerSnapshot" | "refreshSnapshot">;
  readonly submissionId: SubmissionId;
  readonly invocationId: InvocationId;
  /** Locally generated action identity; never read from the response. */
  readonly actionId: string;
  readonly result: Result;
  /** Re-enter the invocation owner before delayed terminal publication. */
  readonly enqueueSettlement?: (settle: () => void) => void;
  readonly snapshots: readonly SingleFlightCommittedSnapshot[];
}

export type SingleFlightSettlementFault = {
  readonly code: "KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN";
  readonly fault: "system";
  readonly message: "single-flight submission settlement invariant";
  readonly params: {
    readonly submissionId: string;
    readonly phase: "single-flight-settlement";
  };
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly submissionId: string;
      readonly phase: "single-flight-settlement";
    };
  };
};

export type SingleFlightSubmissionSettlementResult =
  | {
      readonly status: "settled";
      readonly record: Extract<SubmissionRecord, { readonly status: "succeeded" }>;
      readonly snapshots: readonly QuerySnapshotOfferResult[];
    }
  | {
      readonly status: "failed";
      readonly record: Extract<SubmissionRecord, { readonly status: "failed" }>;
      readonly snapshots: readonly QuerySnapshotOfferResult[];
    }
  | {
      readonly status: "awaiting-query";
      readonly snapshots: readonly QuerySnapshotOfferResult[];
    }
  | {
      readonly status: "refused";
      readonly fault: SanitizedQueryFault | SingleFlightSettlementFault;
      readonly snapshots: readonly QuerySnapshotOfferResult[];
    };

export function singleFlightSettlementFault(
  submissionId: SubmissionId,
): SingleFlightSettlementFault {
  const params = Object.freeze({
    submissionId: String(submissionId),
    phase: "single-flight-settlement" as const,
  });
  return Object.freeze({
    code: "KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN",
    fault: "system",
    message: "single-flight submission settlement invariant",
    params,
    repair: Object.freeze({ id: "report-system-fault", params }),
  });
}

/**
 * Install the response's committed query bases before making the matching
 * submission terminal. Superseded evidence keeps the submission live until its
 * entry shows a post-commit read: one already paired at or past the snapshot's
 * head, one in flight that lands there, or else a fresh read. A refused offer
 * never publishes success. A target
 * whose view departed (its query entry closed with its last view, as when
 * navigation disposed the route that read it) is obsolete coverage: it is not
 * installed anywhere and does not hold the durable outcome.
 */
export function settleSingleFlightSubmission<Result>(
  input: SettleSingleFlightSubmissionInput<Result>,
): SingleFlightSubmissionSettlementResult {
  const context = input.ledger.settlementContext(input.submissionId, input.invocationId);
  if (context === undefined || context.actionId !== input.actionId) {
    return Object.freeze({
      status: "refused",
      fault: singleFlightSettlementFault(input.submissionId),
      snapshots: Object.freeze([]),
    });
  }
  const snapshots: QuerySnapshotOfferResult[] = [];
  const superseded: SingleFlightCommittedSnapshot[] = [];
  for (const snapshot of input.snapshots) {
    let offered: QuerySnapshotOfferResult;
    try {
      offered = input.queries.offerSnapshot(
        Object.freeze({
          target: snapshot.target,
          sequence: context.sequence,
          value: snapshot.value,
          ...(snapshot.head === undefined ? {} : { head: snapshot.head }),
        }),
      );
    } catch {
      return Object.freeze({
        status: "refused",
        fault: singleFlightSettlementFault(input.submissionId),
        snapshots: Object.freeze(snapshots),
      });
    }
    snapshots.push(offered);
    if (offered.status === "departed") continue;
    if (offered.status === "refused") {
      return Object.freeze({
        status: "refused",
        fault: offered.fault,
        snapshots: Object.freeze(snapshots),
      });
    }
    if (offered.status === "superseded") {
      superseded.push(snapshot);
    }
  }

  if (superseded.length > 0) {
    resumeAfterQueryRefresh(input, superseded);
    return Object.freeze({ status: "awaiting-query", snapshots: Object.freeze(snapshots) });
  }

  const settled = input.ledger.settleSucceeded(
    input.submissionId,
    input.invocationId,
    input.result,
  );
  const frozenSnapshots = Object.freeze(snapshots);
  if (settled === undefined) {
    return Object.freeze({
      status: "refused",
      fault: singleFlightSettlementFault(input.submissionId),
      snapshots: frozenSnapshots,
    });
  }
  if (settled.status === "succeeded") {
    return Object.freeze({
      status: "settled",
      record: settled,
      snapshots: frozenSnapshots,
    });
  }
  if (settled.status === "failed") {
    return Object.freeze({
      status: "failed",
      record: settled,
      snapshots: frozenSnapshots,
    });
  }
  return Object.freeze({
    status: "refused",
    fault: singleFlightSettlementFault(input.submissionId),
    snapshots: frozenSnapshots,
  });
}

/** Own the continuation until every captured query is covered or the submission leaves. */
function resumeAfterQueryRefresh<Result>(
  input: SettleSingleFlightSubmissionInput<Result>,
  targets: readonly SingleFlightCommittedSnapshot[],
): void {
  let active = true;
  let remaining = targets.length;
  let queued = false;
  const disposers: Array<() => void> = [];
  const stop = (): void => {
    if (!active) return;
    active = false;
    for (const dispose of disposers) dispose();
  };
  const current = (): boolean =>
    input.ledger.settlementContext(input.submissionId, input.invocationId)?.actionId ===
    input.actionId;
  disposers.push(
    input.ledger.subscribe(() => {
      if (!current()) stop();
    }),
  );
  const finish = (fault?: SanitizedQueryFault | SingleFlightSettlementFault): void => {
    if (!active || queued) return;
    queued = true;
    // A producer may publish synchronously from open(). Return the pending record
    // before allowing the continuation to publish terminal state.
    queueMicrotask(() => {
      if (!active || !current()) {
        stop();
        return;
      }
      stop();
      const settle = (): void => {
        if (!current()) return;
        if (fault === undefined) {
          input.ledger.settleSucceeded(input.submissionId, input.invocationId, input.result);
        } else {
          input.ledger.settleCommittedFailure(
            input.submissionId,
            input.invocationId,
            input.result,
            fault,
          );
        }
      };
      if (input.enqueueSettlement === undefined) settle();
      else input.enqueueSettlement(settle);
    });
  };
  for (const { target, head } of targets) {
    if (!active || queued) break;
    try {
      const dispose = input.queries.refreshSnapshot(
        target,
        (result) => {
          if (!active || queued) return;
          if (result.status === "installed" || result.status === "departed") {
            remaining -= 1;
            if (remaining === 0) finish();
          } else {
            finish(
              result.status === "refused"
                ? result.fault
                : singleFlightSettlementFault(input.submissionId),
            );
          }
        },
        head,
      );
      if (active) disposers.push(dispose);
      else dispose();
    } catch {
      finish(singleFlightSettlementFault(input.submissionId));
    }
  }
}
