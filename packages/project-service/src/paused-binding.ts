import {
  createNativeChokidarWorkspaceBindingV2,
  workspaceAdvancedPastAcknowledgedHeadV2,
  type NativeWorkspaceBindingDependenciesV2,
  type NativeWorkspaceBindingStatusV2,
  type NativeWorkspaceBindingV2,
  type NativeWorkspaceCaptureWorkV2,
  type NativeWorkspaceSnapshotterV2,
} from "@karst/authoring/project-workspace";
import type {
  NativeAcceptedProjectHistory,
  ProjectSnapshotV3,
} from "@karst/authoring/project-session";
import type {
  AcceptedProjectRevisionV3,
  ResolvedDerivationContextV1,
} from "@karst/authoring/project-session";
import type {
  ProjectContentAcknowledgementV2,
  WorkspaceRevisionRefV2,
} from "@karst/authoring/project-session";
import type {
  ProjectActivityDiagnosticV1,
  ProjectActivityEmit,
  ProjectActivityEventV1,
} from "./activity.js";
import type { CapturedProjectWorkspace, ProjectSourceStores } from "./bootstrap.js";
import type {
  ProjectBindingMode,
  ProjectCorrespondenceStatus,
  ProjectInspectDiagnostic,
  ProjectSavedStatus,
} from "./control-protocol.js";
import { createBoundedLocalDogfoodContentInstaller } from "./bounded-local-dogfood-installer.js";
import { createCatalogRecordsFileWriteBackV1 } from "./catalog-records-write-back.js";
import {
  createFinalNativeWorkspaceDeliveryV1,
  type FinalNativeWorkspaceLoadedAcceptedRevisionV1,
  type FinalNativeWorkspaceDeliveryPortV1,
} from "./final-native-workspace-delivery.js";
import type { FinalAuthoringDeliveryV1 } from "./project-authoring-invocation.js";
import {
  ProjectAuthoringNotReadyError,
  type ProjectAuthoringHostV2,
} from "./project-authoring-host.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import {
  UNCHANGED_RESTORE_DELIVERY_V1,
  UNKNOWN_RESTORE_DELIVERY_V1,
  sameAcceptedProjectRevisionSelectorV2,
  type AcceptedProjectRevisionSelectorV2,
  type RestoreDeliveryObservationV1,
} from "@karst/authoring/project-history-metadata";
import { HistoryStateError } from "./project-history-diagnostics.js";
import type { ProjectDependencyFileV1 } from "@karst/atlas";
import { sameProjectDependencyFiles } from "./dependency-files.js";
import type {
  DependencyRestoreInput,
  DependencySectionDeliveryV1,
} from "./dependency-transaction.js";

/** The derivation context of a restore admission, for one accepted snapshot. */
export type RestoreDerivationContextV1 = (
  snapshot: ProjectSnapshotV3,
) => ResolvedDerivationContextV1 | Promise<ResolvedDerivationContextV1>;
import {
  admitAcceptedRestoreV1,
  type RestoreAcceptedResultV1,
  type RestoreAnnotationV1,
} from "./accepted-restore.js";
import {
  createAcceptedDeliveryRetryV1,
  inspectWorkspaceDiagnostic,
  restoreDeliveryObservation,
  withPendingDeliveryDiagnostic,
  type AnsweredDeliveriesV1,
} from "./accepted-delivery-retry.js";

export type {
  RestoreAcceptedResultV1,
  RestoreConfirmationV1,
  RestoredAcceptedSelectorV1,
} from "./accepted-restore.js";
import type {
  ProjectShapeMisfitAssessmentV1,
  ProjectShapeRenameAssessmentV1,
} from "./project-shape-misfits.js";
import { refuseUnansweredShapeRenamesV1 } from "./project-shape-rename-admission.js";
export type ProjectAcceptedHead = AcceptedProjectRevisionV3["head"];
type ExactSavedAcceptedPair = Readonly<{
  saved: WorkspaceRevisionRefV2;
  acceptedHead: ProjectAcceptedHead;
  acknowledgement: ProjectContentAcknowledgementV2;
}>;

/**
 * The phases a watching person is told about. Everything else — attaching,
 * assessing, synchronized, paused, detached — is ordinary progress, and a line
 * per pause would bury the ones that matter.
 */
const REPORTED_WORKSPACE_PHASES: ReadonlySet<string> = new Set([
  "refused",
  "stale",
  "held",
  "cold-required",
  "acknowledgement-required",
]);

/**
 * The workspace status every coordinator reports. The
 * folder coordinator reports its binding's last lifecycle observation; a
 * history-sourced project has no binding, so every field is null.
 */
export interface ProjectWorkspaceStatusV1 {
  readonly phase: NativeWorkspaceBindingStatusV2["phase"] | null;
  readonly workspace: NativeWorkspaceBindingStatusV2["workspace"];
  readonly accepted: NativeWorkspaceBindingStatusV2["accepted"];
  readonly acknowledgement: NativeWorkspaceBindingStatusV2["acknowledgement"];
  readonly candidateKey: NativeWorkspaceBindingStatusV2["candidateKey"];
  readonly confirmation: NativeWorkspaceBindingStatusV2["confirmation"];
}

/** A current synchronization answer: the folder's proof, or `not-applicable` without a folder. */
export type ProjectWorkspaceSynchronizationV1 =
  | Awaited<ReturnType<NativeWorkspaceBindingV2["querySynchronization"]>>
  | Readonly<{ readonly outcome: "not-applicable" }>;

/** What an agent writer's grant is minted from: the accepted head it starts at. */
export interface ProjectAgentWriterBasisV1 {
  readonly acceptedHead: ProjectAcceptedHead;
}

/**
 * The coordinator surface shared by folder-sourced and history-sourced projects.
 * `kind` selects the folder-only extension.
 */
export interface ProjectSourceCoordinatorV1 {
  readonly kind: "folder" | "history";
  /** The source step of accepted delivery: install into the folder, or `not-applicable`. */
  readonly delivery: FinalNativeWorkspaceDeliveryPortV1;
  readonly mode: ProjectBindingMode;
  /** A delivery held permanently is retried only explicitly or after restart. */
  deliverySettled(
    accepted: AcceptedProjectRevisionV3,
    delivered: FinalAuthoringDeliveryV1 | null,
  ): void;
  readonly diagnostics: readonly ProjectInspectDiagnostic[];
  status(): ProjectWorkspaceStatusV1;
  querySynchronization(signal?: AbortSignal): Promise<ProjectWorkspaceSynchronizationV1>;
  restoreAccepted(
    loaded: FinalNativeWorkspaceLoadedAcceptedRevisionV1,
    current: AcceptedProjectRevisionV3,
    metadata?: RestoreAnnotationV1,
  ): Promise<RestoreAcceptedResultV1>;
  /** Retry only a still-current pending accepted restore through ordinary delivery. */
  retryRestoreDelivery(
    accepted: AcceptedProjectRevisionSelectorV2,
  ): Promise<RestoreDeliveryObservationV1>;
  /** Pause source acceptance without changing the selected writer or pending bytes. */
  setHistoricalMode(enabled: boolean): Promise<void>;
  enterAgentWriter<T>(mint: (basis: ProjectAgentWriterBasisV1) => Promise<T>): Promise<T>;
  /** Leave the agent writer only when the serialized transition still has no live grants. */
  leaveAgentWriter(shouldLeave?: () => boolean): Promise<void>;
  close(): Promise<void>;
}

/** The folder-only extension: the native binding and everything that needs a folder. */
export interface FolderProjectWorkspaceCoordinator extends ProjectSourceCoordinatorV1 {
  readonly kind: "folder";
  readonly binding: NativeWorkspaceBindingV2;
  readonly correspondence: ProjectCorrespondenceStatus;
  readonly saved: ProjectSavedStatus;
  readonly acknowledgement: ProjectContentAcknowledgementV2 | null;
  status(): NativeWorkspaceBindingStatusV2;
  querySynchronization: NativeWorkspaceBindingV2["querySynchronization"];
  refresh(): Promise<void>;
  enterFilesystemWriter(signal?: AbortSignal): Promise<void>;
  /** The folder coordinator proves the exact saved/accepted pair before minting. */
  enterAgentWriter<T>(mint: (basis: ExactSavedAcceptedPair) => Promise<T>): Promise<T>;
  confirm: NativeWorkspaceBindingV2["confirm"];
}

/** The history-sourced coordinator: no folder, so nothing beyond the shared surface. */
export interface HistoryProjectWorkspaceCoordinator extends ProjectSourceCoordinatorV1 {
  readonly kind: "history";
  querySynchronization(
    signal?: AbortSignal,
  ): Promise<Readonly<{ readonly outcome: "not-applicable" }>>;
  /**
   * Readiness: the history analogue of entering the filesystem writer. From
   * here on, a pending accepted delivery is redelivered with backoff while no
   * agent writes and latest is selected.
   */
  resumeDelivery(): Promise<void>;
}

export type ProjectWorkspaceCoordinator =
  | FolderProjectWorkspaceCoordinator
  | HistoryProjectWorkspaceCoordinator;

const sameHead = (left: ProjectAcceptedHead, right: ProjectAcceptedHead): boolean =>
  left.sessionId === right.sessionId &&
  left.walEpoch === right.walEpoch &&
  left.seq === right.seq &&
  left.projectId === right.projectId;
const sameWorkspace = (left: WorkspaceRevisionRefV2, right: WorkspaceRevisionRefV2): boolean =>
  left.attachmentId === right.attachmentId &&
  left.bindingIncarnation === right.bindingIncarnation &&
  left.generation === right.generation &&
  left.contentId === right.contentId;

function exactPair(status: NativeWorkspaceBindingStatusV2): ExactSavedAcceptedPair | null {
  const { workspace, accepted, acknowledgement } = status;
  if (
    workspace === null ||
    accepted === null ||
    acknowledgement === null ||
    !sameHead(acknowledgement.head, accepted.head) ||
    !sameWorkspace(acknowledgement.workspace, workspace)
  )
    return null;
  return Object.freeze({ saved: workspace, acceptedHead: accepted.head, acknowledgement });
}

function sumWork<T extends { readonly [K in keyof T]: number }>(left: T, right: T): T {
  return Object.freeze(
    Object.fromEntries(
      Object.keys(left).map((key) => [key, left[key as keyof T] + right[key as keyof T]]),
    ),
  ) as T;
}

function captureWork(left: NativeWorkspaceCaptureWorkV2, right: NativeWorkspaceCaptureWorkV2) {
  return Object.freeze({
    filesystem: sumWork(left.filesystem, right.filesystem),
    canonicalization: sumWork(left.canonicalization, right.canonicalization),
  });
}

/** Reuse the opening capture only after this same snapshotter verifies it is still current. */
function initialSnapshotter(
  delegate: NativeWorkspaceSnapshotterV2,
  capture?: CapturedProjectWorkspace,
): NativeWorkspaceSnapshotterV2 {
  let initial = capture;
  return Object.freeze<NativeWorkspaceSnapshotterV2>({
    async captureSavedRevision(signal: AbortSignal) {
      const selected = initial;
      initial = undefined;
      if (selected === undefined) return delegate.captureSavedRevision(signal);
      const checked = await delegate.verifyCurrent(selected.revision, signal);
      const work = captureWork(selected.work, checked.work);
      if (checked.outcome.kind === "current") {
        return Object.freeze({
          outcome:
            selected.observationGap === undefined
              ? Object.freeze({ kind: "captured" as const, revision: selected.revision })
              : Object.freeze({
                  kind: "observation-gap" as const,
                  reason: selected.observationGap,
                  current: selected.revision,
                }),
          work,
        });
      }
      if (checked.outcome.kind === "changed") {
        const next = await delegate.captureSavedRevision(signal);
        return Object.freeze({ outcome: next.outcome, work: captureWork(work, next.work) });
      }
      return Object.freeze({ outcome: checked.outcome, work });
    },
    verifyCurrent: (expected, signal) => delegate.verifyCurrent(expected, signal),
    close: () => delegate.close(),
  });
}

/** One final native binding handles source and assets for every writer mode. */
export async function startProjectWorkspaceCoordinator(input: {
  readonly project: ValidatedProjectRoot;
  readonly stores: ProjectSourceStores;
  readonly host: ProjectAuthoringHostV2;
  readonly history: NativeAcceptedProjectHistory;
  readonly derivationContext: (
    snapshot: ProjectSnapshotV3,
  ) => ResolvedDerivationContextV1 | Promise<ResolvedDerivationContextV1>;
  readonly initialCapture?: CapturedProjectWorkspace;
  readonly onAccepted?: (accepted: AcceptedProjectRevisionV3) => Promise<FinalAuthoringDeliveryV1>;
  /** Deliveries answered at `serving` whose tail still runs; neither redelivered nor reported pending. */
  readonly answered?: Pick<AnsweredDeliveriesV1, "tailStartedAt">;
  /** Project activity; observation only. */
  readonly emit?: ProjectActivityEmit;
  /**
   * The dependency transaction's restore: a restore whose target records
   * other dependency files installs them first. Absent, a restore keeps the current files.
   */
  readonly dependencyRestore?: <T>(
    input: DependencyRestoreInput<ProjectAuthoringHostV2, RestoreDerivationContextV1, T>,
  ) => Promise<T>;
  /** Vendors the URL imports a saved edit was refused for (KST_URL_IMPORT_NOT_VENDORED). */
  readonly vendorUrlImports?: NativeWorkspaceBindingDependenciesV2["vendorUrlImports"];
  /** The rows of the project database that do not fit a restore target. */
  readonly shapeMisfits?: ProjectShapeMisfitAssessmentV1;
  /**
   * Rename questions, read from the project database: a restore asks them, and an
   * editor save that raises them is refused.
   */
  readonly shapeRenames?: ProjectShapeRenameAssessmentV1;
  /** Test-only first delivery retry delay (`createAcceptedDeliveryRetryV1`). */
  readonly deliveryRetryBaseMs?: number;
}): Promise<FolderProjectWorkspaceCoordinator> {
  const binding = createNativeChokidarWorkspaceBindingV2({
    lease: input.stores.lease,
    snapshotter: initialSnapshotter(input.stores.snapshotter, input.initialCapture),
    // An editor save cannot answer rename questions: one that raises them is refused, coded.
    authoring:
      input.shapeRenames === undefined
        ? input.host.authoring
        : refuseUnansweredShapeRenamesV1({
            host: input.host,
            shapeRenames: input.shapeRenames,
            ways: ["agent-declares-renames", "separate-saves"],
          }),
    recovery: input.host.recovery,
    async acceptedSnapshot() {
      const snapshot = input.host.acceptedSnapshot();
      const accepted = input.history.accepted();
      if (snapshot === null || accepted === null) return null;
      if (
        snapshot.accepted.acceptedRevisionId !== accepted.acceptedRevisionId ||
        snapshot.accepted.acceptedRecordId !== accepted.acceptedRecordId
      ) {
        throw new TypeError("native host and history disagree on the accepted occurrence");
      }
      const derivationContext = await input.derivationContext(snapshot);
      // A held start leaves the head in the context that accepted it. Authoring holds with
      // KST_STARTUP_UPGRADE_HELD, which status lists, until a save passes as the upgrade.
      if (accepted.derivationAuthority.derivationContextId !== derivationContext.id) {
        throw new ProjectAuthoringNotReadyError();
      }
      return Object.freeze({ accepted, derivationContext });
    },
    // The acknowledgement is fsynced and names an accepted head; history's WAL is synced only at
    // a checkpoint. Syncing history first keeps an OS crash from leaving an acknowledgement that
    // names a revision history lost; the folder then holds an unadmitted save.
    acknowledgements: {
      load: (attachmentId) => input.stores.acknowledgements.load(attachmentId),
      async advance(expected, next) {
        if (expected === null || !sameHead(expected.head, next.head))
          await input.history.syncCommitted();
        return input.stores.acknowledgements.advance(expected, next);
      },
    },
    contentBlobs: input.stores.blobs,
    ...(input.vendorUrlImports === undefined ? {} : { vendorUrlImports: input.vendorUrlImports }),
  });
  let mode: ProjectBindingMode = "idle-hold";
  let historicalMode = false;
  let closed = false;
  let closing: Promise<void> | undefined;
  let transitions: Promise<void> = Promise.resolve();
  const contentInstaller = createBoundedLocalDogfoodContentInstaller({
    lease: input.stores.lease,
    observe: () => ({ currentWorkspace: binding.status().workspace }),
  });
  const records = createCatalogRecordsFileWriteBackV1({
    root: input.project.root,
    history: input.history,
    emit: (event) => emitActivity(event),
  });
  const nativeDelivery = createFinalNativeWorkspaceDeliveryV1({
    binding,
    installer: contentInstaller,
    records,
  });
  const deliverRestore = async (
    accepted: AcceptedProjectRevisionV3,
    /** A restore under a dependency change delivers inside its exclusive section. */
    deliver = input.onAccepted,
  ): Promise<RestoreDeliveryObservationV1> => {
    if (deliver === undefined) {
      const retained = await input.history.loadAcceptedRevision(accepted);
      if (retained.kind !== "loaded")
        throw new TypeError("Restore acceptance has no retained delivery material");
      await nativeDelivery.deliver(
        accepted,
        retained,
        new AbortController().signal,
        () => undefined,
      );
      return UNKNOWN_RESTORE_DELIVERY_V1;
    }
    return restoreDeliveryObservation(await retry.deliver(accepted, deliver));
  };
  const inspectDiagnostic = (error: unknown): ProjectInspectDiagnostic =>
    inspectWorkspaceDiagnostic(input.project.root, error);
  const emitActivity = (event: ProjectActivityEventV1): void => {
    // Optional observation can never change a workspace transition.
    try {
      input.emit?.(event);
    } catch {
      /* a listener is not this owner's business */
    }
  };
  const activityDiagnostic = (diagnostic: ProjectInspectDiagnostic): ProjectActivityDiagnosticV1 =>
    Object.freeze({
      code: diagnostic.code,
      message: diagnostic.message,
      ...(diagnostic.repair === undefined ? {} : { repair: diagnostic.repair }),
    });
  /** The last reported unhealthy state, or null while the workspace is healthy. */
  let reportedWorkspace: string | null = null;
  let reportedConfirmation: string | null = null;
  let confirming: string | null = null;
  let confirmingResolved = false;
  const awaitingAuthoringReadiness = (status: NativeWorkspaceBindingStatusV2): boolean =>
    status.diagnostics.some((row) => row instanceof ProjectAuthoringNotReadyError);
  /**
   * Delivery of an acknowledged head refused to overwrite a newer save, and native authoring
   * assesses that save next. Status keeps the KST_SOURCE_INSTALL_HELD row; the save's own result is the news.
   */
  const awaitingNewerSaveAssessment = (
    status: NativeWorkspaceBindingStatusV2,
    diagnostics: readonly ProjectActivityDiagnosticV1[],
  ): boolean =>
    diagnostics.length > 0 &&
    diagnostics.every((row) => row.code === "KST_SOURCE_INSTALL_HELD") &&
    status.accepted !== null &&
    status.workspace !== null &&
    workspaceAdvancedPastAcknowledgedHeadV2(
      status.acknowledgement,
      status.accepted.head,
      status.workspace,
    );
  const observeActivity = (status: NativeWorkspaceBindingStatusV2): void => {
    const diagnostics = Object.freeze(
      status.diagnostics.map((row) => activityDiagnostic(inspectDiagnostic(row))),
    );
    const unhealthy = diagnostics.length > 0 || REPORTED_WORKSPACE_PHASES.has(status.phase);
    const key = JSON.stringify([status.phase, diagnostics.map((row) => [row.code, row.message])]);
    // A healthy startup says nothing; a recovery after a reported problem does,
    // so the recovered line only ever follows a failure.
    // Before the first accepted project the binding has nothing to save against: its
    // bootstrap phases carry KST_PROJECT_HOST_OPERATION_FAILED by construction and are not a broken save.
    // On restart the priming capture reaches the authoring readiness gate by construction;
    // the binding repeats that work once authoring is ready, and reports that result.
    if (
      status.accepted !== null &&
      !awaitingAuthoringReadiness(status) &&
      !awaitingNewerSaveAssessment(status, diagnostics) &&
      key !== reportedWorkspace &&
      (unhealthy || reportedWorkspace !== null)
    ) {
      emitActivity(Object.freeze({ kind: "workspace-status", phase: status.phase, diagnostics }));
      reportedWorkspace = unhealthy ? key : null;
    }
    const confirmation = status.confirmation?.assessmentId ?? null;
    if (confirmation !== reportedConfirmation) {
      if (reportedConfirmation !== null) {
        // `confirm` below reports its own resolution: only it knows whether
        // consent was recorded or the hold ended some other way.
        if (confirming === reportedConfirmation) confirmingResolved = true;
        else {
          emitActivity(
            Object.freeze({
              kind: "confirmation-resolved",
              source: "workspace",
              operationId: reportedConfirmation,
              resolution: "cleared",
            }),
          );
        }
      }
      if (confirmation !== null) {
        // The binding's assessment id is the `patchId` `karst confirm` takes.
        emitActivity(
          Object.freeze({
            kind: "confirmation-required",
            source: "workspace",
            operationId: confirmation,
          }),
        );
      }
      reportedConfirmation = confirmation;
    }
  };
  const sameInstallationHold = (
    left: ProjectInspectDiagnostic,
    right: ProjectInspectDiagnostic,
  ): boolean =>
    left.code === "KST_SOURCE_INSTALL_HELD" &&
    right.code === "KST_SOURCE_INSTALL_HELD" &&
    left.repair?.id === "apply-source-plan-manually" &&
    right.repair?.id === "apply-source-plan-manually" &&
    left.repair.params.component === right.repair.params.component &&
    left.repair.params.path === right.repair.params.path &&
    left.repair.params.reason === right.repair.params.reason;
  /** Redelivery while the filesystem writer holds the folder at latest. */
  const retry = createAcceptedDeliveryRetryV1({
    history: input.history,
    root: input.project.root,
    ...(input.onAccepted === undefined ? {} : { deliver: input.onAccepted }),
    active: () => !historicalMode && mode === "filesystem-writer",
    reobserve: () => observeAccepted(binding.status()),
    retryBaseMs: input.deliveryRetryBaseMs,
    ...(input.answered === undefined ? {} : { answered: input.answered }),
    // A permitted supersession lets the binding accept the save it held.
    superseded: () => binding.refresh(),
  });
  /** Only a pending delivery whose record the binding has observed accepted is delivered. */
  const observeAccepted = (status: NativeWorkspaceBindingStatusV2): void => {
    const delivery = input.history.deliveryStatus();
    if (
      delivery.kind === "pending" &&
      status.accepted?.acceptedRecordId !== delivery.accepted.acceptedRecordId
    )
      return;
    retry.observe();
  };
  const unsubscribe = binding.subscribe(observeAccepted);
  const unsubscribeActivity = binding.subscribe(observeActivity);
  try {
    // The binding retains a verified capture before opening delivery, but cannot author while paused.
    await binding.start();
    binding.pause();
  } catch (error) {
    unsubscribe();
    unsubscribeActivity();
    await binding.detach();
    throw error;
  }
  const transition = <T>(operation: () => Promise<T>): Promise<T> => {
    const pending = transitions.then(async () => {
      if (closed) throw new TypeError("project workspace coordinator is closed");
      return operation();
    });
    transitions = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  };
  const resume = async (signal?: AbortSignal): Promise<void> => {
    mode = "filesystem-writer";
    if (historicalMode) {
      binding.pause();
      return;
    }
    try {
      observeAccepted(await binding.resume(signal));
    } catch (error) {
      mode = "idle-hold";
      throw error;
    }
  };
  return Object.freeze<FolderProjectWorkspaceCoordinator>({
    kind: "folder",
    deliverySettled: retry.settled,
    binding,
    delivery: nativeDelivery,
    get mode() {
      return mode;
    },
    get correspondence(): ProjectCorrespondenceStatus {
      const status = binding.status();
      if (status.acknowledgement === null || status.accepted === null) return "unattached";
      if (!sameHead(status.acknowledgement.head, status.accepted.head)) return "mismatch";
      return (status.phase === "synchronized" || status.phase === "paused") &&
        exactPair(status) !== null
        ? "synchronized"
        : "held";
    },
    get saved(): ProjectSavedStatus {
      const workspace = binding.status().workspace;
      return workspace === null
        ? Object.freeze({ kind: "absent" })
        : Object.freeze({ kind: "captured", revision: workspace });
    },
    get acknowledgement() {
      return binding.status().acknowledgement;
    },
    get diagnostics() {
      const diagnostics = binding
        .status()
        .diagnostics.filter((row) => !(row instanceof ProjectAuthoringNotReadyError))
        .map(inspectDiagnostic);
      for (const diagnostic of retry.diagnostics) {
        if (!diagnostics.some((current) => sameInstallationHold(current, diagnostic))) {
          diagnostics.push(diagnostic);
        }
      }
      return withPendingDeliveryDiagnostic(input.history, diagnostics, input.answered);
    },
    status: () => binding.status(),
    querySynchronization: (signal) => binding.querySynchronization(signal),
    async refresh() {
      observeAccepted(await binding.refresh());
    },
    retryRestoreDelivery: (accepted) =>
      transition(async () => {
        await retry.idle();
        if (historicalMode || closed) return UNKNOWN_RESTORE_DELIVERY_V1;
        const current = input.history.accepted();
        const pending = input.history.deliveryStatus();
        if (
          current === null ||
          !sameAcceptedProjectRevisionSelectorV2(current, accepted) ||
          pending.kind !== "pending" ||
          !sameAcceptedProjectRevisionSelectorV2(pending.accepted, accepted)
        ) {
          return UNKNOWN_RESTORE_DELIVERY_V1;
        }
        // Without a delivery port, only the folder's source step runs.
        if (input.onAccepted === undefined) return deliverRestore(pending.accepted);
        return restoreDeliveryObservation(await retry.retry(pending.accepted));
      }),
    restoreAccepted: (loaded, currentAccepted, annotation) =>
      transition(async () => {
        const priorMode = mode;
        binding.pause();
        const signal = new AbortController().signal;
        try {
          // This read queues behind prior native work and never admits pending saved bytes.
          const synchronized = await binding.querySynchronization(signal);
          // Historical restart can lack a current native acknowledgement. The fresh capture
          // below proves source/asset equality directly; a failed synchronization read still refuses.
          if (
            synchronized.outcome !== "synchronized" &&
            synchronized.outcome !== "not-synchronized"
          ) {
            throw new HistoryStateError(
              "dirty-workspace",
              "Restore requires saved source and assets to match latest.",
            );
          }
          const captured = await input.stores.snapshotter.captureSavedRevision(signal);
          if (captured.outcome.kind !== "captured") {
            throw new HistoryStateError(
              "dirty-workspace",
              "Restore could not capture a stable workspace.",
            );
          }
          const snapshot = input.host.acceptedSnapshot();
          if (
            snapshot === null ||
            snapshot.accepted.acceptedRecordId !== currentAccepted.acceptedRecordId
          ) {
            throw new HistoryStateError(
              "stale-observation",
              "Latest changed before restore preparation.",
            );
          }
          const latest = await input.history.loadAcceptedRevision(currentAccepted);
          if (latest.kind !== "loaded")
            throw new TypeError("Latest source and assets are unavailable");
          const saved = captured.outcome.revision;
          const sourceBytes = new Map(
            saved.sources.map((file) => [file.canonicalPath, file.bytes]),
          );
          const assetBytes = new Map(saved.assets.map((file) => [file.path, file.bytes]));
          const equalFiles = (
            files: readonly { readonly path: string; readonly bytes: Uint8Array }[],
            bytes: ReadonlyMap<string, Uint8Array>,
          ) =>
            files.length === bytes.size &&
            files.every((file) => {
              const savedBytes = bytes.get(file.path);
              return savedBytes !== undefined && Buffer.from(file.bytes).equals(savedBytes);
            });
          if (
            !equalFiles(latest.material.source.files, sourceBytes) ||
            !equalFiles(latest.material.assets.assets, assetBytes)
          ) {
            throw new HistoryStateError(
              "dirty-workspace",
              "Saved source or assets changed before restore; the new save is preserved.",
            );
          }
          const admit = (
            host: ProjectAuthoringHostV2,
            derivationContext: RestoreDerivationContextV1,
            dependencies: readonly ProjectDependencyFileV1[],
            committed?: () => Promise<void>,
            deliver?: DependencySectionDeliveryV1,
          ) =>
            admitAcceptedRestoreV1({
              host,
              snapshot,
              derivationContext,
              loaded,
              current: currentAccepted,
              latest,
              annotation,
              signal,
              dependencies,
              ...(committed === undefined ? {} : { committed }),
              ...(input.shapeMisfits === undefined ? {} : { shapeMisfits: input.shapeMisfits }),
              ...(input.shapeRenames === undefined
                ? {}
                : { shapeRenames: input.shapeRenames, history: input.history }),
              verifyWorkspace: async () => {
                const fresh = await input.stores.snapshotter.verifyCurrent(saved, signal);
                if (fresh.outcome.kind !== "current") {
                  throw new HistoryStateError(
                    "dirty-workspace",
                    "Saved files changed during restore; the new save is preserved.",
                  );
                }
              },
              unchangedDelivery: UNCHANGED_RESTORE_DELIVERY_V1,
              // Ordinary admitted delivery owns no-clobber installation. Never roll back a concurrent save.
              deliver: (accepted) => deliverRestore(accepted, deliver),
              describeDiagnostic: (row) => {
                const found = inspectDiagnostic(row);
                return `${found.code}: ${found.message}`;
              },
            });
          const target = loaded.material.source.dependencies ?? [];
          const current = latest.material.source.dependencies ?? [];
          if (
            input.dependencyRestore === undefined ||
            sameProjectDependencyFiles(target, current)
          ) {
            return await admit(input.host, input.derivationContext, current);
          }
          return await input.dependencyRestore({
            files: target,
            admit: ({ host, derivationContext, files, committed, deliver }) =>
              admit(host, derivationContext, files, committed, deliver),
            committed: (value) => !("kind" in value),
          });
        } finally {
          mode = priorMode;
          // Refusal must not turn a concurrent save into a native acceptance. The normal watcher
          // resumes only for the existing filesystem writer, with historical viewing still paused.
          if (priorMode === "filesystem-writer" && !historicalMode)
            observeAccepted(await binding.resume(undefined, false));
          else binding.pause();
        }
      }),
    setHistoricalMode: (enabled) =>
      transition(async () => {
        if (historicalMode === enabled) return;
        historicalMode = enabled;
        if (enabled) {
          retry.cancel();
          binding.pause();
          await binding.querySynchronization();
          await retry.idle();
        } else if (mode === "filesystem-writer") {
          observeAccepted(await binding.resume());
        }
      }),
    enterFilesystemWriter: (signal) => transition(() => resume(signal)),
    enterAgentWriter<T>(mint: (basis: ExactSavedAcceptedPair) => Promise<T>) {
      return transition(async () => {
        const alreadyAgentWriter = mode === "agent-writer";
        mode = "idle-hold";
        binding.pause();
        try {
          // The read-only query queues behind prior native work and proves this exact handoff.
          const observed = await binding.querySynchronization();
          const pair = exactPair(observed.status);
          if (observed.outcome !== "synchronized" || pair === null) {
            throw new TypeError(
              "agent writer requires exact accepted/source/asset synchronization",
            );
          }
          const value = await mint(pair);
          mode = "agent-writer";
          return value;
        } catch (error) {
          if (alreadyAgentWriter) {
            mode = "agent-writer";
            binding.pause();
          } else {
            try {
              await resume();
            } catch (resumeError) {
              throw new AggregateError(
                [error, resumeError],
                "agent writer handoff and filesystem resume failed",
              );
            }
          }
          throw error;
        }
      });
    },
    leaveAgentWriter: (shouldLeave) =>
      transition(async () => {
        if (shouldLeave === undefined || shouldLeave()) await resume();
      }),
    confirm: (confirmation, signal) =>
      transition(async () => {
        if (historicalMode)
          throw new HistoryStateError(
            "historical-mode",
            "Return to latest before confirming source changes.",
          );
        const before = binding.status().accepted?.acceptedRecordId ?? null;
        confirming = confirmation.assessmentId;
        confirmingResolved = false;
        try {
          const status = await binding.confirm(confirmation, signal);
          observeAccepted(status);
          return status;
        } finally {
          const resolved = confirmingResolved;
          confirming = null;
          confirmingResolved = false;
          if (resolved) {
            // Consent was recorded only if the confirmed candidate became the new
            // accepted occurrence; every other ending merely cleared the hold.
            const after = binding.status().accepted?.acceptedRecordId ?? null;
            emitActivity(
              Object.freeze({
                kind: "confirmation-resolved",
                source: "workspace",
                operationId: confirmation.assessmentId,
                resolution: after !== null && after !== before ? "confirmed" : "cleared",
              }),
            );
          }
        }
      }),
    close() {
      if (closing !== undefined) return closing;
      closed = true;
      mode = "idle-hold";
      retry.close();
      unsubscribe();
      unsubscribeActivity();
      closing = (async () => {
        await transitions;
        await retry.idle();
        await binding.detach();
        await records.close();
      })();
      return closing;
    },
  });
}
