import {
  admissionConfigurationForConfiguration,
  authRolesForConfiguration,
  type KarstAdmissionRuntime,
  type KarstConfiguration,
} from "./definition.js";
import type { ProjectAgentCompositionMaterial } from "./agent-composition.js";
import type { ProjectShapeRenameAssessmentV1 } from "./project-shape-misfits.js";
import {
  refuseUndeclaredAccessRolesV1,
  type ProjectAcceptedEntitiesReadV1,
} from "./project-access-role-admission.js";
import { refuseUnansweredShapeRenamesV1 } from "./project-shape-rename-admission.js";
import { readTreeCatalogRecordRowsV1 } from "./tree-catalog-records.js";
import { errorDetail, isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import { isProjectServiceDiagnosticError } from "./diagnostics.js";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { BrowserStorageQuotaError } from "@karst/os";
import type { LockedBrowserAcceptedHistoryDatabase } from "@karst/os/browser-sqlite";
import type { ProjectSourceContentId } from "@karst/atlas";
import { AcceptedProjectHistoryRecoveryError } from "@karst/authoring/accepted-project-history";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";
import type { ResolvedDerivationContextV1 } from "@karst/authoring";
import { sameAdmissionConfigurationV1 } from "@karst/authoring/project-session";
import {
  createFileAcceptedProjectHistory,
  createProjectAuthoringSessionFifo,
  openFileAcceptedProjectHistory,
  probeSelectedAcceptedHistoryFormat,
  type FinalProjectAuthoringRequestV1,
  type NativeAcceptedProjectHistory,
  type AcceptedProjectProgressEventV1,
  type ProjectSnapshotV3,
} from "@karst/authoring/project-session";

import { nativeFilesystemForConfiguration, warmUpForConfiguration } from "./definition.js";
import {
  bootstrapFailed,
  browserStorageQuotaExceeded,
  projectHistoryLocationNotEmpty,
  projectHostFailed,
} from "./diagnostics.js";
import {
  createFinalAuthoringInvocationEngineV1,
  finalAuthoringSourceSettledV1,
  ownFinalAuthoringDeliveryV1,
  type FinalAuthoringDeliveryPortV1,
  type FinalAuthoringDeliveryV1,
  type FinalAuthoringInvocationEngineV1,
} from "./project-authoring-invocation.js";
import {
  createProjectAuthoringHostV2,
  createProjectAuthoringMutationGateV1,
  type ProjectAuthoringMutationGateV1,
  type ProjectAuthoringHostV2,
} from "./project-authoring-host.js";
import {
  bindProjectSessionReadinessV1,
  createProjectReadinessV1,
  projectReadinessPreparationWorkV1,
  projectSessionAuthorityReadinessV1,
  type ProjectReadinessV1,
  type ProjectServingLaunchV1,
} from "./project-readiness.js";
import { projectWarmItemsV1, runWarmWorkV1 } from "./warm-work.js";
import { serviceIdle } from "./service-idle.js";
import type { ProjectMutationLease } from "./mutation-lease.js";
import {
  historyDependencyDerivations,
  type DependencyDerivationStore,
} from "./dependency-derivation.js";
import type { IdentifiedDependencyFilesV1 } from "./dependency-files.js";
import {
  createAcceptedProgressFanout,
  type AcceptedProgressFanout,
  type AcceptedProgressListener,
} from "./accepted-progress-fanout.js";
import type { MutableProjectState } from "./project-service.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import {
  readOpeningHistory,
  readProjectOpening,
  removeProjectOpening,
  requireNoSourceFolders,
  requireOpeningHistoryLineage,
  requireProjectSourceMode,
  requireRecordedSourceMode,
  type OpeningHistory,
  type ProjectOpening,
} from "./source-mode.js";
import { publishInstalledMeasurement } from "./installed-measurement.js";
import {
  HistoryStateError,
  HistoryRequestError,
  HistoryActivationError,
} from "./project-history-diagnostics.js";

function observeAcceptedHistoryMilestone(
  project: ValidatedProjectRoot,
  event: AcceptedProjectProgressEventV1,
): void {
  const accepted = event.accepted;
  publishInstalledMeasurement(() => ({
    kind: "project-delivery-milestone",
    milestone: event.kind,
    projectRoot: project.root,
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
    acceptedHead: accepted.head,
  }));
}

export interface ProjectSessionLayout {
  readonly stateDirectory: string;
  readonly sessionDirectory: string;
  readonly acceptedHistoryDirectory: string;
}

export interface ProjectSessionIdentity {
  readonly revision: 1;
  readonly sessionId: string;
  readonly walEpoch: string;
}

type ProjectOpeningRequestV1 = Extract<
  FinalProjectAuthoringRequestV1,
  { readonly kind: "project-opening" }
>;

type ProjectDerivationContextV1 = ProjectOpeningRequestV1["derivationContext"];

type ProjectAuthoringHostInputsV2 = Omit<
  Parameters<typeof createProjectAuthoringHostV2>[0],
  "session" | "history"
>;

/**
 * A held start: its upgrade refused under the session context, and a repair candidate (a
 * folder-sourced project's next save) can lift the hold without a restart.
 */
export interface StartupUpgradeHeldV1 {
  readonly kind: "upgrade-held";
  /** The coded hold: its row, then the refusal's rows. Every authoring request answers with it. */
  readonly hold: unknown;
  /**
   * Resolves with the committed upgrade, which the start then recovers and serves. `refused`
   * receives the hold of each candidate that still refuses. Rejects when `signal` aborts.
   */
  repaired(
    signal: AbortSignal,
    refused: (hold: unknown) => void,
  ): Promise<FinalAcceptedProjectRevisionV3>;
  /**
   * The start stopped waiting on this hold: `authoring-ready` lifted after the repair, or the
   * parked sequence ended otherwise (a close, a failed recovery). `failure` is undefined when
   * `serving-ready` lifted, otherwise what holds it. It may be called again when the sequence
   * ends after a lift; a history-sourced repair's save answers at the first call.
   */
  ended?(failure?: unknown): void;
}

function isStartupUpgradeHeld(
  value: FinalAcceptedProjectRevisionV3 | StartupUpgradeHeldV1,
): value is StartupUpgradeHeldV1 {
  return "kind" in value && value.kind === "upgrade-held";
}

/** Authorities acquired once for one final authoring host lifecycle. */
export interface FinalProjectSessionAuthoritySet {
  readonly host: ProjectAuthoringHostInputsV2;
  readonly invocation: {
    readonly derivationContext: (
      snapshot: ProjectSnapshotV3,
      signal?: AbortSignal,
    ) => ProjectDerivationContextV1 | Promise<ProjectDerivationContextV1>;
    readonly recoveryDerivationContext?: FinalProjectSessionAuthoritySet["invocation"]["derivationContext"];
    /** The installed authority changed: admit a successor before exact recovery is possible. */
    readonly upgradeBeforeRecovery?: true;
    /**
     * Admits the start's upgrade. A refusal that a later candidate can repair without a restart
     * answers `upgrade-held`: the start parks on it (`StartupUpgradeHeldV1`).
     */
    readonly admitStartupConfiguration?: (
      runtime: FinalProjectAuthoringRuntime,
      signal: AbortSignal,
    ) => Promise<FinalAcceptedProjectRevisionV3 | StartupUpgradeHeldV1>;
    readonly delivery: FinalAuthoringDeliveryPortV1;
    readonly faults?: Parameters<typeof createFinalAuthoringInvocationEngineV1>[0]["faults"];
    readonly readDefaultMilestoneId?: () => Promise<string | null>;
    readonly authoringGuard?: () => void | Promise<void>;
    readonly vendorUrlImports?: Parameters<
      typeof createFinalAuthoringInvocationEngineV1
    >[0]["vendorUrlImports"];
  };
  /**
   * Awaited once before every gated commit: the tails of deliveries answered at `serving`, so a
   * commit that starts after an answer never supersedes that revision mid-tail. Not atomic with
   * acceptance: a writer already past this wait can still supersede it (a false held report).
   */
  readonly beforeCommit?: () => Promise<void>;
  /** Binds host-owned runtime ports before opening assessment or accepted recovery. */
  bindRuntime(
    input: FinalProjectAuthoringRuntime & {
      readonly acceptedHistory: NativeAcceptedProjectHistory;
    },
  ): Promise<void>;
  /** Releases every resource transferred by a successful authority acquisition. */
  close(): Promise<void>;
}

/** Stable capture plus the authority set used to admit the genuine opening. */
export interface FreshFinalProjectSessionOpening {
  readonly identity: ProjectSessionIdentity;
  readonly historyMode: "offline" | "serving";
  readonly opening: ProjectOpeningRequestV1;
  readonly authorities: FinalProjectSessionAuthoritySet;
  /**
   * The start's dependency derivation, read when no history existed to hold it
   * (`ProjectDependencies.unstoredDerivation`); the history this opening creates stores it once.
   */
  readonly dependencyDerivation?: Readonly<{ identity: string; bytes: Uint8Array }>;
}

export interface ProjectSessionResourceOpening<T> {
  /** A successful open transfers complete resource ownership to the returned value. */
  open(): Promise<T>;
  /** Releases only resources retained by a rejected open. */
  rollback(): Promise<void>;
}

export interface ProjectSessionCompositionDependencies {
  /**
   * Called once accepted history with a current revision is recovered, before authority
   * acquisition and serving: the service process answers export from here on. A rejection
   * fails the opening.
   */
  readonly onHistoryRecovered?: (history: NativeAcceptedProjectHistory) => Promise<void>;
  /**
   * The history the start opened and recovered before its dependency install; the opening takes
   * it and opens none of its own. Omitted, the opening opens the history itself.
   */
  readonly openedHistory?: OpenedProjectServiceHistory;
  /** Acquired once before choosing a history path; undefined retains Node SQLite. */
  readonly browserHistoryDatabase?: (
    historyRoot: string,
  ) => Promise<LockedBrowserAcceptedHistoryDatabase>;
  readonly createFreshOpening?: (input: {
    readonly project: ValidatedProjectRoot;
    readonly lease: ProjectMutationLease;
    /** Present only after recovery of an initialized, still-empty final history. */
    readonly historyIdentity?: ProjectSessionIdentity;
    /**
     * Present exactly for a history-sourced project: the
     * opening file, whose starter files the opening is built from.
     */
    readonly opening?: ProjectOpening;
  }) => ProjectSessionResourceOpening<FreshFinalProjectSessionOpening>;
  readonly createRecoveryAuthoritiesOpening: (input: {
    readonly project: ValidatedProjectRoot;
    readonly lease: ProjectMutationLease;
    readonly identity: ProjectSessionIdentity;
    readonly snapshot: ProjectSnapshotV3;
    readonly history: NativeAcceptedProjectHistory;
    /** Exact accepted occurrence supplies retained authority-selection evidence. */
    readonly accepted: FinalAcceptedProjectRevisionV3;
  }) => ProjectSessionResourceOpening<FinalProjectSessionAuthoritySet>;
  /**
   * Rename questions, read from the project database. The invocation engine's saves
   * (reprint and program promotion) cannot answer them, so a candidate that raises them is refused
   * there, coded. Absent, nothing is read.
   */
  readonly shapeRenames?: ProjectShapeRenameAssessmentV1;
  /** What an accepted image's rules already name, so a role removed from `auth.roles` blocks no save. */
  readonly acceptedEntities?: ProjectAcceptedEntitiesReadV1;
  /**
   * The caller establishes serving right after a restart opens, and recovery shares this thread,
   * so it waits for a release. A session that serves before it recovers is released when the open
   * has bound its late ports (`establishServing`), so recovery does not compete with the first
   * delivery. A folder-sourced restart whose head was already delivered, without startup admission,
   * awaits recovery while serving: it is released when its host child passes its launch gate or the
   * retained attempt settles, so recovery does not delay the work that launches the child.
   */
  readonly recoveryAfterServing?: boolean;
  /** Runtime profile whose admission policy the requested admission configuration uses. */
  readonly admissionRuntime: KarstAdmissionRuntime;
  /** The startup agent composition, whose prompt the warm list composes. */
  readonly agentComposition?: ProjectAgentCompositionMaterial;
  /** The warm list's `program-style-compiler` item: false with no served release. */
  readonly warmProgramStyles?: (pace: () => Promise<void>) => Promise<boolean>;
  /** Package-private recovery seam used by the final session composition. */
  readonly recoverAccepted?: (
    host: ProjectAuthoringHostV2,
    request: Parameters<ProjectAuthoringHostV2["recovery"]["recoverAccepted"]>[0],
    signal: AbortSignal,
  ) => ReturnType<ProjectAuthoringHostV2["recovery"]["recoverAccepted"]>;
}

export interface FinalProjectAuthoringRuntime {
  readonly host: ProjectAuthoringHostV2;
  readonly engine: FinalAuthoringInvocationEngineV1;
  readonly derivationContext: FinalProjectSessionAuthoritySet["invocation"]["derivationContext"];
  /** Runs a dependency change with no other gate mutation in flight. */
  readonly exclusive: ProjectAuthoringMutationGateV1["exclusive"];
  /** Counts an accepted delivery or a program save in the gate, which `exclusive` waits for. */
  readonly shared: ProjectAuthoringMutationGateV1["shared"];
  /** Counts a save's prospective delivery inside its commit's shared mutation. */
  readonly joined: ProjectAuthoringMutationGateV1["joined"];
}

type FinalAcceptedProjectRevisionV3 = NonNullable<
  ReturnType<NativeAcceptedProjectHistory["accepted"]>
>;

export interface FinalAcceptedDeliveryOutcome {
  readonly accepted: FinalAcceptedProjectRevisionV3;
  readonly delivery: FinalAuthoringDeliveryV1;
  readonly diagnostics: readonly unknown[];
}

export type FinalProjectOpeningOutcome = FinalAcceptedDeliveryOutcome;

export interface NeedsProjectBootstrapState extends MutableProjectState {
  readonly kind: "needs-bootstrap";
  readonly layout: ProjectSessionLayout;
}

export interface ReadyProjectSessionState extends MutableProjectState {
  readonly kind: "ready";
  readonly layout: ProjectSessionLayout;
  readonly identity: ProjectSessionIdentity;
  readonly acceptedHistory: NativeAcceptedProjectHistory;
  /** Present only for the sequence-zero opening performed by this acquisition. */
  readonly opening: FinalProjectOpeningOutcome | null;
  acceptedSnapshot(): ProjectSnapshotV3;
  /**
   * Subscribe to this session's accepted-history progress events from now on.
   * The listener must only schedule work; a throw is contained. Returns the
   * unsubscribe function.
   */
  observeAcceptedProgress(listener: AcceptedProgressListener): () => void;
  useAuthoring<T>(operation: (runtime: FinalProjectAuthoringRuntime) => T | Promise<T>): Promise<T>;
}

export type ProjectSessionState = NeedsProjectBootstrapState | ReadyProjectSessionState;

function sessionStateFailure(
  path: string,
  detail: string,
  cause?: unknown,
): ReturnType<typeof projectHostFailed> {
  return projectHostFailed(path, "session-state-failed", detail, cause);
}

/**
 * An opening that failed because the browser refused an accepted-history
 * write for quota is that refusal (KST_BROWSER_STORAGE_QUOTA_EXCEEDED), whatever wrapped it on the way out. Only refusals
 * known to be uncommitted count: the adapter's error and accepted history's coded row. An
 * unresolved indeterminate commit (whose reason may be a quota error) is not one.
 */
function openingStorageQuotaRefusal(
  error: unknown,
): ReturnType<typeof browserStorageQuotaExceeded> | undefined {
  const seen = new Set<unknown>();
  const found = (value: unknown, depth: number): boolean => {
    if (depth > 8 || typeof value !== "object" || value === null || seen.has(value)) return false;
    seen.add(value);
    if (value instanceof BrowserStorageQuotaError) return true;
    const row = value as {
      readonly code?: unknown;
      readonly repair?: { readonly params?: { readonly component?: unknown } };
      readonly cause?: unknown;
      readonly errors?: unknown;
      readonly diagnostics?: unknown;
    };
    if (
      row.code === "KST_BROWSER_STORAGE_QUOTA_EXCEEDED" &&
      row.repair?.params?.component === "accepted-history"
    )
      return true;
    const nested = [
      row.cause,
      ...(Array.isArray(row.errors) ? row.errors : []),
      ...(Array.isArray(row.diagnostics) ? row.diagnostics : []),
    ];
    return nested.some((next) => found(next, depth + 1));
  };
  if (isProjectServiceDiagnosticError(error) && error.code === "KST_BROWSER_STORAGE_QUOTA_EXCEEDED")
    return error;
  return found(error, 0) ? browserStorageQuotaExceeded("accepted-history", error) : undefined;
}

function isUserShapeRefusal(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name === "ShapePlanError" &&
    "fault" in error &&
    error.fault === "user" &&
    "code" in error &&
    typeof error.code === "string" &&
    "repair" in error &&
    typeof error.repair === "object" &&
    error.repair !== null
  );
}

function sessionBoundaryFailure(path: string, phase: string, error: unknown): Error {
  if (
    isProjectDiagnosticError(error) ||
    error instanceof HistoryStateError ||
    error instanceof HistoryRequestError ||
    error instanceof HistoryActivationError
  )
    return error;
  return sessionStateFailure(path, `${phase}: ${errorDetail(error)}`, error);
}

function authoringAttemptSummary(attempt: {
  readonly kind: string;
  readonly diagnostics?: readonly unknown[];
}): string {
  const diagnostics = (attempt.diagnostics ?? []).flatMap((diagnostic) => {
    if (typeof diagnostic !== "object" || diagnostic === null) return [];
    const code =
      "code" in diagnostic && typeof diagnostic.code === "string" ? diagnostic.code : undefined;
    const message =
      "message" in diagnostic && typeof diagnostic.message === "string"
        ? diagnostic.message
        : undefined;
    if (code === undefined) return [];
    return [message === undefined || message === code ? code : `${code}: ${message}`];
  });
  return diagnostics.length === 0 ? attempt.kind : `${attempt.kind} (${diagnostics.join("; ")})`;
}

function openingAttemptFailure(
  path: string,
  attempt: {
    readonly kind: string;
    readonly diagnostics?: readonly unknown[];
  },
): Error {
  const detail = `final project opening was ${authoringAttemptSummary(attempt)}`;
  const diagnostics = attempt.diagnostics ?? [];
  const userRefusal =
    attempt.kind === "refused" &&
    diagnostics.length > 0 &&
    diagnostics.every(
      (diagnostic) =>
        typeof diagnostic === "object" &&
        diagnostic !== null &&
        "fault" in diagnostic &&
        diagnostic.fault === "user",
    );
  // Retain the complete owning attempt, including typed repairs, as the cause.
  return userRefusal
    ? bootstrapFailed(path, "gate-refused", detail, attempt)
    : sessionStateFailure(path, detail, attempt);
}

function layoutFor(project: ValidatedProjectRoot): ProjectSessionLayout {
  const stateDirectory = join(project.karstDirectory, "state");
  const acceptedHistoryDirectory = join(stateDirectory, "accepted-history");
  return Object.freeze({
    stateDirectory,
    sessionDirectory: acceptedHistoryDirectory,
    acceptedHistoryDirectory,
  });
}

function identityOf(input: {
  readonly sessionId: string;
  readonly walEpoch: string;
}): ProjectSessionIdentity {
  if (input.sessionId.length === 0 || input.walEpoch.length === 0) {
    throw new TypeError("accepted history identity has an empty component");
  }
  return Object.freeze({
    revision: 1,
    sessionId: input.sessionId,
    walEpoch: input.walEpoch,
  });
}

function sameIdentity(left: ProjectSessionIdentity, right: ProjectSessionIdentity): boolean {
  return left.sessionId === right.sessionId && left.walEpoch === right.walEpoch;
}

function snapshotOf(
  accepted: NonNullable<ReturnType<NativeAcceptedProjectHistory["accepted"]>>,
): ProjectSnapshotV3 {
  return Object.freeze({
    revision: 3,
    accepted: Object.freeze({
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
    }),
    head: Object.freeze({ ...accepted.head }),
    derivationContextId: accepted.derivationAuthority.derivationContextId,
  });
}

function sameSnapshot(left: ProjectSnapshotV3, right: ProjectSnapshotV3): boolean {
  return (
    left.accepted.acceptedRevisionId === right.accepted.acceptedRevisionId &&
    left.accepted.acceptedRecordId === right.accepted.acceptedRecordId &&
    left.derivationContextId === right.derivationContextId &&
    left.head.sessionId === right.head.sessionId &&
    left.head.walEpoch === right.head.walEpoch &&
    left.head.seq === right.head.seq &&
    left.head.projectId === right.head.projectId
  );
}

function abortableRecoveryStep<T>(operation: T | PromiseLike<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal.addEventListener("abort", aborted, { once: true });
    void Promise.resolve(operation).then(
      (value) => {
        signal.removeEventListener("abort", aborted);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", aborted);
        reject(error);
      },
    );
  });
}

async function settleAcceptedDelivery(
  accepted: FinalAcceptedProjectRevisionV3,
  deliveryPort: FinalAuthoringDeliveryPortV1,
  path: string,
  /** The recorded source mode; only it accepts `not-applicable`. */
  historySourced: boolean,
  settlePendingSource = false,
  sourceSettled?: () => void,
): Promise<{
  readonly delivery: FinalAuthoringDeliveryV1;
  readonly diagnostics: readonly unknown[];
  /** The settled source step found a save newer than this acknowledged revision (not a hold). */
  readonly sourceSuperseded: boolean;
}> {
  try {
    let sourceStepSettled = false;
    const deliver = async (settled?: () => void): Promise<FinalAuthoringDeliveryV1> =>
      ownFinalAuthoringDeliveryV1(
        accepted,
        await deliveryPort.deliver(
          accepted,
          new AbortController().signal,
          () => undefined,
          settled,
        ),
        historySourced,
      );
    let delivery = await deliver(
      sourceSettled === undefined
        ? undefined
        : () => {
            sourceStepSettled = true;
            sourceSettled();
          },
    );
    // A revision not yet served returns before its source step settles (a configuration successor
    // admitted at startup does), and the second delivery waits for that step.
    if (
      settlePendingSource &&
      !sourceStepSettled &&
      delivery.sourceSynchronization.kind === "pending"
    ) {
      delivery = await deliver(() => {
        sourceStepSettled = true;
        sourceSettled?.();
      });
    }
    // After a settled source step, `pending` is the native result itself: the folder holds a
    // newer save that native authoring owns. Delivering again cannot settle it.
    const sourceSuperseded = sourceStepSettled && delivery.sourceSynchronization.kind === "pending";
    if (
      settlePendingSource &&
      !sourceSuperseded &&
      delivery.sourceSynchronization.kind === "pending"
    ) {
      throw new TypeError("recovered accepted source synchronization remained pending");
    }
    const diagnostics = [
      ...(delivery.sourceSynchronization.kind === "held"
        ? delivery.sourceSynchronization.diagnostics
        : []),
      ...(delivery.application.kind === "held" ? delivery.application.diagnostics : []),
      ...(delivery.servedPromotion.kind === "held" ? delivery.servedPromotion.diagnostics : []),
    ];
    return Object.freeze({
      delivery,
      diagnostics: Object.freeze(diagnostics),
      sourceSuperseded,
    });
  } catch (error) {
    const failure =
      isProjectDiagnosticError(error) && error.code === "KST_SOURCE_SYNC_NOT_APPLICABLE"
        ? error
        : sessionStateFailure(path, `accepted delivery held: ${errorDetail(error)}`, error);
    const diagnostic = Object.freeze({
      code: failure.code,
      fault: failure.fault,
      message: failure.message,
      repair: failure.repair,
    });
    return Object.freeze({
      delivery: ownFinalAuthoringDeliveryV1(
        accepted,
        {
          sourceSynchronization: {
            kind: "held",
            acceptedHead: accepted.head,
            diagnostics: [diagnostic],
          },
          application: { kind: "none" },
          servedPromotion: { kind: "none" },
        },
        historySourced,
      ),
      diagnostics: Object.freeze([diagnostic]),
      sourceSuperseded: false,
    });
  }
}

function composeRuntime(
  configuration: KarstConfiguration,
  history: NativeAcceptedProjectHistory,
  authorities: FinalProjectSessionAuthoritySet,
  shapeRenames?: ProjectShapeRenameAssessmentV1,
  acceptedEntities?: ProjectAcceptedEntitiesReadV1,
): FinalProjectAuthoringRuntime {
  const baseHost = createProjectAuthoringHostV2({
    ...authorities.host,
    session: createProjectAuthoringSessionFifo(),
    history,
  });
  const gate = createProjectAuthoringMutationGateV1(
    Object.freeze({
      ...baseHost,
      // Below the gate, so an agent's edit, an editor's save and a restore all pass it.
      authoring: refuseUndeclaredAccessRolesV1({
        host: baseHost,
        declaredRoles: authRolesForConfiguration(configuration),
        ...(acceptedEntities === undefined ? {} : { acceptedEntities }),
      }),
    }),
    authorities.beforeCommit === undefined ? {} : { beforeCommit: authorities.beforeCommit },
  );
  const host = gate.host;
  // An accepted delivery publishes from the serving dependency state; a dependency change waits
  // for it.
  const delivery = authorities.invocation.delivery;
  const engine = createFinalAuthoringInvocationEngineV1({
    ...authorities.invocation,
    delivery: Object.freeze({
      deliver: (...args: Parameters<typeof delivery.deliver>) =>
        gate.shared(() => delivery.deliver(...args)),
    }),
    host:
      shapeRenames === undefined
        ? host
        : Object.freeze({
            ...host,
            authoring: refuseUnansweredShapeRenamesV1({
              host,
              shapeRenames,
              ways: ["separate-saves"],
            }),
          }),
    history,
  });
  return Object.freeze({
    host,
    engine,
    derivationContext: authorities.invocation.derivationContext,
    exclusive: gate.exclusive,
    shared: gate.shared,
    joined: gate.joined,
  });
}

/**
 * Runs the warm list for a session that reached authoring-ready and publishes warm-ready when it
 * settles. Never rejects; close aborts `signal` and then awaits it.
 */
function warmWork(
  configuration: KarstConfiguration,
  dependencies: Readonly<{
    agentComposition?: ProjectAgentCompositionMaterial;
    warmProgramStyles?: (pace: () => Promise<void>) => Promise<boolean>;
  }>,
  runtime: FinalProjectAuthoringRuntime,
  readiness: ReturnType<typeof createProjectReadinessV1>,
  signal: AbortSignal,
): Promise<void> {
  const { agentComposition, warmProgramStyles } = dependencies;
  return runWarmWorkV1(
    warmUpForConfiguration(configuration),
    projectWarmItemsV1({
      host: runtime.host,
      ...(agentComposition === undefined ? {} : { agentComposition }),
      ...(warmProgramStyles === undefined ? {} : { programStyleCompiler: warmProgramStyles }),
      addWork: readiness.add,
    }),
    signal,
    () => serviceIdle.quiet(0),
  ).then(readiness.warmReady);
}

function createFinalRuntimeClose(
  runtime: FinalProjectAuthoringRuntime,
  authorities: FinalProjectSessionAuthoritySet,
  history: NativeAcceptedProjectHistory,
): () => Promise<void> {
  let engineClosed = false;
  let authoritiesClosed = false;
  let historyClosed = false;
  let snapshotFlushed = false;
  return async () => {
    const failures: unknown[] = [];
    if (!snapshotFlushed) {
      // Disposable: a failed flush only means the next start rebuilds.
      snapshotFlushed = true;
      await runtime.host.flushAnalysisSnapshot().catch(() => undefined);
    }
    if (!engineClosed) {
      try {
        await runtime.engine.dispose?.();
        engineClosed = true;
      } catch (error) {
        failures.push(error);
      }
    }
    if (!authoritiesClosed) {
      try {
        await authorities.close();
        authoritiesClosed = true;
      } catch (error) {
        failures.push(error);
      }
    }
    if (!historyClosed) {
      try {
        await history.close();
        historyClosed = true;
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(failures, "final authoring runtime cleanup failed");
    }
  };
}

class ProjectSessionReadyState implements ReadyProjectSessionState {
  readonly kind = "ready" as const;
  private closed = false;
  private closing = false;
  private tail: Promise<void> = Promise.resolve();
  private closePromise: Promise<void> | undefined;
  private servingPromise: Promise<void> | undefined;
  /** The serving operation the first attempt was given; a held start's repair serves with it. */
  private servingOperation: (() => Promise<void>) | undefined;

  constructor(
    readonly layout: ProjectSessionLayout,
    readonly identity: ProjectSessionIdentity,
    readonly acceptedHistory: NativeAcceptedProjectHistory,
    readonly opening: FinalProjectOpeningOutcome | null,
    private readonly runtime: FinalProjectAuthoringRuntime,
    readonly readiness: ProjectReadinessV1,
    /** `sourceSettled` runs once accepted source synchronization settles, before publication. */
    private readonly prepareServing: (sourceSettled?: () => void) => Promise<void>,
    private readonly servingReady: () => void,
    private readonly servingHeld: (error: unknown) => void,
    private readonly beginAuthoring: () => void,
    private readonly firstEditSubmitted: () => void,
    private readonly firstEditCompleted: () => void,
    private readonly beginClose: () => void,
    private readonly closeRuntime: () => Promise<void>,
    private readonly releaseWriter: () => Promise<void> = async () => undefined,
    /**
     * The exact accepted revision was already delivered before this restart, so
     * reopening its retained promotion does not depend on authoring recovery.
     */
    private readonly deliveredBeforeRecovery = false,
    /** Starts authoring recovery; idempotent. */
    private readonly recoveryMayStart: () => void = () => undefined,
    /** The fan-out this session's accepted history reports progress to. */
    private readonly progress: AcceptedProgressFanout,
    private readonly startupConfigurationAdmission = false,
    /** Exact history context, shared with deferred authoring recovery. */
    private readonly validateServingContext?: () => Promise<ResolvedDerivationContextV1>,
    /** `startWarmWork`: a fresh opening's warm list waits for the session's owner. */
    private readonly startWarmWork: () => void = () => undefined,
  ) {
    bindProjectSessionReadinessV1(this, {
      readiness,
      runtimeForComposition: () => this.runtimeForComposition(),
      establishServing: (operation, launch) => this.establishServing(operation, launch),
      afterAuthoring: (operation, repairing) => this.afterAuthoring(operation, repairing),
      firstEditSubmitted: () => this.firstEditSubmitted(),
      firstEditCompleted: () => this.firstEditCompleted(),
      startWarmWork: () => this.startWarmWork(),
    });
  }

  acceptedSnapshot(): ProjectSnapshotV3 {
    const accepted = this.acceptedHistory.accepted();
    if (accepted === null) {
      throw sessionStateFailure(
        this.layout.acceptedHistoryDirectory,
        "ready final history has no accepted snapshot",
      );
    }
    return snapshotOf(accepted);
  }

  observeAcceptedProgress(listener: AcceptedProgressListener): () => void {
    return this.progress.subscribe(listener);
  }

  runtimeForComposition(): FinalProjectAuthoringRuntime {
    return this.runtime;
  }

  establishServing(operation: () => Promise<void>, launch?: ProjectServingLaunchV1): Promise<void> {
    // A retained promotion that cannot be reopened holds serving with its coded
    // diagnostic, as a failed delivery does after an edit. The project still
    // opens and authoring proceeds, so a later edit can deliver a successor.
    const reopened = async (): Promise<boolean> => {
      try {
        await operation();
        return true;
      } catch (error) {
        this.servingHeld(error);
        this.beginAuthoring();
        return false;
      }
    };
    // Serving that does not await recovery keeps it off this thread until the open has bound its
    // late ports, so the first delivery arrives sooner. Any other serving awaits recovery, so
    // holding it back would deadlock.
    const servesBeforeRecovery = this.validateServingContext !== undefined;
    this.servingOperation ??= operation;
    this.servingPromise ??= (async () => {
      if (!servesBeforeRecovery) launch?.onServingStart(this.recoveryMayStart);
      if (this.validateServingContext !== undefined) {
        try {
          await this.validateServingContext();
        } catch (error) {
          this.servingHeld(error);
          this.beginAuthoring();
          return;
        }
      }
      if (this.startupConfigurationAdmission) {
        try {
          await this.prepareServing();
        } catch (error) {
          this.servingHeld(error);
          this.beginAuthoring();
          return;
        }
        if (!(await reopened())) return;
        this.beginAuthoring();
        this.servingReady();
        return;
      }
      if (this.opening === null && this.deliveredBeforeRecovery) {
        // Serve the retained promotion while authoring recovery runs. Recovered
        // source synchronization still settles before authoring begins; the
        // re-verification of the already served publication does not hold it.
        let retainedReopened = true;
        try {
          await operation();
        } catch {
          // The retained promotion cannot be reopened as it is, for example
          // because its publication was lost. The ordinary restart below
          // rebuilds the accepted publication first and reports its own result.
          retainedReopened = false;
        } finally {
          // Native delivery still needs host recovery before preparation. History delivery
          // may launch its host during preparation, after this retained attempt was empty.
          if (this.validateServingContext === undefined) this.recoveryMayStart();
        }
        if (retainedReopened) {
          try {
            await this.prepareServing(() => this.beginAuthoring());
          } catch (error) {
            this.beginAuthoring();
            this.servingHeld(error);
            return;
          }
          this.beginAuthoring();
          this.servingReady();
          return;
        }
      }
      if (this.opening === null) {
        let preparationError: unknown;
        try {
          await this.prepareServing();
        } catch (error) {
          preparationError = error;
        }
        if (!(await reopened())) return;
        this.beginAuthoring();
        if (preparationError !== undefined) {
          // A recovered prior promotion remains usable while exact accepted
          // delivery stays pending. Retain that delivery hold after reopen.
          this.servingHeld(preparationError);
          return;
        }
        this.servingReady();
        return;
      }
      if (!(await reopened())) return;
      this.beginAuthoring();
      try {
        await this.prepareServing();
        this.servingReady();
      } catch (error) {
        // A recovered prior promotion remains usable while the newer accepted
        // delivery stays pending. Retain the hold without undoing that reopen.
        this.servingHeld(error);
      }
    })().finally(() => {
      if (!servesBeforeRecovery) return;
      if (launch === undefined) this.recoveryMayStart();
      else void launch.portsWired.then(this.recoveryMayStart);
    });
    return this.servingPromise;
  }

  /**
   * A held start's repair is committed and recovered: serve the new head once more, as the
   * first attempt's startup-admission branch does, with the operation that attempt was given,
   * then `lift` serving-ready. A failure holds serving with its own rows (`held`). Without a
   * first attempt there is nothing to repeat: that attempt, when it comes, serves the new head.
   */
  async serveAfterRepair(lift: () => void, held: (error: unknown) => void): Promise<void> {
    const first = this.servingPromise;
    const operation = this.servingOperation;
    if (first === undefined || operation === undefined) return;
    await first;
    // A first attempt that started after the lift served the new head itself.
    if (this.readiness.observe().milestones["serving-ready"].state !== "held") return;
    try {
      await this.prepareServing();
      await operation();
    } catch (error) {
      held(error);
      return;
    }
    lift();
  }

  useAuthoring<T>(
    operation: (runtime: FinalProjectAuthoringRuntime) => T | Promise<T>,
  ): Promise<T> {
    if (this.closed || this.closing) {
      return Promise.reject(
        sessionStateFailure(this.layout.sessionDirectory, "project authoring state is closing"),
      );
    }
    this.firstEditSubmitted();
    return this.queueAuthoring(operation, true);
  }

  /**
   * Runs `operation` in the authoring queue once authoring is ready. With `repairing`, an
   * operation whose turn comes while `repairing()` holds runs although authoring is held: a held
   * start's repair candidate, which lifts the hold when it commits.
   */
  afterAuthoring<T>(
    operation: (runtime: FinalProjectAuthoringRuntime) => T | Promise<T>,
    repairing?: () => boolean,
  ): Promise<T> {
    return this.queueAuthoring(operation, false, repairing);
  }

  private queueAuthoring<T>(
    operation: (runtime: FinalProjectAuthoringRuntime) => T | Promise<T>,
    firstEdit: boolean,
    repairing?: () => boolean,
  ): Promise<T> {
    if (this.closed || this.closing) {
      return Promise.reject(
        sessionStateFailure(this.layout.sessionDirectory, "project authoring state is closing"),
      );
    }
    const run = this.tail.then(async () => {
      if (this.closed || this.closing) {
        throw sessionStateFailure(
          this.layout.sessionDirectory,
          "project authoring state is closing",
        );
      }
      try {
        if (repairing?.() !== true) await this.readiness.authoringReady;
        return await operation(this.runtime);
      } catch (error) {
        // A user-fault shape refusal (KST_FIELD_TYPE_CHANGE_UNSUPPORTED, KST_ENTITY_NAME_CASE_CHANGE, KST_SHAPE_ROW_RULE_INVALID) answers the authoring
        // request, such as a restore, and keeps its code and repair; system faults stay wrapped.
        if (isUserShapeRefusal(error)) throw error;
        throw sessionBoundaryFailure(
          this.layout.sessionDirectory,
          "final authoring operation failed",
          error,
        );
      } finally {
        if (firstEdit) this.firstEditCompleted();
      }
    });
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  close(): Promise<void> {
    if (this.closePromise !== undefined) return this.closePromise;
    if (this.closed) return Promise.resolve();
    if (!this.closing) {
      this.closing = true;
      this.beginClose();
    }
    const attempt = (async () => {
      await this.tail;
      try {
        await this.closeRuntime();
        await this.releaseWriter();
        this.closed = true;
      } catch (error) {
        throw sessionBoundaryFailure(
          this.layout.sessionDirectory,
          "final authoring close failed",
          error,
        );
      }
    })();
    this.closePromise = attempt.catch((error: unknown) => {
      this.closePromise = undefined;
      throw error;
    });
    return this.closePromise;
  }
}

class ProjectNeedsBootstrapState implements NeedsProjectBootstrapState {
  readonly kind = "needs-bootstrap" as const;
  private closed = false;

  constructor(
    readonly layout: ProjectSessionLayout,
    private readonly releaseWriter: () => Promise<void> = async () => undefined,
  ) {}

  async close(): Promise<void> {
    if (this.closed) return;
    await this.releaseWriter();
    this.closed = true;
  }
}

/** The service's accepted history as the session opening receives it. */
export interface ServiceHistory {
  /** The browser profile's locked OPFS pool; undefined under Node SQLite. */
  readonly database: LockedBrowserAcceptedHistoryDatabase | undefined;
  /** Late-bound progress listeners of the history opened here, or created by the fresh opening. */
  readonly progress: AcceptedProgressFanout;
  /** Undefined when the root holds no history yet: the fresh opening creates it. */
  readonly recovered:
    | {
        readonly history: NativeAcceptedProjectHistory;
        readonly identity: ProjectSessionIdentity;
        readonly accepted: FinalAcceptedProjectRevisionV3 | null;
      }
    | undefined;
}

/** Closes `history` after a refusal, then rethrows the refusal (beside a failed close). */
async function closeAfterRefusal(
  layout: ProjectSessionLayout,
  history: NativeAcceptedProjectHistory,
  error: unknown,
  phase = "accepted history source-mode refusal",
): Promise<never> {
  try {
    await history.close();
  } catch (closeError) {
    throw sessionBoundaryFailure(
      layout.acceptedHistoryDirectory,
      phase,
      new AggregateError([error, closeError], `${phase} and close both failed`, { cause: error }),
    );
  }
  throw error;
}

/**
 * Opens and recovers the selected history under the caller's lease: the browser pool first, then
 * the root's existence and format, the SQLite open, the recorded source-mode check and one
 * `recover`. A root without history answers `recovered: undefined`. A refusal closes the history
 * it opened and releases the pool.
 */
async function openServiceHistory(
  project: ValidatedProjectRoot,
  dependencies: Pick<ProjectSessionCompositionDependencies, "browserHistoryDatabase">,
): Promise<ServiceHistory> {
  const layout = layoutFor(project);
  const progress = createAcceptedProgressFanout();
  const database = await dependencies.browserHistoryDatabase?.(layout.acceptedHistoryDirectory);
  try {
    const physicalHistoryRootExists = existsSync(layout.acceptedHistoryDirectory);
    const browserHistoryExists =
      database?.hasFile(join(layout.acceptedHistoryDirectory, "history.sqlite")) ?? false;
    // Logical pool files survive outside the guest filesystem. A journal without its main
    // database is retained history, never an empty root eligible for a new opening.
    if (!browserHistoryExists && database?.hasFiles()) {
      throw projectHistoryLocationNotEmpty(layout.acceptedHistoryDirectory, {
        reason: "journal-without-database",
      });
    }
    const historyRootExists = physicalHistoryRootExists || browserHistoryExists;
    const historyRootEmpty =
      physicalHistoryRootExists &&
      !browserHistoryExists &&
      readdirSync(layout.acceptedHistoryDirectory).length === 0;
    if (!historyRootExists || historyRootEmpty) {
      // No history records a mode yet; refuse before one is created.
      requireProjectSourceMode(project, undefined);
      return Object.freeze({ database, progress, recovered: undefined });
    }

    const format = probeSelectedAcceptedHistoryFormat(layout.acceptedHistoryDirectory, database);
    if (!format.ok) throw projectHistoryLocationNotEmpty(layout.acceptedHistoryDirectory, format);
    let opened: ReturnType<typeof openFileAcceptedProjectHistory>;
    try {
      opened = openFileAcceptedProjectHistory(layout.acceptedHistoryDirectory, {
        ...(database === undefined ? {} : { database }),
        observeProgress: (event) => {
          observeAcceptedHistoryMilestone(project, event);
          progress.emit(event);
        },
      });
    } catch (error) {
      throw sessionStateFailure(
        layout.acceptedHistoryDirectory,
        `selected SQLite accepted history open failed: ${errorDetail(error)}`,
        error,
      );
    }
    const history = opened.history;
    try {
      requireRecordedSourceMode(project, history);
    } catch (error) {
      await closeAfterRefusal(layout, history, error);
    }
    let recovered: Awaited<ReturnType<typeof history.recover>>;
    try {
      recovered = await history.recover();
    } catch (error) {
      let failure = error;
      try {
        await history.close();
      } catch (closeError) {
        failure = new AggregateError(
          [failure, closeError],
          "accepted history recovery and close both failed",
          { cause: failure },
        );
      }
      throw sessionBoundaryFailure(
        layout.acceptedHistoryDirectory,
        "accepted history recovery failed",
        failure,
      );
    }
    if (recovered.kind === "held") {
      let failure: unknown = sessionStateFailure(
        layout.acceptedHistoryDirectory,
        `accepted history is held: ${recovered.diagnostics.map((row) => row.code).join(",")}`,
        recovered,
      );
      try {
        await history.close();
      } catch (closeError) {
        failure = sessionStateFailure(
          layout.acceptedHistoryDirectory,
          "accepted history is held and close failed",
          new AggregateError([failure, closeError], "accepted history hold and close both failed", {
            cause: failure,
          }),
        );
      }
      throw failure;
    }
    let identity: ProjectSessionIdentity;
    try {
      identity = identityOf(opened.identity);
    } catch (error) {
      return closeAfterRefusal(layout, history, error, "accepted history identity refusal");
    }
    // The stray-folder refusal runs after recovery because its message depends
    // on whether the recorded history is empty, which only recovery reveals.
    try {
      requireNoSourceFolders(project, history.nativeFilesystem, recovered.accepted === null);
    } catch (error) {
      await closeAfterRefusal(layout, history, error);
    }
    return Object.freeze({
      database,
      progress,
      recovered: Object.freeze({ history, identity, accepted: recovered.accepted }),
    });
  } catch (error) {
    try {
      await database?.releaseWriter();
    } catch (releaseError) {
      throw new AggregateError(
        [error, releaseError],
        "accepted history open and browser pool release both failed",
        { cause: error },
      );
    }
    throw error;
  }
}

/**
 * The service's accepted history, opened and recovered once per start before its dependency
 * install (`openProjectServiceHistory`). The start loads the head's material from it and installs
 * its dependency files, then the session opening takes it instead of opening its own: a restart
 * runs one SQLite open, one `recover` and one full head load (the session's loads of the head take
 * the history's retained material), under the caller's mutation lease from this open through the
 * service open.
 */
export interface OpenedProjectServiceHistory {
  /**
   * The recovered head's dependency files, from its full material load, with the content ids of
   * the loaded source tree's leaves; null without a history, a head, or dependency files in it. A
   * held load throws `AcceptedProjectHistoryRecoveryError` with its diagnostics (KST_HISTORY_INTEGRITY_FAILED naming a
   * missing artifact, for one).
   */
  loadHeadDependencyFiles(): Promise<IdentifiedDependencyFilesV1 | null>;
  /**
   * The history's dependency derivations (`historyDependencyDerivations`), one store per start;
   * undefined without a history yet.
   */
  dependencyDerivations(): DependencyDerivationStore | undefined;
  /** @internal The session opening takes ownership once; later calls answer undefined. */
  take(): ServiceHistory | undefined;
  /**
   * Closes the history, then releases the browser pool, unless a session opening took them. A
   * failed history close rejects with its error and keeps the pool held.
   */
  close(): Promise<void>;
}

/**
 * The caller holds the project's mutation lease from this call through the service open. Every
 * history refusal of the start is here, before its dependency install; a full storage quota is
 * KST_BROWSER_STORAGE_QUOTA_EXCEEDED, as in the session opening.
 */
export async function openProjectServiceHistory(
  project: ValidatedProjectRoot,
  options: Readonly<{ browserProfile?: BrowserRuntimeProfile }> = {},
): Promise<OpenedProjectServiceHistory> {
  let held: ServiceHistory | undefined;
  try {
    held = await openServiceHistory(
      project,
      options.browserProfile === undefined
        ? {}
        : {
            browserHistoryDatabase: browserServiceHistoryDatabase(project, options.browserProfile),
          },
    );
  } catch (error) {
    throw openingStorageQuotaRefusal(error) ?? error;
  }
  let derivations: DependencyDerivationStore | undefined;
  return Object.freeze({
    async loadHeadDependencyFiles() {
      if (held === undefined) throw new TypeError("accepted history was handed over or closed");
      const recovered = held.recovered;
      if (recovered === undefined || recovered.accepted === null) return null;
      const loaded = await recovered.history.loadAcceptedRevision(recovered.accepted);
      if (loaded.kind === "held") throw new AcceptedProjectHistoryRecoveryError(loaded.diagnostics);
      const files = loaded.material.source.dependencies;
      if (files === undefined) return null;
      // The load built the tree from these bytes; its leaves name their ids. A tree no longer
      // retained leaves the ids to the caller's hash.
      const contentIds =
        recovered.history.retainedDependencyContentIds(recovered.accepted.sourceManifestId) ??
        new Map<string, ProjectSourceContentId>();
      return Object.freeze({ files, contentIds });
    },
    dependencyDerivations() {
      if (held === undefined) throw new TypeError("accepted history was handed over or closed");
      const history = held.recovered?.history;
      if (history === undefined) return undefined;
      return (derivations ??= historyDependencyDerivations(history));
    },
    take() {
      const taken = held;
      held = undefined;
      return taken;
    },
    async close() {
      const owned = held;
      held = undefined;
      if (owned === undefined) return;
      // A failed history close keeps the browser pool held, as it keeps the lease: the history
      // is not proven closed. The pool is released only after a clean close, so a release error
      // never hides a close error.
      await owned.recovered?.history.close();
      await owned.database?.releaseWriter();
    },
  });
}

/**
 * The browser profile's history pool, locked for the service. An empty pool is seeded with the
 * opening's admitted history (`readOpeningHistory`), whose lineage the import checks.
 */
export function browserServiceHistoryDatabase(
  project: ValidatedProjectRoot,
  browserProfile: BrowserRuntimeProfile,
): (historyRoot: string) => Promise<LockedBrowserAcceptedHistoryDatabase> {
  return async (historyRoot) => {
    // The lineage the imported seed must carry, from the same read.
    let seeded: OpeningHistory["lineage"] | undefined;
    return (await import("@karst/os/browser-sqlite")).initializeBrowserAcceptedHistoryDatabase(
      browserProfile,
      historyRoot,
      {
        initialHistory: async () => {
          const seed = await readOpeningHistory(project, browserProfile, historyRoot);
          seeded = seed?.lineage;
          return seed?.bytes;
        },
        verifyInitialHistory: (connection) => requireOpeningHistoryLineage(connection, seeded!),
      },
    );
  };
}

class ProjectSessionStateOpening implements ProjectSessionResourceOpening<ProjectSessionState> {
  private state: ProjectSessionState | undefined;
  private rollbackPromise: Promise<void> | undefined;
  private acquisitionRollback: (() => Promise<void>) | undefined;
  private database: LockedBrowserAcceptedHistoryDatabase | undefined;
  /** Late-bound progress listeners for the history this opening opens or creates. */
  private progress: AcceptedProgressFanout = createAcceptedProgressFanout();

  constructor(
    private readonly project: ValidatedProjectRoot,
    private readonly lease: ProjectMutationLease,
    private readonly dependencies: ProjectSessionCompositionDependencies,
  ) {}

  async open(): Promise<ProjectSessionState> {
    if (this.state !== undefined) return this.state;
    try {
      const state = await this.openState();
      this.state = state;
      this.acquisitionRollback = undefined;
      return state;
    } catch (caught) {
      const error = openingStorageQuotaRefusal(caught) ?? caught;
      try {
        await this.rollbackAcquisition();
        await this.database?.releaseWriter();
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "final authoring open and rollback both failed",
          { cause: error },
        );
      }
      throw error;
    }
  }

  private async rollbackAcquisition(): Promise<void> {
    const rollback = this.acquisitionRollback;
    this.acquisitionRollback = undefined;
    if (rollback !== undefined) await rollback();
  }

  private async openState(): Promise<ProjectSessionState> {
    const layout = layoutFor(this.project);
    let opened: ServiceHistory;
    if (this.dependencies.openedHistory === undefined) {
      opened = await openServiceHistory(this.project, this.dependencies);
    } else {
      const taken = this.dependencies.openedHistory.take();
      // A second open here would read the wrong store under the browser runtime's locked pool.
      if (taken === undefined)
        throw new TypeError("the start's accepted history was already taken or closed");
      opened = taken;
    }
    this.database = opened.database;
    this.progress = opened.progress;
    if (opened.recovered === undefined) return this.openFresh(layout);
    const { history, identity, accepted } = opened.recovered;
    if (accepted === null) {
      return this.openFresh(layout, { history, identity });
    }
    if (this.dependencies.onHistoryRecovered !== undefined) {
      try {
        await this.dependencies.onHistoryRecovered(history);
      } catch (error) {
        let failure = error;
        try {
          await history.close();
        } catch (closeError) {
          failure = new AggregateError(
            [failure, closeError],
            "recovered history publication and history close both failed",
            { cause: failure },
          );
        }
        throw failure;
      }
    }
    return this.openRecovered(layout, history, identity, accepted);
  }

  private async openFresh(
    layout: ProjectSessionLayout,
    existing?: {
      readonly history: NativeAcceptedProjectHistory;
      readonly identity: ProjectSessionIdentity;
    },
  ): Promise<ProjectSessionState> {
    // A history-sourced project opens the files its
    // opening file carries; without the file, empty history refuses.
    let openingFile: ProjectOpening | undefined;
    // A folder opened without history (a copied folder, a reopened eject): its records file goes
    // into the fresh store before the first parse.
    let recordRows: Awaited<ReturnType<typeof readTreeCatalogRecordRowsV1>> = [];
    try {
      if (!nativeFilesystemForConfiguration(this.project.configuration))
        openingFile = await readProjectOpening(this.project);
      else recordRows = await readTreeCatalogRecordRowsV1(this.project.root);
    } catch (error) {
      await existing?.history.close();
      throw error;
    }
    const createFreshOpening = this.dependencies.createFreshOpening;
    if (createFreshOpening === undefined) {
      await existing?.history.close();
      return new ProjectNeedsBootstrapState(
        layout,
        () => this.database?.releaseWriter() ?? Promise.resolve(),
      );
    }
    let acquisition: ReturnType<
      NonNullable<ProjectSessionCompositionDependencies["createFreshOpening"]>
    >;
    try {
      acquisition = createFreshOpening({
        project: this.project,
        lease: this.lease,
        ...(existing === undefined ? {} : { historyIdentity: existing.identity }),
        ...(openingFile === undefined ? {} : { opening: openingFile }),
      });
    } catch (error) {
      await existing?.history.close();
      throw error;
    }
    this.acquisitionRollback = acquisition.rollback;
    let fresh: FreshFinalProjectSessionOpening;
    try {
      fresh = await acquisition.open();
    } catch (error) {
      await existing?.history.close();
      throw sessionBoundaryFailure(
        layout.sessionDirectory,
        "fresh final authoring authority acquisition failed",
        error,
      );
    }
    this.acquisitionRollback = undefined;
    let ownedHistory: NativeAcceptedProjectHistory | undefined = existing?.history;
    let runtime: FinalProjectAuthoringRuntime | undefined;
    try {
      const identity = identityOf(fresh.identity);
      if (existing !== undefined && !sameIdentity(existing.identity, identity)) {
        throw sessionStateFailure(
          layout.acceptedHistoryDirectory,
          "fresh authority identity disagrees with initialized final history",
        );
      }
      const history =
        existing?.history ??
        createFileAcceptedProjectHistory(
          layout.acceptedHistoryDirectory,
          {
            sessionId: identity.sessionId,
            walEpoch: identity.walEpoch,
            mode: fresh.historyMode,
            nativeFilesystem: nativeFilesystemForConfiguration(this.project.configuration),
          },
          {
            ...(this.database === undefined ? {} : { database: this.database }),
            observeProgress: (event) => {
              observeAcceptedHistoryMilestone(this.project, event);
              this.progress.emit(event);
            },
          },
        ).history;
      ownedHistory = history;
      if (recordRows.length > 0) await history.writeCatalogRecords(recordRows);
      // One write when the history is created, so the next start reads no lockfile.
      if (existing === undefined && fresh.dependencyDerivation !== undefined)
        await history
          .writeDependencyDerivation(
            fresh.dependencyDerivation.identity,
            fresh.dependencyDerivation.bytes,
          )
          .catch(() => undefined);
      runtime = composeRuntime(
        this.project.configuration,
        history,
        fresh.authorities,
        this.dependencies.shapeRenames,
        this.dependencies.acceptedEntities,
      );
      await fresh.authorities.bindRuntime({
        ...runtime,
        acceptedHistory: history,
      });
      const assessed = await runtime.host.authoring.assess(
        fresh.opening,
        new AbortController().signal,
      );
      if (assessed.kind !== "ready") {
        throw openingAttemptFailure(layout.sessionDirectory, assessed);
      }
      const committed = await runtime.host.authoring.commit(
        assessed.candidate,
        undefined,
        new AbortController().signal,
        "opening",
      );
      if (committed.kind !== "accepted" && committed.kind !== "held-after-commit") {
        throw openingAttemptFailure(layout.sessionDirectory, committed);
      }
      const acceptedCommit = committed.kind === "accepted" ? committed : committed.accepted;
      const accepted = acceptedCommit.accepted;
      // The opening is stored, so its file goes. A refused COMMIT threw above and keeps it, so
      // the next open retries from the same starter. A removal failure is a warning: the history
      // is non-empty, so the leftover file is ignored on the next open.
      if (openingFile !== undefined) {
        try {
          await removeProjectOpening(this.project);
        } catch (error) {
          process.emitWarning(error instanceof Error ? error : String(error));
        }
      }
      if (
        accepted.head.seq !== 0 ||
        accepted.head.sessionId !== identity.sessionId ||
        accepted.head.walEpoch !== identity.walEpoch
      ) {
        throw new TypeError("final project opening did not create sequence-zero history");
      }
      const snapshot = snapshotOf(accepted);
      const context = await fresh.authorities.invocation.derivationContext(snapshot);
      if (context.id !== snapshot.derivationContextId) {
        throw new TypeError("opening derivation context differs from accepted history");
      }
      const selected = runtime.host.acceptedSnapshot();
      if (selected === null || !sameSnapshot(selected, snapshot)) {
        throw new TypeError("final host opening did not retain the exact accepted context");
      }
      const trailingDiagnostics =
        committed.kind === "held-after-commit" ? committed.diagnostics : [];
      const settlement = await settleAcceptedDelivery(
        accepted,
        fresh.authorities.invocation.delivery,
        layout.sessionDirectory,
        history.nativeFilesystem === false,
      );
      const opening = Object.freeze({
        accepted,
        delivery: settlement.delivery,
        diagnostics: Object.freeze([...trailingDiagnostics, ...settlement.diagnostics]),
      });
      const readiness = createProjectReadinessV1();
      const openingWork = [assessed.work, committed.work];
      readiness.add({
        acceptedCurrentRows: 1,
        pendingDeliveryStates: history.deliveryStatus().kind === "pending" ? 1 : 0,
        authoringAttempts: 1,
        ...projectReadinessPreparationWorkV1(...openingWork),
      });
      readiness.ready("accepted-ready");
      const nativeReadiness = await projectSessionAuthorityReadinessV1(
        fresh.authorities,
      )?.authoringReady();
      if (nativeReadiness !== undefined) readiness.add(nativeReadiness.work);
      const warmAbort = new AbortController();
      let warm: Promise<void> | undefined;
      const authoringHeld = nativeReadiness?.kind === "held";
      if (authoringHeld) {
        readiness.held("authoring-ready", nativeReadiness);
      } else {
        readiness.add({ authoringCompletions: 1 });
        readiness.ready("authoring-ready");
      }
      // The session's owner starts the warm list once it reported its start.
      const warmRuntime = runtime;
      const startWarm = (): void => {
        if (authoringHeld || warm !== undefined || warmAbort.signal.aborted) return;
        warm = warmWork(
          this.project.configuration,
          this.dependencies,
          warmRuntime,
          readiness,
          warmAbort.signal,
        );
      };
      const closeFreshRuntime = createFinalRuntimeClose(runtime, fresh.authorities, history);
      return new ProjectSessionReadyState(
        layout,
        identity,
        history,
        opening,
        runtime,
        readiness.readiness,
        async () => {
          readiness.add({ servingAttempts: 1 });
          if (
            settlement.delivery.application.kind !== "active" ||
            settlement.delivery.servedPromotion.kind !== "served"
          ) {
            throw sessionStateFailure(
              layout.sessionDirectory,
              "exact accepted serving activation is held",
              settlement,
            );
          }
        },
        () => {
          readiness.add({ servingCompletions: 1 });
          readiness.ready("serving-ready");
        },
        (error) => readiness.held("serving-ready", error),
        () => undefined,
        readiness.firstEditSubmitted,
        readiness.firstEditCompleted,
        () => {
          warmAbort.abort(
            sessionStateFailure(
              layout.sessionDirectory,
              "warm work was cancelled by session close",
            ),
          );
        },
        async () => {
          await warm;
          await closeFreshRuntime();
        },
        () => this.database?.releaseWriter() ?? Promise.resolve(),
        false,
        () => undefined,
        this.progress,
        false,
        undefined,
        startWarm,
      );
    } catch (error) {
      let failure = error;
      try {
        await runtime?.engine.dispose?.();
      } catch (disposeError) {
        failure = new AggregateError(
          [failure, disposeError],
          "fresh final project opening and authoring engine disposal both failed",
          { cause: failure },
        );
      }
      try {
        await fresh.authorities.close();
      } catch (closeError) {
        failure = new AggregateError(
          [failure, closeError],
          "fresh final project opening and authority close both failed",
          { cause: failure },
        );
      }
      try {
        await ownedHistory?.close();
      } catch (closeError) {
        failure = new AggregateError(
          [failure, closeError],
          "fresh final project opening and history close both failed",
          { cause: failure },
        );
      }
      throw sessionBoundaryFailure(
        layout.sessionDirectory,
        "fresh final project opening failed",
        failure,
      );
    }
  }

  private async openRecovered(
    layout: ProjectSessionLayout,
    history: NativeAcceptedProjectHistory,
    identity: ProjectSessionIdentity,
    accepted: NonNullable<ReturnType<NativeAcceptedProjectHistory["accepted"]>>,
  ): Promise<ProjectSessionState> {
    let snapshot = snapshotOf(accepted);
    let startupAccepted = accepted;
    let acquisition: ReturnType<
      ProjectSessionCompositionDependencies["createRecoveryAuthoritiesOpening"]
    >;
    try {
      acquisition = this.dependencies.createRecoveryAuthoritiesOpening({
        project: this.project,
        lease: this.lease,
        identity,
        snapshot,
        accepted,
        history,
      });
    } catch (error) {
      await history.close();
      throw error;
    }
    this.acquisitionRollback = acquisition.rollback;
    let authorities: FinalProjectSessionAuthoritySet;
    try {
      authorities = await acquisition.open();
    } catch (error) {
      await history.close();
      throw sessionBoundaryFailure(
        layout.sessionDirectory,
        "final recovery authority acquisition failed",
        error,
      );
    }
    this.acquisitionRollback = undefined;
    let runtime: FinalProjectAuthoringRuntime | undefined;
    try {
      runtime = composeRuntime(
        this.project.configuration,
        history,
        authorities,
        this.dependencies.shapeRenames,
        this.dependencies.acceptedEntities,
      );
      await authorities.bindRuntime({
        ...runtime,
        acceptedHistory: history,
      });
      const readiness = createProjectReadinessV1();
      const deliveryState = history.deliveryStatus();
      const authorityReadiness = projectSessionAuthorityReadinessV1(authorities);
      readiness.add({
        acceptedCurrentRows: 1,
        pendingDeliveryStates: deliveryState.kind === "pending" ? 1 : 0,
      });
      readiness.ready("accepted-ready");

      const recoveryAbort = new AbortController();
      const servingBeforeRecovery =
        history.nativeFilesystem === false &&
        sameAdmissionConfigurationV1(
          accepted.admissionConfiguration,
          admissionConfigurationForConfiguration(
            this.project.configuration,
            this.dependencies.admissionRuntime,
          ),
        ) &&
        authorities.invocation.admitStartupConfiguration === undefined;
      let recoveryContext: Promise<ResolvedDerivationContextV1> | undefined;
      const validatedRecoveryContext = (): Promise<ResolvedDerivationContextV1> => {
        recoveryContext ??= (async () => {
          if (recoveryAbort.signal.aborted) throw recoveryAbort.signal.reason;
          const context = await abortableRecoveryStep(
            (
              authorities.invocation.recoveryDerivationContext ??
              authorities.invocation.derivationContext
            )(snapshot, recoveryAbort.signal),
            recoveryAbort.signal,
          );
          if (context.id !== snapshot.derivationContextId) {
            throw new TypeError("recovery derivation context differs from accepted history");
          }
          return context;
        })();
        void recoveryContext.catch(() => undefined);
        return recoveryContext;
      };
      let settleHostRecovery!: () => void;
      let refuseHostRecovery!: (error: unknown) => void;
      const hostRecovery = new Promise<void>((resolve, reject) => {
        settleHostRecovery = resolve;
        refuseHostRecovery = reject;
      });
      void hostRecovery.catch(() => undefined);
      // A held start parks instead of rejecting `hostRecovery`: serving settles on the published
      // hold, and after the repair commits the hold is `lifted` and serving awaits recovery again.
      let startHold: { readonly hold: unknown } | "lifted" | undefined;
      let publishHold!: (hold: unknown) => void;
      const holdPublished = new Promise<never>((_resolve, reject) => {
        publishHold = reject;
      });
      void holdPublished.catch(() => undefined);
      const awaitHostRecovery = (): Promise<void> =>
        startHold === undefined
          ? Promise.race([hostRecovery, holdPublished])
          : startHold === "lifted"
            ? hostRecovery
            : Promise.reject(startHold.hold);
      const holdAuthoring = (error: unknown): void => {
        if (startHold === undefined) readiness.held("authoring-ready", error);
        else readiness.replaceHold("authoring-ready", error);
      };
      /** The hold the start parked on, told once the sequence ends (`ended`). */
      let parked: StartupUpgradeHeldV1 | undefined;
      /**
       * Tells the parked hold the start ended, with what holds serving when it did not lift. It
       * awaits nothing, so a lifted start's warm work starts in the same turn.
       */
      const endParked = (): void => {
        const ended = parked?.ended;
        if (ended === undefined) return;
        const state = readiness.readiness.observe().milestones["serving-ready"].state;
        if (state === "ready") ended(undefined);
        else if (state === "held")
          void readiness.readiness.servingReady.then(
            () => ended(undefined),
            (error: unknown) => ended(error),
          );
        else
          ended(
            sessionStateFailure(
              layout.sessionDirectory,
              "a held start ended before serving settled",
            ),
          );
      };
      /** Publishes the hold, then waits for the first repair candidate that commits. */
      const parkUntilRepaired = async (
        held: StartupUpgradeHeldV1,
      ): Promise<FinalAcceptedProjectRevisionV3> => {
        startHold = Object.freeze({ hold: held.hold });
        parked = held;
        readiness.held("authoring-ready", held.hold);
        publishHold(held.hold);
        let repaired: FinalAcceptedProjectRevisionV3;
        try {
          repaired = await held.repaired(recoveryAbort.signal, (hold) => {
            startHold = Object.freeze({ hold });
            readiness.replaceHold("authoring-ready", hold);
            readiness.replaceHold("serving-ready", hold);
          });
        } catch (error) {
          // The loop ended without a repair (a moved head, a close): the hold no longer says how
          // to lift it, so both milestones hold with the failure instead.
          readiness.replaceHold("serving-ready", error);
          throw error;
        }
        startHold = "lifted";
        return repaired;
      };
      let session: ProjectSessionReadyState | undefined;
      let servingAttempted = false;
      const beginServingAttempt = (): void => {
        if (servingAttempted) return;
        servingAttempted = true;
        readiness.add({ servingAttempts: 1 });
      };
      let admitNativeAuthoring!: () => void;
      const nativeAuthoringAdmission = new Promise<void>((resolve) => {
        admitNativeAuthoring = resolve;
      });
      let nativeAuthoringAdmitted = false;
      const beginAuthoring = (): void => {
        if (nativeAuthoringAdmitted) return;
        nativeAuthoringAdmitted = true;
        admitNativeAuthoring();
      };
      const recoverServing = async (sourceSettled?: () => void): Promise<void> => {
        if (servingBeforeRecovery) await validatedRecoveryContext();
        else if (
          authorityReadiness?.recoveryReady !== undefined ||
          authorities.invocation.admitStartupConfiguration !== undefined
        )
          await awaitHostRecovery();
        beginServingAttempt();
        // Historical serving is recovered from its retained selection by the runtime. Do not
        // install latest source or activate latest as an intermediate restart step.
        if ((await history.readViewSelection()).mode === "historical") return;
        const settlement = await settleAcceptedDelivery(
          startupAccepted,
          authorities.invocation.delivery,
          layout.sessionDirectory,
          history.nativeFilesystem === false,
          true,
          sourceSettled,
        );
        // The owner above accepted `not-applicable` only under recorded history sourcing. A save
        // newer than this revision leaves its source to native authoring and does not hold serving.
        if (
          (!finalAuthoringSourceSettledV1(settlement.delivery.sourceSynchronization) &&
            !settlement.sourceSuperseded) ||
          settlement.delivery.application.kind !== "active" ||
          settlement.delivery.servedPromotion.kind !== "served"
        ) {
          throw sessionStateFailure(
            layout.sessionDirectory,
            "exact accepted serving activation is held",
            settlement,
          );
        }
      };
      let releaseRecovery!: () => void;
      const recoveryAfterServing = new Promise<void>((resolve) => {
        releaseRecovery = resolve;
      });
      const authoring = (async () => {
        readiness.add({ authoringAttempts: 1 });
        try {
          if (
            this.dependencies.recoveryAfterServing === true &&
            (servingBeforeRecovery ||
              (deliveryState.kind === "complete" &&
                authorities.invocation.admitStartupConfiguration === undefined))
          ) {
            await abortableRecoveryStep(recoveryAfterServing, recoveryAbort.signal);
          }
          if (authorities.invocation.upgradeBeforeRecovery === true) {
            if (authorities.invocation.admitStartupConfiguration === undefined) {
              throw new TypeError("changed installed authority requires startup admission");
            }
            const admitted = await authorities.invocation.admitStartupConfiguration(
              runtime,
              recoveryAbort.signal,
            );
            startupAccepted = isStartupUpgradeHeld(admitted)
              ? await parkUntilRepaired(admitted)
              : admitted;
            snapshot = snapshotOf(startupAccepted);
          }
          const context = await validatedRecoveryContext();
          if (recoveryAbort.signal.aborted) throw recoveryAbort.signal.reason;
          const recoveryRequest = Object.freeze({
            snapshot,
            derivationContext: context,
            reason: "accepted-facts-missing" as const,
          });
          const recovered = await (this.dependencies.recoverAccepted === undefined
            ? runtime.host.recovery.recoverAccepted(recoveryRequest, recoveryAbort.signal)
            : this.dependencies.recoverAccepted(
                runtime.host,
                recoveryRequest,
                recoveryAbort.signal,
              ));
          readiness.add(projectReadinessPreparationWorkV1(recovered.work));
          // Cooperative recovery may return a cancelled outcome; preserve the coded close reason.
          if (recoveryAbort.signal.aborted) throw recoveryAbort.signal.reason;
          if (recovered.outcome.kind !== "recovered") {
            // `stale` and `cancelled` carry no rows of their own: a coded failure names them.
            const failure =
              "diagnostics" in recovered.outcome
                ? recovered.outcome
                : sessionStateFailure(
                    layout.sessionDirectory,
                    `final host recovery answered ${recovered.outcome.kind}`,
                    recovered.outcome,
                  );
            refuseHostRecovery(failure);
            holdAuthoring(failure);
            return;
          }
          const selected = runtime.host.acceptedSnapshot();
          if (selected === null || !sameSnapshot(selected, snapshot)) {
            throw new TypeError("final host recovery did not retain the exact accepted context");
          }
          authorityReadiness?.recoveryReady?.();
          if (
            authorities.invocation.admitStartupConfiguration !== undefined &&
            authorities.invocation.upgradeBeforeRecovery !== true
          ) {
            // A refusal the person repairs returns a hold, and the start parks on it: the head is in
            // another context, and the next passing candidate (a folder save, an agent's draft) is
            // the upgrade. Anything it throws is a fault with no user repair, held as itself.
            const admitted = await authorities.invocation.admitStartupConfiguration(
              runtime,
              recoveryAbort.signal,
            );
            startupAccepted = isStartupUpgradeHeld(admitted)
              ? await parkUntilRepaired(admitted)
              : admitted;
          }
          settleHostRecovery();
          // The repaired head serves once more before the binding opens on it, as a passing
          // start's delivery precedes binding activation: delivery acknowledges the folder, which
          // holds the repair, so the resumed binding finds it synchronized.
          if (startHold === "lifted")
            await session?.serveAfterRepair(
              () => readiness.lift("serving-ready"),
              (error) => readiness.replaceHold("serving-ready", error),
            );
          if (authorityReadiness?.recoveryReady !== undefined) {
            await abortableRecoveryStep(nativeAuthoringAdmission, recoveryAbort.signal);
          }
          const nativeReadiness = await authorityReadiness?.authoringReady(recoveryAbort.signal);
          if (nativeReadiness !== undefined) readiness.add(nativeReadiness.work);
          if (nativeReadiness?.kind === "held") {
            holdAuthoring(nativeReadiness);
            return;
          }
          readiness.add({ authoringCompletions: 1 });
          if (startHold === "lifted") readiness.lift("authoring-ready");
          else readiness.ready("authoring-ready");
          endParked();
          // Close awaits `authoring`, so it awaits the warm list too.
          await warmWork(
            this.project.configuration,
            this.dependencies,
            runtime,
            readiness,
            recoveryAbort.signal,
          );
        } catch (error) {
          refuseHostRecovery(error);
          holdAuthoring(error);
        } finally {
          // A sequence that ended held: whoever waits on the repair hears it is over.
          endParked();
        }
      })();
      void authoring;
      session = new ProjectSessionReadyState(
        layout,
        identity,
        history,
        null,
        runtime,
        readiness.readiness,
        (sourceSettled) => {
          beginServingAttempt();
          return recoverServing(sourceSettled);
        },
        () => {
          readiness.add({ servingCompletions: 1 });
          readiness.ready("serving-ready");
        },
        (error) => readiness.held("serving-ready", error),
        beginAuthoring,
        readiness.firstEditSubmitted,
        readiness.firstEditCompleted,
        () => {
          if (!recoveryAbort.signal.aborted) {
            recoveryAbort.abort(
              sessionStateFailure(
                layout.sessionDirectory,
                "background authoring recovery was cancelled by session close",
              ),
            );
          }
          releaseRecovery();
        },
        (() => {
          const closeRuntime = createFinalRuntimeClose(runtime, authorities, history);
          return async () => {
            await Promise.allSettled([authoring]);
            await closeRuntime();
          };
        })(),
        () => this.database?.releaseWriter() ?? Promise.resolve(),
        deliveryState.kind === "complete",
        releaseRecovery,
        this.progress,
        authorities.invocation.admitStartupConfiguration !== undefined,
        servingBeforeRecovery ? validatedRecoveryContext : undefined,
      );
      return session;
    } catch (error) {
      let failure = error;
      try {
        await runtime?.engine.dispose?.();
      } catch (disposeError) {
        failure = new AggregateError(
          [failure, disposeError],
          "final accepted recovery and authoring engine disposal both failed",
          { cause: failure },
        );
      }
      try {
        await authorities.close();
      } catch (closeError) {
        failure = new AggregateError(
          [failure, closeError],
          "final accepted recovery and authority close both failed",
          { cause: failure },
        );
      }
      try {
        await history.close();
      } catch (closeError) {
        failure = new AggregateError(
          [failure, closeError],
          "final accepted recovery and history close both failed",
          { cause: failure },
        );
      }
      throw sessionBoundaryFailure(
        layout.sessionDirectory,
        "final accepted recovery failed",
        failure,
      );
    }
  }

  rollback(): Promise<void> {
    this.rollbackPromise ??= this.rollbackAcquisition()
      .then(() => this.database?.releaseWriter())
      .catch((error) => {
        throw sessionBoundaryFailure(
          join(this.project.karstDirectory, "state", "accepted-history"),
          "final authoring rollback failed",
          error,
        );
      });
    return this.rollbackPromise;
  }
}

export function createProjectSessionStateOpening(
  dependencies: ProjectSessionCompositionDependencies,
): (
  project: ValidatedProjectRoot,
  lease: ProjectMutationLease,
) => ProjectSessionResourceOpening<ProjectSessionState> {
  return (project, lease) => new ProjectSessionStateOpening(project, lease, dependencies);
}
