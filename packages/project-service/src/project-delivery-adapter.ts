import {
  ZERO_ACCEPTED_HISTORY_WORK,
  type NativeAcceptedProjectHistory,
} from "@karst/authoring/project-session";
import type { ProjectViewSelectionV1 } from "@karst/authoring/project-history-metadata";
import { serializeProjectDelivery } from "./project-delivery-order.js";
import type {
  ProjectLifecycleDeliveryTail,
  ProjectLifecycleActiveV1,
} from "./project-lifecycle.js";

import type {
  ProjectActivityDeliveryStageV1,
  ProjectActivityDiagnosticV1,
  ProjectActivityEmit,
} from "./activity.js";
import { lifecycleDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import { sourceSynchronizationNotApplicableRow } from "./diagnostics.js";
import { publishEditStage } from "./installed-measurement.js";
import type { ProjectLocalProcessLifecycle } from "./local-process-lifecycle.js";
import type {
  FinalAuthoringDeliveryPortV1,
  FinalAuthoringDeliveryV1,
  ProspectiveDeliveryV1,
} from "./project-authoring-invocation.js";
import type { FinalNativeWorkspaceDeliveryPortV1 } from "./final-native-workspace-delivery.js";
import {
  projectPromotionCandidate,
  type ProjectPromotionRecord,
  type ProjectPromotionWorker,
} from "./project-promotion.js";
import {
  publicationNeedsProjectDatabase,
  type ProjectPublicationReceipt,
} from "./publication-receipt.js";
import {
  retainedProjectPublicationFromAcceptedRevision,
  type BoundProjectPublication,
  type ProjectPublicationActivationSelector,
} from "./publication-store.js";

export interface FinalProjectDeliveryFaultsV1 {
  readonly afterSourceSynchronization?: () => Promise<void>;
  readonly afterPublicationActivation?: () => Promise<void>;
  readonly afterLifecycleActivation?: () => Promise<void>;
  readonly afterPromotion?: () => Promise<void>;
}

export interface FinalProjectDeliveryCompletionV1 {
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly acceptedRecordId: `aprr3_b3:${string}`;
  readonly deliveryIntentId: `pdi4_b3:${string}`;
}

export interface CreateFinalProjectDeliveryPortV1Input {
  readonly history: Pick<
    NativeAcceptedProjectHistory,
    "deliveryStatus" | "loadAcceptedRevision" | "completeDelivery" | "revisionShortLength"
  > & {
    /**
     * The source mode accepted history records;
     * `false` is history sourcing. Absent means folder sourcing.
     */
    readonly nativeFilesystem?: boolean;
  };
  /** The source step: the folder installer, or a history-sourced project's `not-applicable`. */
  readonly nativeDelivery: FinalNativeWorkspaceDeliveryPortV1;
  readonly lifecycle: Pick<ProjectLocalProcessLifecycle, "inspect" | "reconcileAccepted"> &
    Partial<
      Pick<ProjectLocalProcessLifecycle, "prepareEarlyCandidate" | "discardEarlyCandidate">
    > & {
      /** Starts the project database beside publication; reconciliation joins the start. */
      readonly deliveryKey?: string;
      readonly assertActivationCurrent?: ProjectLocalProcessLifecycle["assertActivationCurrent"];
      readonly settleBroadcast?: ProjectLocalProcessLifecycle["settleBroadcast"];
      readonly prepareDatabase?: (receipt: ProjectPublicationReceipt) => void;
    };
  readonly promotions: Pick<ProjectPromotionWorker, "promote" | "currentRecord"> &
    Partial<Pick<ProjectPromotionWorker, "stage">>;
  readonly currentSelection?: () => ProjectViewSelectionV1;
  /** Browser visits retain accepted history while rebuilding process-local serving state. */
  readonly recheckCompletedServing?: boolean;
  readonly emit?: ProjectActivityEmit;
  readonly faults?: FinalProjectDeliveryFaultsV1;
}

const sameHead = (
  left: Readonly<{ sessionId: string; walEpoch: string; seq: number; projectId: string }>,
  right: Readonly<{ sessionId: string; walEpoch: string; seq: number; projectId: string }>,
): boolean =>
  left.sessionId === right.sessionId &&
  left.walEpoch === right.walEpoch &&
  left.seq === right.seq &&
  left.projectId === right.projectId;

const exactAccepted = (
  left: Readonly<{
    acceptedRevisionId: string;
    acceptedRecordId: string;
    head: Readonly<{ sessionId: string; walEpoch: string; seq: number; projectId: string }>;
  }>,
  right: Readonly<{
    acceptedRevisionId: string;
    acceptedRecordId: string;
    head: Readonly<{ sessionId: string; walEpoch: string; seq: number; projectId: string }>;
  }>,
): boolean =>
  left.acceptedRevisionId === right.acceptedRevisionId &&
  left.acceptedRecordId === right.acceptedRecordId &&
  sameHead(left.head, right.head);

type DeliveryIntegrityReason =
  | "receipt-mismatch"
  | "acknowledgement-mismatch"
  | "installed-revision-mismatch"
  | "artifact-mismatch";

function deliveryIntegrity(
  reason: DeliveryIntegrityReason,
  message: string,
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    code: "KST_DELIVERY_INTEGRITY_FAILED",
    fault: "system",
    message,
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ component: "accepted-history-delivery", reason }),
    }),
  });
}

/** `JSON.stringify(value)`, or its `[object Tag]` when it has no JSON text or cannot be serialized
 *  (a BigInt, a cycle, a throwing `toJSON`): building a diagnostic must never throw. */
function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value) ?? Object.prototype.toString.call(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

function diagnostic(error: unknown, message: string): Readonly<Record<string, unknown>> {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    "fault" in error &&
    (error.fault === "user" || error.fault === "system")
  ) {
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
          ? Object.freeze({
              id: error.repairId,
              params: Object.freeze(
                Object.fromEntries(error.params.map((row) => [row.key, row.value])),
              ),
            })
          : undefined;
    return Object.freeze({
      code: error.code,
      fault: error.fault,
      message: "message" in error && typeof error.message === "string" ? error.message : message,
      ...(repair === undefined ? {} : { repair }),
      ...("candidateDisposition" in error &&
      (error.candidateDisposition === "transient" || error.candidateDisposition === "permanent")
        ? { candidateDisposition: error.candidateDisposition }
        : {}),
      ...(error instanceof Error && error.cause !== undefined
        ? {
            cause:
              error.cause instanceof Error
                ? error.cause.message
                : typeof error.cause === "string"
                  ? error.cause
                  : jsonText(error.cause),
          }
        : {}),
    });
  }
  return Object.freeze({
    code: "KST_PROMOTION_STATE_FAILED",
    fault: "system",
    message: `${message}: ${error instanceof Error ? error.message : String(error)}`,
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ component: "project-delivery" }),
    }),
  });
}

/** Read the coded fields an activity event carries out of a held diagnostic. */
function activityDiagnostic(value: unknown): ProjectActivityDiagnosticV1 {
  const row: Readonly<Record<string, unknown>> =
    typeof value === "object" && value !== null ? (value as Readonly<Record<string, unknown>>) : {};
  const repair = row.repair;
  return Object.freeze({
    code: typeof row.code === "string" ? row.code : "KST_PROMOTION_STATE_FAILED",
    ...(row.fault === "user" || row.fault === "system" ? { fault: row.fault } : {}),
    message: typeof row.message === "string" ? row.message : String(value),
    ...(typeof repair === "object" &&
    repair !== null &&
    "id" in repair &&
    typeof repair.id === "string"
      ? {
          repair: Object.freeze({
            id: repair.id,
            ...("params" in repair ? { params: repair.params } : {}),
          }),
        }
      : {}),
  });
}

/**
 * Observation cannot change a delivery result. The bus isolates its own
 * listeners, but a caller may pass a raw function, so every emit is guarded
 * here. A failed observation is reported once as a note, and a note that fails
 * too is swallowed rather than retried through the same broken observer.
 */
function activityObserver(emit: ProjectActivityEmit | undefined): ProjectActivityEmit {
  if (emit === undefined) return () => undefined;
  return (event) => {
    try {
      emit(event);
    } catch (error) {
      try {
        emit(
          Object.freeze({
            kind: "note" as const,
            component: "project-delivery",
            level: "warn" as const,
            message: `activity observation failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          }),
        );
      } catch {
        // A broken observer cannot be reported through itself.
      }
    }
  };
}

function sourceHeld(
  acceptedHead: Parameters<FinalAuthoringDeliveryPortV1["deliver"]>[0]["head"],
  error: unknown,
): FinalAuthoringDeliveryV1 {
  return Object.freeze({
    sourceSynchronization: Object.freeze({
      kind: "held" as const,
      acceptedHead,
      diagnostics: Object.freeze([
        diagnostic(error, "accepted source synchronization is held"),
      ] as const),
    }),
    application: Object.freeze({ kind: "none" as const }),
    servedPromotion: Object.freeze({ kind: "none" as const }),
  });
}

/**
 * A held application or promotion phase. The source phase is whatever the
 * source step settled, so these carry only the two phases after it.
 */
type ServingPhases = Pick<FinalAuthoringDeliveryV1, "application" | "servedPromotion">;

function applicationHeld(
  acceptedHead: Parameters<FinalAuthoringDeliveryPortV1["deliver"]>[0]["head"],
  error: unknown,
): ServingPhases {
  return Object.freeze({
    application: Object.freeze({
      kind: "held" as const,
      acceptedHead,
      diagnostics: Object.freeze([
        diagnostic(error, "accepted application activation is held"),
      ] as const),
    }),
    servedPromotion: Object.freeze({ kind: "none" as const }),
  });
}

function promotionHeld(
  acceptedHead: Parameters<FinalAuthoringDeliveryPortV1["deliver"]>[0]["head"],
  error: unknown,
): ServingPhases {
  return Object.freeze({
    application: Object.freeze({ kind: "active" as const, acceptedHead }),
    servedPromotion: Object.freeze({
      kind: "held" as const,
      acceptedHead,
      diagnostics: Object.freeze([
        Object.freeze({
          ...diagnostic(error, "accepted serving promotion is held"),
          candidateDisposition: "permanent" as const,
        }),
      ] as const),
    }),
  });
}

function activeBinds(
  active: ProjectLifecycleActiveV1,
  selector: ProjectPublicationActivationSelector,
  publication: BoundProjectPublication,
): boolean {
  const manifest = active.manifest as typeof active.manifest & {
    readonly acceptedHead?: ProjectPublicationActivationSelector["head"];
    readonly acceptedRevisionId?: string;
    readonly acceptedRecordId?: string;
  };
  const readiness = active.readiness as typeof active.readiness & {
    readonly acceptedHead?: ProjectPublicationActivationSelector["head"];
    readonly acceptedRevisionId?: string;
    readonly acceptedRecordId?: string;
  };
  return (
    active.publication.publicationRef === publication.receipt.publicationRef &&
    active.publication.acceptedVersionId === publication.receipt.versionId &&
    manifest.acceptedHead !== undefined &&
    readiness.acceptedHead !== undefined &&
    sameHead(manifest.acceptedHead, selector.head) &&
    sameHead(readiness.acceptedHead, selector.head) &&
    manifest.acceptedRevisionId === selector.acceptedRevisionId &&
    readiness.acceptedRevisionId === selector.acceptedRevisionId &&
    manifest.acceptedRecordId === selector.acceptedRecordId &&
    readiness.acceptedRecordId === selector.acceptedRecordId
  );
}

function promotionBinds(
  record: ProjectPromotionRecord,
  selector: ProjectPublicationActivationSelector,
  publication: BoundProjectPublication,
  active: ProjectLifecycleActiveV1,
): boolean {
  return (
    record.acceptedRevisionId === selector.acceptedRevisionId &&
    record.acceptedRecordId === selector.acceptedRecordId &&
    sameHead(record.acceptedHead, selector.head) &&
    record.publicationReceipt.publicationRef === publication.receipt.publicationRef &&
    record.publicationReceipt.versionId === publication.receipt.versionId &&
    record.lifecycle.generation === active.manifest.generation &&
    record.lifecycle.manifestDigest === active.manifest.manifestDigest
  );
}

/**
 * Compose the native installer with exact retained publication, lifecycle, and
 * browser promotion. Every retry starts from the accepted history closure.
 */
export function createFinalProjectDeliveryPortV1(
  input: CreateFinalProjectDeliveryPortV1Input,
): FinalAuthoringDeliveryPortV1 {
  const deliveryKey = input.lifecycle.deliveryKey ?? input.history;
  let nativeResult:
    | Readonly<{
        acceptedRecordId: string;
        result: FinalAuthoringDeliveryV1;
      }>
    | undefined;
  const nativeInFlight = new Map<
    string,
    Readonly<{
      controller: AbortController;
      promise: Promise<FinalAuthoringDeliveryV1>;
    }>
  >();
  /** Record ids already reported as started. Re-entry never repeats one. */
  const startedRecords = new Set<string>();
  const observe = activityObserver(input.emit);
  // A history-sourced project has no folder step, so publication always follows the settled
  // `not-applicable` source step. A folder-sourced project publishes beside its folder step.
  const historySourced = input.history.nativeFilesystem === false;
  // A hold before publication is not a folder hold without a folder.
  const sourceStage: ProjectActivityDeliveryStageV1 = historySourced
    ? "publication-pending"
    : "source-synchronizing";
  /** A revision whose history write did not land: nothing was served or written for it. */
  const notCommitted = (
    acceptedHead: Parameters<FinalAuthoringDeliveryPortV1["deliver"]>[0]["head"],
  ): FinalAuthoringDeliveryV1 =>
    Object.freeze({
      sourceSynchronization: Object.freeze({
        kind: "held" as const,
        acceptedHead,
        diagnostics: Object.freeze([
          deliveryIntegrity(
            "receipt-mismatch",
            "the revision's history commit did not land, so it was not delivered",
          ),
        ] as const),
      }),
      application: Object.freeze({ kind: "none" as const }),
      servedPromotion: Object.freeze({ kind: "none" as const }),
    });
  const port: FinalAuthoringDeliveryPortV1 = {
    deliver(
      accepted: Parameters<FinalAuthoringDeliveryPortV1["deliver"]>[0],
      signal: Parameters<FinalAuthoringDeliveryPortV1["deliver"]>[1],
      observeWork: Parameters<FinalAuthoringDeliveryPortV1["deliver"]>[2],
      sourceSettled?: Parameters<FinalAuthoringDeliveryPortV1["deliver"]>[3],
      serving?: Parameters<FinalAuthoringDeliveryPortV1["deliver"]>[4],
      prospective?: ProspectiveDeliveryV1,
    ): Promise<FinalAuthoringDeliveryV1> {
      if (prospective !== undefined) {
        // A folder step writes files naming the revision: the write lands first, and the
        // delivery is an ordinary one.
        if (!historySourced) {
          prospective.start();
          return prospective.durable.then((landed) =>
            landed
              ? port.deliver(accepted, signal, observeWork, sourceSettled, serving)
              : notCommitted(accepted.head),
          );
        }
        // Every exit starts the write, so acceptance never waits on the host. The delivery
        // settles once the write has: a delivery that ended before its host saw the revision
        // is reported, and its retry armed, against a history that lists it pending.
        const written = async (): Promise<void> => {
          prospective.start();
          await prospective.durable;
        };
        return deliverOnce(accepted, signal, observeWork, sourceSettled, serving, prospective).then(
          async (delivered) => {
            await written();
            return delivered;
          },
          async (error: unknown) => {
            await written();
            throw error;
          },
        );
      }
      return deliverOnce(accepted, signal, observeWork, sourceSettled, serving);
    },
  };
  const deliverOnce = (
    accepted: Parameters<FinalAuthoringDeliveryPortV1["deliver"]>[0],
    signal: Parameters<FinalAuthoringDeliveryPortV1["deliver"]>[1],
    observeWork: Parameters<FinalAuthoringDeliveryPortV1["deliver"]>[2],
    sourceSettled?: Parameters<FinalAuthoringDeliveryPortV1["deliver"]>[3],
    serving?: Parameters<FinalAuthoringDeliveryPortV1["deliver"]>[4],
    prospective?: ProspectiveDeliveryV1,
  ): Promise<FinalAuthoringDeliveryV1> => {
    const viewing = input.currentSelection?.();
    const revision = accepted.head.seq;
    const stepEvent = (
      step: "source-synchronized" | "published" | "application-active",
      startedAtMs: number,
    ) =>
      Object.freeze({
        kind: "delivery-step" as const,
        revision,
        acceptedRecordId: accepted.acceptedRecordId,
        step,
        elapsedMs: Math.round(performance.now() - startedAtMs),
      });
    const observeStep = (
      step: "source-synchronized" | "published" | "application-active",
      startedAtMs: number,
    ): void => observe(stepEvent(step, startedAtMs));
    const observeHeld = (stage: ProjectActivityDeliveryStageV1, held: unknown): void => {
      // A prospective revision's hold is reported once its write landed; one whose write did
      // not land never existed.
      if (prospective !== undefined) {
        prospective.start();
        void prospective.durable.then((landed) => {
          if (landed) observeHeldNow(stage, held);
        });
        return;
      }
      observeHeldNow(stage, held);
    };
    const observeHeldNow = (stage: ProjectActivityDeliveryStageV1, held: unknown): void => {
      // A hold while another record is current (KST_DELIVERY_INTEGRITY_FAILED `receipt-mismatch` on a superseded
      // re-entry or a stale serving reply) means that record took this one's place.
      const current = input.history.deliveryStatus();
      const supersededBy =
        current.kind !== "none" && current.accepted.acceptedRecordId !== accepted.acceptedRecordId
          ? current.accepted.acceptedRecordId
          : undefined;
      observe(
        Object.freeze({
          kind: "delivery-held" as const,
          revision,
          acceptedRecordId: accepted.acceptedRecordId,
          stage,
          diagnostic: activityDiagnostic(held),
          ...(supersededBy === undefined ? {} : { supersededBy }),
        }),
      );
    };
    const heldSource = (error: unknown): FinalAuthoringDeliveryV1 => {
      const result = sourceHeld(accepted.head, error);
      observeHeld(
        sourceStage,
        result.sourceSynchronization.kind === "held"
          ? result.sourceSynchronization.diagnostics[0]
          : error,
      );
      return result;
    };
    return serializeProjectDelivery(deliveryKey, async (): Promise<FinalAuthoringDeliveryV1> => {
      // A prospective revision is not history's yet: its phase 1 values stand in for the status
      // and the load. `assertCurrent` still checks the installed head before any broadcast.
      const status = prospective === undefined ? input.history.deliveryStatus() : undefined;
      if (
        status !== undefined &&
        (status.kind === "none" ||
          !exactAccepted(status.accepted, accepted) ||
          status.accepted.deliveryIntentId !== accepted.deliveryIntentId)
      ) {
        return heldSource(
          deliveryIntegrity(
            "receipt-mismatch",
            "delivery is not pending for the exact current accepted revision",
          ),
        );
      }
      const alreadyServed = status?.kind === "complete";
      // Only an actual pending delivery has started: a superseded re-entry
      // returned above, a mismatched one reported its hold, and a complete
      // record is being re-settled, not delivered. A prospective one has started once its
      // write lands.
      if (!alreadyServed && !startedRecords.has(accepted.acceptedRecordId)) {
        startedRecords.add(accepted.acceptedRecordId);
        // Read once the revision is history's, so its short hash is unique among all ids.
        const started = () =>
          Object.freeze({
            kind: "delivery-started" as const,
            revision,
            acceptedRecordId: accepted.acceptedRecordId,
            acceptedRevisionId: accepted.acceptedRevisionId,
            shortLength: input.history.revisionShortLength(),
          });
        if (prospective === undefined) observe(started());
        else
          void prospective.durable.then((landed) => {
            if (landed) observe(started());
          });
      }
      let loaded;
      try {
        loaded =
          prospective === undefined
            ? await input.history.loadAcceptedRevision({
                acceptedRevisionId: accepted.acceptedRevisionId,
                acceptedRecordId: accepted.acceptedRecordId,
              })
            : Object.freeze({
                kind: "loaded" as const,
                value: accepted,
                material: prospective.material,
                work: ZERO_ACCEPTED_HISTORY_WORK,
              });
        if (prospective === undefined) observeWork(Object.freeze({ ...loaded.work }));
        if (loaded.kind !== "loaded") {
          return heldSource(loaded.diagnostics[0]);
        }
        if (
          !exactAccepted(loaded.value, accepted) ||
          loaded.material.deliveryIntent === undefined ||
          loaded.value.deliveryIntentId !== loaded.material.deliveryIntent.intentId
        ) {
          throw deliveryIntegrity(
            "receipt-mismatch",
            "accepted delivery material differs from its exact history selector",
          );
        }
      } catch (error) {
        return heldSource(error);
      }

      const intent = loaded.material.deliveryIntent;
      let nativeSettled =
        nativeResult?.acceptedRecordId === accepted.acceptedRecordId
          ? nativeResult.result
          : undefined;
      let nativePromise: Promise<FinalAuthoringDeliveryV1>;
      const currentInFlight = nativeInFlight.get(accepted.acceptedRecordId);
      const joinedNative = currentInFlight !== undefined;
      if (nativeSettled !== undefined) nativePromise = Promise.resolve(nativeSettled);
      else if (currentInFlight !== undefined) nativePromise = currentInFlight.promise;
      else {
        const controller = new AbortController();
        const sourceStartedAtMs = performance.now();
        const synchronized = Promise.resolve()
          .then(() => {
            const combinedSignal = AbortSignal.any([signal, controller.signal]);
            if (combinedSignal.aborted) throw combinedSignal.reason;
            return input.nativeDelivery.deliver(
              accepted,
              loaded,
              combinedSignal,
              observeWork,
              // Only a plain re-settle skips the records check.
              alreadyServed,
            );
          })
          .then(async (native) => {
            if (native.sourceSynchronization.kind === "not-applicable") {
              // Only recorded history sourcing may skip the folder (KST_SOURCE_SYNC_NOT_APPLICABLE).
              if (!historySourced) throw sourceSynchronizationNotApplicableRow("accepted delivery");
              return native;
            }
            if (historySourced) {
              throw deliveryIntegrity(
                "acknowledgement-mismatch",
                "a history-sourced project reported folder source synchronization",
              );
            }
            if (
              native.sourceSynchronization.kind === "synchronized" &&
              !sameHead(native.sourceSynchronization.acceptedHead, accepted.head)
            ) {
              throw deliveryIntegrity(
                "acknowledgement-mismatch",
                "native synchronization acknowledged another accepted revision",
              );
            }
            await input.faults?.afterSourceSynchronization?.();
            return native;
          })
          .catch((error) => sourceHeld(accepted.head, error));
        nativePromise = synchronized.then((result) => {
          nativeInFlight.delete(accepted.acceptedRecordId);
          nativeSettled = result;
          if (
            result.sourceSynchronization.kind === "synchronized" ||
            result.sourceSynchronization.kind === "not-applicable"
          ) {
            nativeResult = Object.freeze({ acceptedRecordId: accepted.acceptedRecordId, result });
          }
          // A folder step settles native synchronization after `deliver`
          // returned, and a later entry joins this promise. Reporting here
          // reports it once, where it actually settled.
          if (result.sourceSynchronization.kind === "synchronized") {
            observeStep("source-synchronized", sourceStartedAtMs);
          } else if (result.sourceSynchronization.kind === "held") {
            observeHeld(sourceStage, result.sourceSynchronization.diagnostics[0]);
          }
          return result;
        });
        nativeInFlight.set(
          accepted.acceptedRecordId,
          Object.freeze({
            controller,
            promise: nativePromise,
          }),
        );
      }
      if (sourceSettled !== undefined && alreadyServed && !input.recheckCompletedServing) {
        // What follows only re-verifies the publication this exact selector already serves, so
        // it depends on no later accepted revision; the caller may proceed after the source step.
        nativeSettled = await nativePromise;
        sourceSettled();
      }
      if (historySourced) {
        const native = await nativePromise;
        if (
          native.sourceSynchronization.kind !== "synchronized" &&
          native.sourceSynchronization.kind !== "not-applicable"
        )
          return native;
      }
      const combine = async (
        application: FinalAuthoringDeliveryV1["application"],
        servedPromotion: FinalAuthoringDeliveryV1["servedPromotion"],
      ): Promise<FinalAuthoringDeliveryV1> => {
        if (!historySourced) {
          // Native source installation remains independently owned. Returning
          // pending here releases the serving queue at the actual gateway
          // boundary even when filesystem synchronization is still blocked.
          void nativePromise;
          return Object.freeze({
            sourceSynchronization:
              nativeSettled?.sourceSynchronization ??
              Object.freeze({
                kind: "pending" as const,
                acceptedHead: accepted.head,
              }),
            application,
            servedPromotion,
          });
        }
        const native = await nativePromise;
        return Object.freeze({
          sourceSynchronization: native.sourceSynchronization,
          application,
          servedPromotion,
        });
      };

      const selector: ProjectPublicationActivationSelector = Object.freeze({
        head: accepted.head as unknown as ProjectPublicationActivationSelector["head"],
        acceptedRevisionId: accepted.acceptedRevisionId,
        acceptedRecordId: accepted.acceptedRecordId,
      });
      let publication: BoundProjectPublication;
      // Early preparation: the candidate this delivery activates, sent to the live host at its
      // start; every exit before activation discards it.
      let early: BoundProjectPublication["receipt"]["publicationRef"] | undefined;
      const endEarly = (): void => {
        if (early !== undefined) input.lifecycle.discardEarlyCandidate?.(early);
        early = undefined;
      };
      const publicationStartedAtMs = performance.now();
      try {
        if (signal.aborted) throw signal.reason;
        let retained: BoundProjectPublication;
        try {
          retained = await retainedProjectPublicationFromAcceptedRevision({ loaded, intent });
          publishEditStage("publication-retained");
        } catch {
          throw deliveryIntegrity(
            "artifact-mismatch",
            "retained delivery artifacts differ from the accepted intent",
          );
        }
        // A re-settle of the record already served activates nothing.
        if (!alreadyServed || input.recheckCompletedServing === true) {
          // An image with collections or server functions needs the project database; its
          // start overlaps native synchronization, and reconcile joins it.
          if (publicationNeedsProjectDatabase(retained.receipt))
            input.lifecycle.prepareDatabase?.(retained.receipt);
          if (input.lifecycle.prepareEarlyCandidate !== undefined) {
            early = retained.receipt.publicationRef;
            input.lifecycle.prepareEarlyCandidate(retained);
          }
        }
        publication = retained;
        observeWork(Object.freeze({ publicationLoads: 1 }));
        await input.faults?.afterPublicationActivation?.();
        // A prospective revision is published once its write lands, after its start.
        const published = stepEvent("published", publicationStartedAtMs);
        if (prospective === undefined) observe(published);
        else
          void prospective.durable.then((landed) => {
            if (landed) observe(published);
          });
      } catch (error) {
        endEarly();
        const held = applicationHeld(accepted.head, error);
        observeHeld(
          "publication-pending",
          held.application.kind === "held" ? held.application.diagnostics[0] : error,
        );
        return combine(held.application, held.servedPromotion);
      }

      if (alreadyServed && !input.recheckCompletedServing) {
        if (joinedNative || historySourced) {
          const native = await nativePromise;
          return Object.freeze({
            sourceSynchronization: native.sourceSynchronization,
            application: Object.freeze({ kind: "active" as const, acceptedHead: accepted.head }),
            servedPromotion: Object.freeze({
              kind: "served" as const,
              acceptedHead: accepted.head,
            }),
          });
        }
        void nativePromise;
        return Object.freeze({
          sourceSynchronization:
            nativeSettled?.sourceSynchronization ??
            Object.freeze({
              kind: "pending" as const,
              acceptedHead: accepted.head,
            }),
          application: Object.freeze({ kind: "active" as const, acceptedHead: accepted.head }),
          servedPromotion: Object.freeze({
            kind: "served" as const,
            acceptedHead: accepted.head,
          }),
        });
      }

      let active: ProjectLifecycleActiveV1;
      let tail: ProjectLifecycleDeliveryTail | undefined;
      const lifecycleStartedAtMs = performance.now();
      try {
        if (signal.aborted) throw signal.reason;
        // Once the host has the successor, its publication crosses to serving while the host
        // activates it, so the promotion after the reply names it instead of posting it.
        const reconciled = await input.lifecycle.reconcileAccepted(
          publication,
          selector,
          undefined,
          true,
          () => input.promotions.stage?.(publication),
          prospective,
        );
        if (!reconciled.ok) throw lifecycleDiagnosticError(reconciled);
        // A live host replies only after `durable`, and a launch waits for the write, so the
        // write has started; a write that did not land leaves nothing to promote.
        if (prospective !== undefined) {
          prospective.start();
          if (!(await prospective.durable))
            throw new Error("the revision's history commit did not land");
        }
        active = reconciled.active;
        tail = reconciled.tail;
        observeWork(Object.freeze({ lifecycleReconciliations: 1 }));
        observeStep("application-active", lifecycleStartedAtMs);
      } catch (error) {
        const held = applicationHeld(accepted.head, error);
        observeHeld(
          "lifecycle-pending",
          held.application.kind === "held" ? held.application.diagnostics[0] : error,
        );
        return combine(held.application, held.servedPromotion);
      } finally {
        // An activation took or discarded the slot; a refusal before it leaves it to this.
        endEarly();
      }

      let broadcast = false;
      let promotedRecord: ProjectPromotionRecord | undefined;
      let promotionError: unknown;
      const assertCurrent = (): void => {
        const latest = input.history.deliveryStatus();
        if (
          latest.kind === "none" ||
          !exactAccepted(latest.accepted, accepted) ||
          (viewing !== undefined && input.currentSelection?.().generation !== viewing.generation)
        ) {
          throw deliveryIntegrity(
            "receipt-mismatch",
            "serving reply is stale for the accepted head or viewing selection",
          );
        }
        if (signal.aborted) throw signal.reason;
        input.lifecycle.assertActivationCurrent?.(active.manifest);
      };
      try {
        try {
          if (!activeBinds(active, selector, publication)) {
            throw deliveryIntegrity(
              "installed-revision-mismatch",
              "lifecycle activated another accepted publication",
            );
          }
          await input.faults?.afterLifecycleActivation?.();
          assertCurrent();
          const candidate = await projectPromotionCandidate({ publication, lifecycle: active });
          const options = {
            beforeBroadcast: assertCurrent,
            onBroadcast: () => {
              broadcast = true;
              input.lifecycle.settleBroadcast?.(active, { broadcast: true });
            },
          };
          const promoted = await input.promotions.promote(candidate, options);
          if (promoted.kind !== "active") throw promoted.diagnostic;
          if (!promotionBinds(promoted.record, selector, publication, active)) {
            throw deliveryIntegrity(
              "installed-revision-mismatch",
              "promotion activated another accepted publication",
            );
          }
          promotedRecord = promoted.record;
          observeWork(Object.freeze({ promotionAttempts: 1, promotionReceipts: 1 }));
          observe(
            Object.freeze({
              kind: "serving",
              revision,
              acceptedRevisionId: accepted.acceptedRevisionId,
              acceptedRecordId: accepted.acceptedRecordId,
              acceptedHead: accepted.head,
              publicationRef: publication.receipt.publicationRef,
              versionId: publication.receipt.versionId,
              promotionCursor: promoted.record.promotionCursor,
            }),
          );
          // The caller may reply now; the tail below still completes this delivery in order.
          serving?.();
          await input.faults?.afterPromotion?.();
        } catch (error) {
          promotionError = error;
        } finally {
          if (!broadcast) {
            try {
              input.lifecycle.settleBroadcast?.(active, { broadcast: false });
            } catch (error) {
              promotionError ??= error;
            }
          }
        }
        // Every reply drains its row acknowledgement, including stale replies and failed tails.
        // A failed write holds delivery while leaving the in-memory host image authoritative.
        try {
          await tail?.persist();
          await tail?.retire();
        } finally {
          await tail?.waitForActivationRow();
        }
        if (promotionError !== undefined) throw promotionError;
        if (promotedRecord === undefined) throw new Error("promotion returned no active record");
        const completed = await input.history.completeDelivery({
          acceptedRevisionId: accepted.acceptedRevisionId,
          acceptedRecordId: accepted.acceptedRecordId,
          deliveryIntentId: intent.intentId,
        });
        if (!completed)
          throw deliveryIntegrity(
            "receipt-mismatch",
            "accepted history refused the exact delivery completion",
          );
        return combine(
          Object.freeze({ kind: "active" as const, acceptedHead: accepted.head }),
          Object.freeze({ kind: "served" as const, acceptedHead: accepted.head }),
        );
      } catch (error) {
        const held = promotionHeld(accepted.head, error);
        observeHeld(
          "promotion-pending",
          held.servedPromotion.kind === "held" ? held.servedPromotion.diagnostics[0] : error,
        );
        return combine(held.application, held.servedPromotion);
      }
    });
  };
  return Object.freeze(port);
}
