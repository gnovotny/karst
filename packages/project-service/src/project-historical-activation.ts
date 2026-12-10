import { serializeProjectDelivery } from "./project-delivery-order.js";
import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import type { ProjectViewSelectionV1 } from "@karst/authoring/project-history-metadata";
import type {
  ProjectLifecycleActiveV1,
  ProjectLifecycleDeliveryTail,
} from "./project-lifecycle.js";
import { ecosystemGraphIdentity } from "./project-dependencies.js";

import {
  isProjectLifecycleDiagnosticError,
  lifecycleDiagnosticError,
} from "@karst/authoring-surface/project-diagnostic";
import type { ProjectLocalProcessLifecycle } from "./local-process-lifecycle.js";
import {
  projectPromotionCandidate,
  type ProjectPromotionRecord,
  type ProjectPromotionWorker,
} from "./project-promotion.js";
import {
  retainedProjectPublicationFromAcceptedRevision,
  type BoundProjectPublication,
  type ProjectPublicationActivationSelector,
} from "./publication-store.js";

type Loaded = Extract<
  Awaited<ReturnType<NativeAcceptedProjectHistory["loadAcceptedRevision"]>>,
  { kind: "loaded" }
>;
type AcceptedProjectRevisionSelectorV2 = Extract<
  ProjectViewSelectionV1,
  { mode: "historical" }
>["target"];

/**
 * Recheck the retained publication against the current dependency state: its graph identity names
 * the dependency identity and its roster (`ecosystemGraphIdentity`); a publication without an
 * ecosystem candidate names the empty roster.
 */
export function retainedPublicationMatchesInstallation(
  compilerInputs: BoundProjectPublication["receipt"]["compilerInputs"],
  installation: Readonly<{ dependencyIdentity: `b3:${string}`; clientLibraryHash: string }>,
): boolean {
  // A source checkout names its release "source-checkout" in the dependency identity, so the
  // base library it was compiled against is compared on its own.
  return (
    compilerInputs.baseClientLibraryHash === installation.clientLibraryHash &&
    compilerInputs.installedGraphIdentity ===
      ecosystemGraphIdentity(
        installation.dependencyIdentity,
        compilerInputs.sortedRequestedSpecifiers,
      )
  );
}

type HistoricalActivationHoldReason =
  | "stale-selection"
  | "unavailable"
  | "incompatible"
  | "activation-failed"
  | "promotion-failed";

export type HistoricalActivationResult =
  | Readonly<{ kind: "active"; selection: ProjectViewSelectionV1; record: ProjectPromotionRecord }>
  | Readonly<{
      kind: "held";
      selection: ProjectViewSelectionV1;
      reason: HistoricalActivationHoldReason;
      detail: string;
    }>;

export interface HistoricalActivationRequest {
  readonly selection: ProjectViewSelectionV1;
  /** Exact latest accepted target at operation binding; historical mode must use selection.target. */
  readonly target: AcceptedProjectRevisionSelectorV2;
}

export interface CreateHistoricalProjectActivationPortInput {
  readonly history: Pick<NativeAcceptedProjectHistory, "loadAcceptedRevision">;
  readonly lifecycle: Pick<
    ProjectLocalProcessLifecycle,
    "inspect" | "deliveryKey" | "assertActivationCurrent" | "settleBroadcast"
  > &
    Partial<Pick<ProjectLocalProcessLifecycle, "prepareEarlyCandidate" | "discardEarlyCandidate">> &
    Required<Pick<ProjectLocalProcessLifecycle, "reconcileHistorical">>;
  readonly promotions: Pick<ProjectPromotionWorker, "promoteSelection">;
  readonly currentSelection?: () => ProjectViewSelectionV1;
  /** Current accepted head, independent of the viewing selection. */
  readonly latestAccepted: () => AcceptedProjectRevisionSelectorV2 | null;
  /** The same coordinator must serialize this boundary with durable selection writes. */
  readonly runIfCurrent: <T>(
    selection: ProjectViewSelectionV1,
    operation: () => Promise<T>,
  ) => Promise<Readonly<{ kind: "current"; value: T }> | Readonly<{ kind: "stale" }>>;
  /** Side-effect-free compatibility verdict over retained bytes and current runtime/data. */
  readonly qualify: (
    loaded: Loaded,
    publication: BoundProjectPublication,
  ) => Promise<
    Readonly<{ kind: "compatible" }> | Readonly<{ kind: "incompatible"; detail: string }>
  >;
}

function sameSelector(
  left: AcceptedProjectRevisionSelectorV2,
  right: AcceptedProjectRevisionSelectorV2,
): boolean {
  return (
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId
  );
}

function sameHead(
  left: Readonly<{ sessionId: string; walEpoch: string; seq: number; projectId: string }>,
  right: Readonly<{ sessionId: string; walEpoch: string; seq: number; projectId: string }>,
): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.walEpoch === right.walEpoch &&
    left.seq === right.seq &&
    left.projectId === right.projectId
  );
}

function activeBinds(
  active: ProjectLifecycleActiveV1,
  selector: ProjectPublicationActivationSelector,
  publication: BoundProjectPublication,
): boolean {
  const manifest = active.manifest as typeof active.manifest & ProjectPublicationActivationSelector;
  const readiness = active.readiness as typeof active.readiness &
    ProjectPublicationActivationSelector;
  return (
    active.publication.publicationRef === publication.receipt.publicationRef &&
    active.publication.acceptedVersionId === publication.receipt.versionId &&
    manifest.acceptedHead !== undefined &&
    readiness.acceptedHead !== undefined &&
    sameHead(manifest.acceptedHead, selector.head) &&
    sameHead(readiness.acceptedHead, selector.head) &&
    manifest.acceptedRevisionId === selector.acceptedRevisionId &&
    manifest.acceptedRecordId === selector.acceptedRecordId &&
    readiness.acceptedRevisionId === selector.acceptedRevisionId &&
    readiness.acceptedRecordId === selector.acceptedRecordId
  );
}

function detail(error: unknown): string {
  if (isProjectLifecycleDiagnosticError(error)) {
    return `${error.code}: ${error.reason}: ${error.detail}`;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    const code = "code" in error && typeof error.code === "string" ? `${error.code}: ` : "";
    return `${code}${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Exact retained activation. It neither accepts a revision nor installs authored source. */
export function createHistoricalProjectActivationPort(
  input: CreateHistoricalProjectActivationPortInput,
): Readonly<{
  activate(request: HistoricalActivationRequest): Promise<HistoricalActivationResult>;
}> {
  const held = (
    selection: ProjectViewSelectionV1,
    reason: HistoricalActivationHoldReason,
    error: unknown,
  ): HistoricalActivationResult =>
    Object.freeze({ kind: "held" as const, selection, reason, detail: detail(error) });

  return Object.freeze({
    async activate(request: HistoricalActivationRequest): Promise<HistoricalActivationResult> {
      const { selection, target } = request;
      if (selection.mode === "historical" && !sameSelector(selection.target, target)) {
        return held(
          selection,
          "stale-selection",
          "historical request differs from its selected target",
        );
      }
      let loaded: Loaded;
      let retained: BoundProjectPublication;
      try {
        const result = await input.history.loadAcceptedRevision(target);
        if (result.kind !== "loaded") return held(selection, "unavailable", result.diagnostics[0]);
        loaded = result;
        if (!sameSelector(result.value, target) || result.material.deliveryIntent === undefined) {
          return held(
            selection,
            "unavailable",
            "retained accepted selector has no exact serving material",
          );
        }
        retained = await retainedProjectPublicationFromAcceptedRevision({
          loaded: result,
          intent: result.material.deliveryIntent,
        });
      } catch (error) {
        return held(selection, "unavailable", error);
      }

      // Qualification precedes every serving side effect. A refused target leaves the proven
      // active application and browser release in place. Latest is not qualified: startup
      // recovery serves it unqualified too, and a changed installation upgrades it at start.
      if (selection.mode === "historical") {
        try {
          const verdict = await input.qualify(loaded, retained);
          if (verdict.kind !== "compatible") return held(selection, "incompatible", verdict.detail);
        } catch (error) {
          return held(selection, "incompatible", error);
        }
      }

      // The live host prepares the target early while the locks are taken; a target this
      // activation does not reach is discarded after it.
      input.lifecycle.prepareEarlyCandidate?.(retained);
      // Selection changes and restore take the history lock first, then the delivery lock.
      const running = input.runIfCurrent(selection, () =>
        serializeProjectDelivery(
          input.lifecycle.deliveryKey ?? input.history,
          async (): Promise<HistoricalActivationResult> => {
            if (
              selection.mode === "latest" &&
              (input.latestAccepted() === null || !sameSelector(input.latestAccepted()!, target))
            ) {
              return held(
                selection,
                "stale-selection",
                "latest accepted head changed before activation",
              );
            }
            const selector: ProjectPublicationActivationSelector = Object.freeze({
              head: loaded.value.head,
              acceptedRevisionId: target.acceptedRevisionId,
              acceptedRecordId: target.acceptedRecordId,
            });
            let active: ProjectLifecycleActiveV1;
            let tail: ProjectLifecycleDeliveryTail | undefined;
            try {
              const reconciled = await input.lifecycle.reconcileHistorical(
                retained,
                selector,
                undefined,
                true,
              );
              if (!reconciled.ok) throw lifecycleDiagnosticError(reconciled);
              active = reconciled.active;
              tail = reconciled.tail;
            } catch (error) {
              return held(selection, "activation-failed", error);
            }
            let broadcast = false;
            let record: ProjectPromotionRecord | undefined;
            let failure: unknown;
            try {
              try {
                if (!activeBinds(active, selector, retained)) {
                  throw new TypeError("lifecycle acknowledged another accepted publication");
                }
                const candidate = await projectPromotionCandidate({
                  publication: retained,
                  lifecycle: active,
                  selection,
                });
                const promoted = await input.promotions.promoteSelection(candidate, {
                  beforeBroadcast: () => {
                    if (
                      (input.currentSelection !== undefined &&
                        input.currentSelection().generation !== selection.generation) ||
                      (selection.mode === "latest" &&
                        (input.latestAccepted() === null ||
                          !sameSelector(input.latestAccepted()!, target)))
                    ) {
                      throw new Error("viewing selection changed before broadcast");
                    }
                    input.lifecycle.assertActivationCurrent?.(active.manifest);
                  },
                  onBroadcast: () => {
                    broadcast = true;
                    input.lifecycle.settleBroadcast?.(active, { broadcast: true });
                  },
                });
                if (promoted.kind !== "active") throw promoted.diagnostic;
                record = promoted.record;
              } catch (error) {
                failure = error;
              } finally {
                if (!broadcast) {
                  try {
                    input.lifecycle.settleBroadcast?.(active, { broadcast: false });
                  } catch (error) {
                    failure ??= error;
                  }
                }
              }
              try {
                await tail?.persist();
                await tail?.retire();
              } finally {
                await tail?.waitForActivationRow();
              }
              if (failure !== undefined) throw failure;
              if (record === undefined) throw new Error("historical promotion returned no record");
              return Object.freeze({ kind: "active" as const, selection, record });
            } catch (error) {
              return held(selection, "promotion-failed", error);
            }
          },
        ),
      );
      const settled = await running.finally(() =>
        input.lifecycle.discardEarlyCandidate?.(retained.receipt.publicationRef),
      );
      return settled.kind === "stale"
        ? held(selection, "stale-selection", "viewing selection changed before activation")
        : settled.value;
    },
  });
}
