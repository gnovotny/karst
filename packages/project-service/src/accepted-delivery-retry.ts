import type {
  AcceptedProjectRevisionV3,
  NativeAcceptedProjectHistory,
} from "@karst/authoring/project-session";
import type { RestoreDeliveryObservationV1 } from "@karst/authoring/project-history-metadata";
import { projectInspectDiagnosticFrom, type ProjectInspectDiagnostic } from "./control-protocol.js";
import { errorDetail } from "@karst/authoring-surface/project-diagnostic";
import { projectHostFailed } from "./diagnostics.js";
import type { FinalAuthoringDeliveryV1 } from "./project-authoring-invocation.js";

/**
 * Pending accepted delivery shared by both source coordinators: the retry
 * scheduler and its backoff, the candidate disposition of a held delivery, and
 * the KST_DELIVERY_PENDING row that status reports while a delivery is pending.
 */

const DELIVERY_RETRY_BASE_MS = 5_000;
const DELIVERY_RETRY_MAX_MS = 30_000;

function deliveryRetryDelay(attempt: number, baseMs = DELIVERY_RETRY_BASE_MS): number {
  return Math.min(DELIVERY_RETRY_MAX_MS, baseMs * 2 ** Math.min(attempt - 1, 3));
}

function candidateDisposition(value: unknown): "transient" | "permanent" | undefined {
  if (typeof value !== "object" || value === null || !("candidateDisposition" in value)) {
    return undefined;
  }
  return value.candidateDisposition === "transient" || value.candidateDisposition === "permanent"
    ? value.candidateDisposition
    : undefined;
}

function deliveryCandidateDisposition(
  delivery: FinalAuthoringDeliveryV1,
): "transient" | "permanent" | undefined {
  const dispositions = [
    delivery.sourceSynchronization,
    delivery.application,
    delivery.servedPromotion,
  ].flatMap((phase) => ("diagnostics" in phase ? phase.diagnostics.map(candidateDisposition) : []));
  return dispositions.includes("permanent")
    ? "permanent"
    : dispositions.includes("transient")
      ? "transient"
      : undefined;
}

export function restoreDeliveryObservation(
  delivered: FinalAuthoringDeliveryV1,
): RestoreDeliveryObservationV1 {
  return Object.freeze({
    sourceSynchronization: Object.freeze({ kind: delivered.sourceSynchronization.kind }),
    application: Object.freeze({ kind: delivered.application.kind }),
    servedPromotion: Object.freeze({ kind: delivered.servedPromotion.kind }),
  });
}

/** A coded delivery or workspace error as status reports it; an uncoded one is a host failure at `root`. */
export function inspectWorkspaceDiagnostic(root: string, error: unknown): ProjectInspectDiagnostic {
  if (
    typeof error !== "object" ||
    error === null ||
    !("code" in error) ||
    typeof error.code !== "string" ||
    !("fault" in error) ||
    (error.fault !== "user" && error.fault !== "system")
  ) {
    const detail =
      typeof error === "object" &&
      error !== null &&
      "kind" in error &&
      typeof error.kind === "string" &&
      "reason" in error &&
      typeof error.reason === "string"
        ? `${error.kind} (${error.reason})`
        : errorDetail(error);
    return projectInspectDiagnosticFrom(
      projectHostFailed(root, "session-state-failed", detail, error),
    );
  }
  const repair =
    "repair" in error
      ? error.repair
      : "repairId" in error &&
          typeof error.repairId === "string" &&
          "params" in error &&
          Array.isArray(error.params) &&
          error.params.every(
            (row) =>
              typeof row === "object" &&
              row !== null &&
              "key" in row &&
              typeof row.key === "string" &&
              "value" in row &&
              typeof row.value === "string",
          )
        ? {
            id: error.repairId,
            params: Object.fromEntries(error.params.map((row) => [row.key, row.value])),
          }
        : undefined;
  return projectInspectDiagnosticFrom({
    code: error.code,
    fault: error.fault,
    message:
      "message" in error && typeof error.message === "string"
        ? error.message
        : `Native project preparation reported ${error.code}.`,
    ...(repair === undefined ? {} : { repair }),
  });
}

/** The diagnostics of a delivery's phases, as status reports them. */
function deliveryDiagnostics(
  root: string,
  delivered: FinalAuthoringDeliveryV1,
): readonly ProjectInspectDiagnostic[] {
  return Object.freeze(
    [delivered.sourceSynchronization, delivered.application, delivered.servedPromotion].flatMap(
      (phase) =>
        "diagnostics" in phase
          ? phase.diagnostics.map((row) => inspectWorkspaceDiagnostic(root, row))
          : [],
    ),
  );
}

/**
 * Accepted deliveries whose save was answered at `serving`, while their tail (records, predecessor
 * retirement, the host's activation-row acknowledgement, `completeDelivery`) runs. Every commit
 * waits for them (`drained`), so no acceptance supersedes a revision browsers already serve before
 * its delivery completes; redelivery and status treat the record as delivering, not pending.
 */
export interface AnsweredDeliveriesV1 {
  /**
   * Runs one delivery of `acceptedRecordId`. Its `serving` call enters the record's tail and then
   * calls `serving`; the record leaves its tail when the delivery settles.
   */
  deliver<T>(
    acceptedRecordId: string,
    run: (serving: () => void) => Promise<T>,
    serving: () => void,
  ): Promise<T>;
  /** When the record's answered tail started (`performance.now()`), or undefined outside one. */
  tailStartedAt(acceptedRecordId: string): number | undefined;
  /** Settles once no answered delivery is in its tail. */
  drained(): Promise<void>;
}

/** An answered tail running this long has stalled: status reports its pending delivery again. */
export const ANSWERED_TAIL_STALL_MS = DELIVERY_RETRY_BASE_MS;

export function createAnsweredDeliveriesV1(): AnsweredDeliveriesV1 {
  const tails = new Map<Promise<void>, Readonly<{ record: string; startedAt: number }>>();
  return Object.freeze<AnsweredDeliveriesV1>({
    deliver(acceptedRecordId, run, serving) {
      let entry: Promise<void> | undefined;
      let leave: () => void = () => undefined;
      const left = (): void => {
        if (entry !== undefined) tails.delete(entry);
        leave();
      };
      const delivering = run(() => {
        if (entry === undefined) {
          entry = new Promise<void>((resolve) => {
            leave = resolve;
          });
          tails.set(entry, { record: acceptedRecordId, startedAt: performance.now() });
        }
        serving();
      });
      void delivering.then(left, left);
      return delivering;
    },
    tailStartedAt(acceptedRecordId) {
      for (const tail of tails.values())
        if (tail.record === acceptedRecordId) return tail.startedAt;
      return undefined;
    },
    async drained() {
      while (tails.size > 0) await Promise.all(tails.keys());
    },
  });
}

/** A coordinator's last redelivery diagnostics and the accepted record they describe. */
type RecordedDeliveryDiagnosticsV1 = Readonly<{
  selector: string;
  rows: readonly ProjectInspectDiagnostic[];
}> | null;

/**
 * The recorded rows while history's delivery record is still the one they
 * describe. A later delivery of a newer revision makes them stale.
 */
function currentDeliveryDiagnostics(
  history: Pick<NativeAcceptedProjectHistory, "deliveryStatus">,
  recorded: RecordedDeliveryDiagnosticsV1,
): readonly ProjectInspectDiagnostic[] {
  if (recorded === null) return [];
  const status = history.deliveryStatus();
  return status.kind !== "none" && status.accepted.acceptedRecordId === recorded.selector
    ? recorded.rows
    : [];
}

/** Whether a settled delivery still owes serving: its source, application or promotion is held or pending. */
function deliveryNeedsRetry(delivered: FinalAuthoringDeliveryV1): boolean {
  const source = delivered.sourceSynchronization.kind;
  return (
    (source !== "synchronized" && source !== "not-applicable") ||
    delivered.application.kind === "held" ||
    delivered.application.kind === "unavailable" ||
    delivered.servedPromotion.kind === "held" ||
    delivered.servedPromotion.kind === "unavailable" ||
    delivered.servedPromotion.kind === "pending"
  );
}

/**
 * Appends KST_DELIVERY_PENDING `retry-pending-delivery` while history holds a pending delivery that no row names
 * yet, except while that record's answered tail runs and has not stalled.
 */
export function withPendingDeliveryDiagnostic(
  history: Pick<NativeAcceptedProjectHistory, "deliveryStatus">,
  diagnostics: ProjectInspectDiagnostic[],
  answered?: Pick<AnsweredDeliveriesV1, "tailStartedAt">,
): readonly ProjectInspectDiagnostic[] {
  const pending = history.deliveryStatus();
  const tailStartedAt =
    pending.kind === "pending"
      ? answered?.tailStartedAt(pending.accepted.acceptedRecordId)
      : undefined;
  if (
    pending.kind === "pending" &&
    pending.accepted.deliveryIntentId !== undefined &&
    (tailStartedAt === undefined || performance.now() - tailStartedAt >= ANSWERED_TAIL_STALL_MS) &&
    !diagnostics.some(
      (diagnostic) =>
        diagnostic.code === "KST_DELIVERY_PENDING" &&
        diagnostic.repair?.id === "retry-pending-delivery" &&
        diagnostic.repair.params.acceptedRevisionId === pending.accepted.acceptedRevisionId &&
        diagnostic.repair.params.deliveryIntentId === pending.accepted.deliveryIntentId,
    )
  ) {
    diagnostics.push(
      projectInspectDiagnosticFrom({
        code: "KST_DELIVERY_PENDING",
        fault: "system",
        message: "accepted history delivery is pending",
        repair: {
          id: "retry-pending-delivery",
          params: {
            acceptedRevisionId: pending.accepted.acceptedRevisionId,
            deliveryIntentId: pending.accepted.deliveryIntentId,
          },
        },
      }),
    );
  }
  return Object.freeze(diagnostics);
}

/** One source coordinator's redelivery of history's pending accepted delivery. */
export interface AcceptedDeliveryRetryV1 {
  /**
   * Delivers history's pending revision now, unless the coordinator is
   * inactive, the revision is held permanently, or an attempt or a retry
   * already holds it.
   */
  observe(): void;
  /**
   * A delivery settled outside the scheduler's own attempts. A permanent one
   * is held at once; one that still owes serving arms a backoff retry. One of a
   * revision that is no longer the pending one is ignored.
   */
  settled(accepted: AcceptedProjectRevisionV3, delivered: FinalAuthoringDeliveryV1 | null): void;
  /** One delivery through `port`, recording its diagnostics; the caller reports its settlement. */
  deliver(
    accepted: AcceptedProjectRevisionV3,
    port?: (accepted: AcceptedProjectRevisionV3) => Promise<FinalAuthoringDeliveryV1>,
  ): Promise<FinalAuthoringDeliveryV1>;
  /**
   * An explicit retry: delivers `accepted` even when it is held permanently,
   * with no concurrent attempt for it, then reports its settlement.
   */
  retry(accepted: AcceptedProjectRevisionV3): Promise<FinalAuthoringDeliveryV1>;
  /** Cancels an armed retry; the next observation delivers at once. */
  cancel(): void;
  /** The recorded diagnostics while history's delivery record is the one they describe. */
  readonly diagnostics: readonly ProjectInspectDiagnostic[];
  /** Settles once every attempt and supersession permit started so far has. */
  idle(): Promise<void>;
  /** Cancels the armed retry; no attempt starts or arms afterwards. */
  close(): void;
}

/**
 * The retry scheduler both source coordinators share. A coordinator supplies
 * what it alone knows: whether it may redeliver now (`active`), how it
 * re-observes when a backoff elapses (`reobserve`, default `observe`), and what
 * follows a permitted supersession (`superseded`).
 */
export function createAcceptedDeliveryRetryV1(input: {
  readonly history: Pick<
    NativeAcceptedProjectHistory,
    "deliveryStatus" | "permitPermanentDeliverySupersession"
  >;
  /** Named by an uncoded delivery failure. */
  readonly root: string;
  /** Absent: nothing is redelivered; permanent settlements are still held. */
  readonly deliver?: (accepted: AcceptedProjectRevisionV3) => Promise<FinalAuthoringDeliveryV1>;
  /** Open, latest selected, ready, and no agent writing. */
  readonly active: () => boolean;
  readonly reobserve?: () => void;
  /** After history permits a newer occurrence to supersede a permanent refusal. */
  readonly superseded?: () => Promise<unknown>;
  /** First retry delay; it doubles per attempt up to 30 s. Test-only override of 5 s. */
  readonly retryBaseMs?: number;
  /** A record in its answered tail is being delivered: observation starts no second attempt. */
  readonly answered?: Pick<AnsweredDeliveriesV1, "tailStartedAt">;
}): AcceptedDeliveryRetryV1 {
  let closed = false;
  let deliveries: Promise<void> = Promise.resolve();
  /** The selector an attempt or an armed retry holds; observation never starts a second one. */
  let scheduled: string | null = null;
  let retrySelector: string | null = null;
  let permanentlyRefusedSelector: string | null = null;
  let retryAttempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let recorded: RecordedDeliveryDiagnosticsV1 = null;
  const clear = (): void => {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      // A cancelled retry no longer holds its record: the next observation schedules it again.
      if (scheduled === retrySelector) scheduled = null;
    }
    retryTimer = undefined;
    retrySelector = null;
    retryAttempt = 0;
  };
  const schedule = (selector: string): void => {
    if (scheduled !== selector) return;
    const pending = input.history.deliveryStatus();
    if (closed || pending.kind !== "pending" || pending.accepted.acceptedRecordId !== selector) {
      scheduled = null;
      clear();
      return;
    }
    if (retrySelector !== selector) {
      clear();
      retrySelector = selector;
    }
    retryAttempt += 1;
    retryTimer = setTimeout(
      () => {
        retryTimer = undefined;
        if (scheduled === selector) scheduled = null;
        (input.reobserve ?? observe)();
      },
      deliveryRetryDelay(retryAttempt, input.retryBaseMs),
    );
  };
  const permit = async (accepted: AcceptedProjectRevisionV3, selector: string): Promise<void> => {
    if (accepted.deliveryIntentId === undefined) {
      throw new TypeError("permanently refused delivery has no exact delivery intent");
    }
    const permitted = await input.history.permitPermanentDeliverySupersession({
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
      deliveryIntentId: accepted.deliveryIntentId,
    });
    if (scheduled === selector) scheduled = null;
    permanentlyRefusedSelector = selector;
    clear();
    if (permitted && input.superseded !== undefined) {
      void input.superseded().catch((error: unknown) => {
        recorded = { selector, rows: [inspectWorkspaceDiagnostic(input.root, error)] };
      });
    }
  };
  const observe = (): void => {
    const port = input.deliver;
    if (closed || port === undefined || !input.active()) return;
    const delivery = input.history.deliveryStatus();
    if (delivery.kind !== "pending") return;
    const accepted = delivery.accepted;
    const selector = accepted.acceptedRecordId;
    if (permanentlyRefusedSelector !== null && permanentlyRefusedSelector !== selector) {
      permanentlyRefusedSelector = null;
    }
    if (permanentlyRefusedSelector === selector) return;
    if (scheduled === selector) return;
    // Its settlement reaches `settled`, which arms a retry if it still owes serving.
    if (input.answered?.tailStartedAt(selector) !== undefined) return;
    if (retrySelector !== null && retrySelector !== selector) clear();
    scheduled = selector;
    const attempt = deliveries.then(async () => {
      if (closed) return;
      const result = await port(accepted);
      recorded = { selector, rows: deliveryDiagnostics(input.root, result) };
      return deliveryCandidateDisposition(result);
    });
    deliveries = attempt.then(
      async (disposition) => {
        if (disposition === "permanent") {
          await permit(accepted, selector);
          return;
        }
        schedule(selector);
      },
      async (error: unknown) => {
        recorded = { selector, rows: [inspectWorkspaceDiagnostic(input.root, error)] };
        if (candidateDisposition(error) === "permanent") {
          await permit(accepted, selector);
        } else {
          schedule(selector);
        }
      },
    );
  };
  const settled = (
    accepted: AcceptedProjectRevisionV3,
    delivered: FinalAuthoringDeliveryV1 | null,
  ): void => {
    const selector = accepted.acceptedRecordId;
    // A settlement of a revision no longer pending (a later commit replaced it while it waited)
    // owns nothing: it must not cancel or re-arm the pending revision's retry.
    const pending = input.history.deliveryStatus();
    if (pending.kind !== "pending" || pending.accepted.acceptedRecordId !== selector) return;
    if (delivered !== null && deliveryCandidateDisposition(delivered) === "permanent") {
      recorded = { selector, rows: deliveryDiagnostics(input.root, delivered) };
      // Hold synchronously: status and writer changes must not schedule one more killing attempt.
      permanentlyRefusedSelector = selector;
      scheduled = null;
      clear();
      deliveries = deliveries.then(() => permit(accepted, selector));
      return;
    }
    if (closed || input.deliver === undefined || !input.active()) return;
    if (delivered !== null && !deliveryNeedsRetry(delivered)) return;
    if (scheduled === selector || permanentlyRefusedSelector === selector) return;
    scheduled = selector;
    schedule(selector);
  };
  const deliver = async (
    accepted: AcceptedProjectRevisionV3,
    port = input.deliver,
  ): Promise<FinalAuthoringDeliveryV1> => {
    if (port === undefined) throw new TypeError("accepted delivery is not composed");
    const delivered = await port(accepted);
    recorded = {
      selector: accepted.acceptedRecordId,
      rows: deliveryDiagnostics(input.root, delivered),
    };
    return delivered;
  };
  return Object.freeze<AcceptedDeliveryRetryV1>({
    observe,
    settled,
    deliver,
    async retry(accepted) {
      const selector = accepted.acceptedRecordId;
      clear();
      scheduled = selector;
      let delivered: FinalAuthoringDeliveryV1 | null = null;
      try {
        delivered = await deliver(accepted);
        return delivered;
      } finally {
        if (scheduled === selector) scheduled = null;
        settled(accepted, delivered);
      }
    },
    cancel: clear,
    get diagnostics() {
      return currentDeliveryDiagnostics(input.history, recorded);
    },
    idle: () => deliveries,
    close() {
      closed = true;
      scheduled = null;
      permanentlyRefusedSelector = null;
      clear();
    },
  });
}
