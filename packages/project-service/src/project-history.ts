import { hashCanonicalId } from "@karst/crypto";
import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import {
  UNKNOWN_RESTORE_DELIVERY_V1,
  parseProjectViewSelectionV1,
  sameAcceptedProjectRevisionSelectorV2,
  type BoundRestoreV1,
  type ProjectViewSelectionV1,
  helmRestoreOriginV1,
} from "@karst/authoring/project-history-metadata";
import {
  parseProjectHistoryRequestV1,
  resolveHistoryRequestRefV1,
  type HistoryDiagnosticV1,
  type ProjectHistoryPortV1,
  type ProjectHistoryRequestV1,
  type ProjectHistoryResultV1,
  type ResolvedProjectHistoryRequestV1,
} from "@karst/authoring-surface/project-history-contract";
import type { ProjectSourceCoordinatorV1 } from "./paused-binding.js";
import type {
  HistoricalActivationRequest,
  HistoricalActivationResult,
} from "./project-historical-activation.js";
import {
  HistoryActivationError,
  HistoryRequestError,
  HistoryStateError,
} from "./project-history-diagnostics.js";
import type { ProjectActivityEmit } from "./activity.js";

function diagnostic(error: unknown): HistoryDiagnosticV1 {
  if (
    error instanceof HistoryStateError ||
    error instanceof HistoryRequestError ||
    error instanceof HistoryActivationError
  ) {
    return { code: error.code, fault: error.fault, message: error.message, repair: error.repair };
  }
  if (error instanceof Error && error.name === "HistoryMetadataError" && "reason" in error) {
    const reason = String(error.reason);
    if (reason === "invalid-input")
      return diagnostic(new HistoryRequestError("request-shape", error.message));
    return diagnostic(
      new HistoryStateError(
        reason === "stale-version"
          ? "stale-observation"
          : reason === "missing-target"
            ? "empty-milestone"
            : reason === "receipt-conflict"
              ? "invocation-conflict"
              : (reason as HistoryStateError["reason"]),
        error.message,
      ),
    );
  }
  // A coded refusal from admission, such as a restore's KST_FIELD_TYPE_CHANGE_UNSUPPORTED, keeps its own code and repair.
  if (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    /^KST_[A-Z0-9_]+$/u.test(error.code) &&
    "fault" in error &&
    (error.fault === "user" || error.fault === "system") &&
    "repair" in error &&
    typeof error.repair === "object" &&
    error.repair !== null
  ) {
    return {
      code: error.code,
      fault: error.fault,
      message: error.message,
      repair: error.repair as HistoryDiagnosticV1["repair"],
    };
  }
  return {
    code: "KST_INTERNAL_FAULT",
    fault: "system",
    message: error instanceof Error ? error.message : String(error),
    repair: { id: "report-system-fault", params: { reason: "history-operation-failed" } },
  };
}

/** Who sent a history request: what a restore records as its origin. */
type HistoryCaller = "other" | "helm" | "reset";

/** One project-scoped selection lock, shared by mutation and artifact activation. */
export async function createProjectHistoryService(input: {
  readonly history: NativeAcceptedProjectHistory;
  /** Only the shared surface: restore and view need no folder-only member. */
  readonly workspace: ProjectSourceCoordinatorV1;
  /**
   * Whether any conversation's project source-target draft is dirty. A restore would invalidate
   * those pending edits, so it refuses while one is.
   */
  readonly dirtySourceDrafts?: () => Promise<boolean>;
  readonly activate: (request: HistoricalActivationRequest) => Promise<HistoricalActivationResult>;
  readonly status: () => Promise<unknown>;
  /** Delivery and accepted-head transitions; subscribe before reading status. */
  readonly subscribeStatus?: (listener: () => void) => () => void;
  readonly useAuthoring: <T>(operation: () => Promise<T>) => Promise<T>;
  readonly emit?: ProjectActivityEmit;
}) {
  let selection = await input.history.readViewSelection();
  const incarnation = globalThis.crypto.randomUUID();
  // The served promotion record (and its publication) stays with the gateway; a history reply
  // names only the active selection.
  type HistoryActivation =
    | (Exclude<HistoricalActivationResult, { readonly kind: "active" }> & {
        readonly diagnostics: readonly HistoryDiagnosticV1[];
      })
    | Readonly<{ kind: "active"; selection: ProjectViewSelectionV1 }>;
  let activation: HistoryActivation | null = null;
  const listeners = new Set<() => void>();
  const closed = new AbortController();
  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* Observation cannot change settlement. */
      }
    }
  };
  let tail: Promise<void> = Promise.resolve();
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const pending = tail.then(operation);
    tail = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  };
  const currentSelection = async () => selection;
  const currentActivation = () =>
    activation?.selection.generation === selection.generation ? activation : null;
  const authoringGuard = async () => {
    // Durable truth also fences callers outside this service's selection queue.
    if ((await input.history.readViewSelection()).mode === "historical") {
      throw new HistoryStateError(
        "historical-mode",
        "Return to latest before editing source or drafts.",
      );
    }
  };
  const runIfCurrent = <T>(expected: ProjectViewSelectionV1, operation: () => Promise<T>) =>
    serial(async () => {
      if (selection.generation !== expected.generation || selection.mode !== expected.mode)
        return { kind: "stale" as const };
      return { kind: "current" as const, value: await operation() };
    });
  const activateSelected = async (chosen: ProjectViewSelectionV1) => {
    const target = chosen.mode === "historical" ? chosen.target : input.history.accepted();
    if (target === null)
      throw new HistoryStateError(
        "missing-revision",
        "No durable application revision is available.",
      );
    const activated = await input.activate({ selection: chosen, target });
    const result: HistoryActivation =
      activated.kind === "active"
        ? Object.freeze({ kind: "active" as const, selection: activated.selection })
        : {
            ...activated,
            diagnostics: [
              diagnostic(
                new HistoryActivationError(
                  activated.reason === "stale-selection"
                    ? "superseded"
                    : activated.reason === "unavailable"
                      ? "artifacts-unavailable"
                      : activated.reason === "incompatible"
                        ? "runtime-incompatible"
                        : "activation-failed",
                  activated.detail,
                ),
              ),
            ],
          };
    if (selection.generation === chosen.generation) activation = result;
    if (selection.generation === chosen.generation) notify();
    return result;
  };
  const selectLatest = async (operationId: string) => {
    const result = await input.history.mutateHistory(operationId, { kind: "view-latest" });
    const captured = parseProjectViewSelectionV1(result.value);
    selection = await input.history.readViewSelection();
    notify();
    return captured;
  };
  const stableId = (id: string, purpose: string) =>
    hashCanonicalId("history_", new TextEncoder().encode(JSON.stringify([id, purpose])));

  const readStatus = async (waitMs = 0) => {
    const target = input.history.accepted();
    const selectedGeneration = selection.generation;
    let version = 0;
    let wake: (() => void) | undefined;
    let expired = waitMs === 0;
    const changed = () => {
      version++;
      wake?.();
    };
    const unsubscribe = waitMs === 0 ? undefined : input.subscribeStatus?.(changed);
    if (waitMs > 0) listeners.add(changed);
    closed.signal.addEventListener("abort", changed);
    const timer =
      waitMs === 0
        ? undefined
        : setTimeout(() => {
            expired = true;
            changed();
          }, waitMs);
    try {
      for (;;) {
        if (closed.signal.aborted)
          throw new Error("Project history service closed while observing delivery.");
        const observedVersion = version;
        const project = await input.status();
        if (closed.signal.aborted)
          throw new Error("Project history service closed while observing delivery.");
        const latest = input.history.accepted();
        const result = {
          incarnation,
          selection,
          activation: currentActivation(),
          latest,
          shortLength: input.history.revisionShortLength(),
          project,
        };
        const delivery =
          typeof project === "object" && project !== null && "delivery" in project
            ? project.delivery
            : undefined;
        const pendingTarget =
          target !== null &&
          latest !== null &&
          sameAcceptedProjectRevisionSelectorV2(target, latest) &&
          selection.generation === selectedGeneration &&
          typeof delivery === "object" &&
          delivery !== null &&
          "kind" in delivery &&
          delivery.kind === "pending" &&
          "acceptedRevisionId" in delivery &&
          delivery.acceptedRevisionId === target.acceptedRevisionId &&
          "acceptedRecordId" in delivery &&
          delivery.acceptedRecordId === target.acceptedRecordId;
        if (expired || !pendingTarget) return result;
        // A notification during the async read requires another read, not a wait for a lost event.
        if (observedVersion !== version) continue;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      unsubscribe?.();
      listeners.delete(changed);
      closed.signal.removeEventListener("abort", changed);
    }
  };

  /**
   * `caller`: `helm`, Helm's browser route, whose Undo and Redo restores record `undo` and `redo`;
   * `reset`, an in-place replay load's reset to the opening, whose restore records `karst`.
   */
  const perform = async (
    request: ResolvedProjectHistoryRequestV1,
    caller: HistoryCaller,
  ): Promise<unknown> => {
    if (request.kind === "read_history") {
      const query = request.query;
      switch (query.kind) {
        case "revisions":
          return input.history.readHistoryPage(query);
        case "milestones":
          return input.history.readMilestonesPage(query);
        case "milestone-members":
          return input.history.readMilestoneMembersPage(query);
        case "source": {
          const retained = await input.history.loadAcceptedRevision(query.selector);
          if (retained.kind !== "loaded")
            throw new HistoryStateError("missing-revision", "Historical source is unavailable.");
          const file =
            retained.material.source.files.find((file) => file.path === query.path) ??
            retained.material.assets.assets.find((file) => file.path === query.path);
          if (file === undefined)
            throw new HistoryRequestError(
              "request-shape",
              "Path is absent from the selected revision.",
              "path",
            );
          if (query.offset > file.bytes.length)
            throw new HistoryRequestError(
              "bound",
              "Offset exceeds the retained file size.",
              "offset",
            );
          const end = Math.min(file.bytes.length, query.offset + query.limit);
          return {
            basis: "retained-revision",
            selector: query.selector,
            sequence: retained.value.head.seq,
            admissionConfiguration: retained.value.admissionConfiguration,
            path: query.path,
            byteLength: file.bytes.length,
            offset: query.offset,
            bytesBase64: Buffer.from(file.bytes.subarray(query.offset, end)).toString("base64"),
            nextOffset: end < file.bytes.length ? end : null,
          };
        }
        case "revision": {
          const revision = await input.history.readRevisionAnnotation(query.selector);
          if (revision === null)
            throw new HistoryStateError(
              "missing-revision",
              "Revision is absent from retained history.",
            );
          return { revision };
        }
        case "milestone": {
          const milestone = await input.history.readMilestone(query.milestoneId);
          if (milestone === null)
            throw new HistoryStateError(
              "missing-milestone",
              "Milestone is absent from retained history.",
            );
          return milestone;
        }
        case "status":
          return readStatus(query.waitForDeliveryMs);
      }
    }
    if (request.kind === "update_history")
      return serial(async () => {
        const prior = await input.history.readHistoryOperationReceipt(request.operationId);
        const settled = await input.history.mutateHistory(request.operationId, request.operation);
        if (prior === null && settled.changed) {
          try {
            input.emit?.({
              kind: "history-metadata-settled",
              operationId: request.operationId,
              operation: request.operation.kind,
              observationVersion: settled.observationVersion,
            });
          } catch {
            /* Activity observation cannot change a durable metadata result. */
          }
          notify();
        }
        return settled;
      });
    if (request.kind === "view_revision") {
      const viewed = await serial(() =>
        input.useAuthoring(async () => {
          await input.workspace.setHistoricalMode(true);
          try {
            const target = request.target;
            const operation =
              target.kind === "latest"
                ? { kind: "view-latest" as const }
                : target.kind === "revision"
                  ? { kind: "view-revision" as const, selector: target.selector }
                  : { kind: "view-milestone" as const, milestoneId: target.milestoneId };
            const prior = await input.history.readHistoryOperationReceipt(request.operationId);
            const result = await input.history.mutateHistory(request.operationId, operation);
            const captured = parseProjectViewSelectionV1((result as { value: unknown }).value);
            // An old invocation replay reports its original selection and never reselects it.
            selection = await input.history.readViewSelection();
            if (prior === null) notify();
            return { chosen: captured, changed: prior === null };
          } finally {
            await input.workspace.setHistoricalMode(selection.mode === "historical");
          }
        }),
      );
      const chosen = viewed.chosen;
      // The viewed revision's sequence beside the selection, as every history result reports it.
      let targetSequence: { readonly targetSequence?: number } = {};
      if (chosen.mode === "historical") {
        const viewedRevision = await input.history.readRevisionAnnotation(chosen.target);
        if (viewedRevision === null)
          throw new HistoryStateError(
            "missing-revision",
            "Revision is absent from retained history.",
          );
        targetSequence = { targetSequence: viewedRevision.sequence };
      }
      if (chosen.generation !== selection.generation)
        return {
          selection: chosen,
          ...targetSequence,
          currentSelection: selection,
          activation: "superseded",
        };
      if (!viewed.changed)
        return {
          selection: chosen,
          ...targetSequence,
          activation: currentActivation() ?? "replayed",
        };
      return { selection: chosen, ...targetSequence, activation: await activateSelected(chosen) };
    }
    let restoredLatest: ProjectViewSelectionV1 | undefined;
    // From latest, the restore is delivered like an edit; a view switch would reload every page.
    const returnToLatest = async () => {
      if (selection.mode === "historical")
        restoredLatest = await selectLatest(stableId(request.operationId, "latest"));
    };
    const restored = await serial(() =>
      input.useAuthoring(async () => {
        const resultId = stableId(request.operationId, "result");
        const priorBinding = await input.history.readHistoryOperationReceipt(request.operationId);
        if (
          priorBinding === null &&
          request.target.kind === "view" &&
          request.expectedSelection !== undefined
        ) {
          const current = await input.history.readViewSelection();
          if (JSON.stringify(current) !== JSON.stringify(request.expectedSelection)) {
            throw new HistoryStateError(
              "stale-observation",
              "The displayed historical selection changed; review the target and start a new restore.",
            );
          }
        }
        // The binding records latest; a replay is checked against it below. Authoring is queued here,
        // so latest cannot move between this check and the binding.
        if (priorBinding === null && request.expectedLatest !== undefined) {
          const latest = input.history.accepted();
          if (
            latest === null ||
            !sameAcceptedProjectRevisionSelectorV2(latest, request.expectedLatest)
          ) {
            throw new HistoryStateError(
              "stale-observation",
              "Latest changed since this restore was planned; review history and start a new restore.",
            );
          }
        }
        const binding = await input.history.mutateHistory(request.operationId, {
          kind: "bind-restore",
          source: request.target,
          ...(request.metadata === undefined ? {} : { metadata: request.metadata }),
        });
        const bound = (binding as { value: BoundRestoreV1 }).value;
        const terminal = await input.history.readHistoryOperationReceipt(resultId);
        if (terminal !== null) return terminal.value;
        const recovered = await input.history.readRestoreAcceptance(request.operationId);
        if (recovered !== null) {
          const latestReceipt = await input.history.readHistoryOperationReceipt(
            stableId(request.operationId, "latest"),
          );
          selection = await input.history.readViewSelection();
          // The restore may have committed before its derived view operation. A later
          // explicit selection owns its generation and must not be overwritten by replay.
          if (latestReceipt !== null || selection.generation === bound.selectionGeneration) {
            await returnToLatest();
          }
          await input.workspace.setHistoricalMode(selection.mode === "historical");
          const delivery =
            selection.mode === "latest"
              ? await input.workspace.retryRestoreDelivery(recovered.accepted)
              : UNKNOWN_RESTORE_DELIVERY_V1;
          return (
            (await input.history.mutateHistory(resultId, {
              kind: "settle-restore",
              restoreOperationId: request.operationId,
              outcome: "accepted",
              accepted: recovered.accepted,
              delivery,
            })) as { value: unknown }
          ).value;
        }
        if ((await input.dirtySourceDrafts?.()) === true) {
          throw new HistoryStateError(
            "dirty-draft",
            "Restore requires every conversation's working draft of the project to be clean; accept or discard pending edits first.",
          );
        }
        const current = input.history.accepted();
        if (current === null || !sameAcceptedProjectRevisionSelectorV2(current, bound.current)) {
          throw new HistoryStateError(
            "stale-observation",
            "Latest changed after this restore was bound; use a new invocation.",
          );
        }
        const target = await input.history.loadAcceptedRevision(bound.target);
        if (target.kind !== "loaded")
          throw new HistoryStateError("missing-revision", "Restore target is unavailable.");
        const restored = await input.workspace.restoreAccepted(target, current, {
          metadata: bound.metadata,
          restoreProvenance: bound.provenance,
          operationId: request.operationId,
          origin:
            caller === "helm"
              ? helmRestoreOriginV1(request.operationId)
              : caller === "reset"
                ? "karst"
                : "restore",
          ...("confirmation" in request && request.confirmation !== undefined
            ? { confirmation: request.confirmation }
            : {}),
          beforeDelivery: returnToLatest,
        });
        if (!("acceptedRecordId" in restored)) {
          return {
            outcome: "confirmation-required",
            target: bound.target,
            targetSequence: target.value.head.seq,
            confirmation: restored.confirmation,
            ...(restored.rejectedConfirmation === true ? { rejectedConfirmation: true } : {}),
          };
        }
        const accepted = {
          acceptedRevisionId: restored.acceptedRevisionId,
          acceptedRecordId: restored.acceptedRecordId,
        };
        const outcome = sameAcceptedProjectRevisionSelectorV2(current, accepted)
          ? ("unchanged" as const)
          : ("accepted" as const);
        await returnToLatest();
        await input.workspace.setHistoricalMode(selection.mode === "historical");
        const settled = (
          (await input.history.mutateHistory(resultId, {
            kind: "settle-restore",
            restoreOperationId: request.operationId,
            outcome,
            accepted,
            delivery: restored.delivery,
          })) as { value: unknown }
        ).value;
        // Warnings (a composed rename that did not fit) reach this result and the
        // activity log; the settled receipt a retry replays does not repeat them.
        if (restored.warnings === undefined || restored.warnings.length === 0) return settled;
        try {
          input.emit?.({
            kind: "note",
            component: "history-restore",
            level: "warn",
            message: restored.warnings.map((row) => row.message).join("; "),
            detail: restored.warnings,
          });
        } catch {
          /* observation only */
        }
        return { ...(settled as Record<string, unknown>), warnings: restored.warnings };
      }),
    );
    if (restoredLatest !== undefined && restoredLatest.generation === selection.generation)
      await activateSelected(restoredLatest);
    return restored;
  };
  const serve = async (value: unknown, caller: HistoryCaller): Promise<ProjectHistoryResultV1> => {
    let request: ProjectHistoryRequestV1;
    try {
      request = parseProjectHistoryRequestV1(value);
    } catch (error) {
      return {
        revision: 2,
        outcome: "refused",
        diagnostics: [diagnostic(new HistoryRequestError("request-shape", String(error)))],
      };
    }
    try {
      // A ref resolves once, before the request runs: an accepted entry is never removed, so the
      // selector it names stays the one the request acts on.
      const resolved = await resolveHistoryRequestRefV1(request, (ref) =>
        input.history.resolveRevisionRef(ref),
      );
      return { revision: 2, outcome: "served", value: await perform(resolved, caller) };
    } catch (error) {
      return { revision: 2, outcome: "refused", diagnostics: [diagnostic(error)] };
    }
  };
  /** The agent's, the CLI's and every other caller's requests: a restore records `restore`. */
  const history: ProjectHistoryPortV1 = (value) => serve(value, "other");
  /** Helm's browser route: its Undo and Redo restores record `undo` and `redo`. */
  const helmHistory: ProjectHistoryPortV1 = (value) => serve(value, "helm");
  /**
   * An in-place replay load's reset: restores the opening revision (`#0`) as Helm's Rewind does,
   * under operation `operationId`, recorded `karst` and titled "Reset for a replay"; served
   * `unchanged` when latest already has the opening's content.
   */
  const resetToOpening = (operationId: string): Promise<ProjectHistoryResultV1> =>
    serve(
      {
        kind: "restore_revision",
        operationId,
        target: { kind: "revision", selector: { ref: "#0" } },
      },
      "reset",
    );
  return Object.freeze({
    history,
    helmHistory,
    resetToOpening,
    currentSelection,
    selectionSnapshot: () => selection,
    authoringGuard,
    runIfCurrent,
    close() {
      closed.abort();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    viewing: () => ({
      selection,
      activation:
        activation === null || activation.selection.generation !== selection.generation
          ? null
          : activation.kind === "active"
            ? { kind: "active" as const }
            : { kind: "held" as const, reason: activation.reason, detail: activation.detail },
    }),
    /**
     * Restart re-activates the selected historical view. One that stays held returns the view to
     * latest, which then serves: a view selection is not data. The diagnostics report the held
     * selection with its reason (KST_HISTORY_TARGET_NOT_ACTIVATABLE, `choose-history-target`), then a held latest if any.
     */
    async recoverSelection(): Promise<Readonly<{
      kind: "active" | "returned-to-latest";
      diagnostics: readonly HistoryDiagnosticV1[];
    }> | null> {
      await input.workspace.setHistoricalMode(selection.mode === "historical");
      if (selection.mode !== "historical") return null;
      const historical = selection;
      const recovered = await activateSelected(historical);
      if (recovered.kind === "active") return Object.freeze({ kind: "active", diagnostics: [] });
      const latest = await selectLatest(stableId(JSON.stringify(historical), "restart-latest"));
      await input.workspace.setHistoricalMode(false);
      const served = await activateSelected(latest);
      const held = recovered.diagnostics[0]!;
      return Object.freeze({
        kind: "returned-to-latest",
        diagnostics: [
          {
            ...held,
            message:
              `restart could not re-activate the selected historical revision ` +
              `${historical.target.acceptedRevisionId}, so the view returned to latest: ${held.message}`,
          },
          ...(served.kind === "held" ? served.diagnostics : []),
        ],
      });
    },
  });
}
