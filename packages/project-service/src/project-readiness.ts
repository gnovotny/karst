import type {
  ProjectAuthoringAttemptWorkV2,
  ProjectAuthoringRecoveryWorkV2,
} from "@karst/authoring/project-session";
import type { NativeWorkspaceBindingAttemptWorkV2 } from "@karst/authoring/project-workspace";
import { workMark } from "@karst/crypto/work";

import type {
  FinalProjectAuthoringRuntime,
  FinalProjectSessionAuthoritySet,
  ReadyProjectSessionState,
} from "./session-composition.js";
import { projectInspectDiagnosticFrom, type ProjectInspectDiagnostic } from "./control-protocol.js";
import { errorDetail } from "@karst/authoring-surface/project-diagnostic";
import { projectHostFailed } from "./diagnostics.js";
import { publishInstalledMeasurement } from "./installed-measurement.js";

export type ProjectReadinessMilestoneV1 = "accepted-ready" | "serving-ready" | "authoring-ready";

interface ProjectReadinessMilestoneObservationV1 {
  readonly state: "pending" | "ready" | "held";
  readonly submittedAtMs: number;
  readonly completedAtMs: number | null;
  readonly diagnostics: readonly ProjectInspectDiagnostic[];
}

/** One warm-work item's outcome: `deferred` under `first-use`, `failed` when the item threw. */
export interface ProjectReadinessWarmItemV1 {
  readonly item: string;
  readonly outcome: "opened" | "completed" | "none" | "held" | "cancelled" | "failed" | "deferred";
  readonly diagnostics?: readonly unknown[];
}

interface ProjectReadinessWarmObservationV1 {
  readonly completedAtMs: number;
  readonly items: readonly (Omit<ProjectReadinessWarmItemV1, "diagnostics"> & {
    readonly diagnostics: readonly ProjectInspectDiagnostic[];
  })[];
}

export interface ProjectReadinessWorkCountersV1 {
  readonly acceptedCurrentRows: number;
  readonly pendingDeliveryStates: number;
  readonly servingAttempts: number;
  readonly servingCompletions: number;
  readonly authoringAttempts: number;
  readonly authoringCompletions: number;
  readonly checkerStartups: number;
  readonly analysisPagesRead: number;
  readonly analysisPagesWritten: number;
  readonly analysisPagesReused: number;
  /** Persisted analysis snapshots that failed restore, so recovery rebuilt the facts. */
  readonly analysisSnapshotsRejected: number;
  readonly nativeCaptureAttempts: number;
  readonly nativeAuthoringAttempts: number;
  readonly nativeAcknowledgementAttempts: number;
  readonly nativeRecoveryAttempts: number;
  readonly firstEditSubmissions: number;
  readonly firstEditCompletions: number;
}

export interface ProjectReadinessObservationV1 {
  readonly milestones: Readonly<
    Record<ProjectReadinessMilestoneV1, ProjectReadinessMilestoneObservationV1>
  >;
  /**
   * Set once per start when the warm list settles, outside the milestones: a held milestone is a
   * status diagnostic and an item's outcome is not. Null until then, and for the whole session when
   * authoring-ready holds, since warm work starts only after authoring-ready (on a fresh opening,
   * only after `startWarmWork`).
   */
  readonly warmReady: ProjectReadinessWarmObservationV1 | null;
  readonly work: ProjectReadinessWorkCountersV1;
  readonly firstEditSubmittedAtMs: number | null;
  readonly firstEditCompletedAtMs: number | null;
}

/** Each milestone promise is read at await time: after a lift it is a resolved one. */
export interface ProjectReadinessV1 {
  readonly acceptedReady: Promise<void>;
  readonly servingReady: Promise<void>;
  readonly authoringReady: Promise<void>;
  observe(): ProjectReadinessObservationV1;
  /**
   * Calls `listener` with `milestone`'s rows each time it holds or its hold is replaced, and at
   * once when it holds already. Returns the unsubscribe.
   */
  onHeld(
    milestone: ProjectReadinessMilestoneV1,
    listener: (diagnostics: readonly ProjectInspectDiagnostic[]) => void,
  ): () => void;
}

export interface ProjectServingLaunchV1 {
  /** Called only for a session whose serving awaits recovery. */
  onServingStart(hostGateOpened: () => void): void;
  /** Settles on every exit of the open. */
  readonly portsWired: Promise<void>;
}

export interface ProjectSessionReadinessAccessV1 {
  readonly readiness: ProjectReadinessV1;
  runtimeForComposition(): FinalProjectAuthoringRuntime;
  /**
   * Runs the serving operation. A session that serves before it recovers starts recovery when
   * `launch.portsWired` settles, or when the attempt settles if there is no `launch`. Any other
   * session's serving awaits recovery, so nothing holds it past the point the caller reports: a
   * launched host child passing its launch gate, which the caller signals through the callback
   * `onServingStart` hands it, or the retained attempt settling.
   */
  establishServing(operation: () => Promise<void>, launch?: ProjectServingLaunchV1): Promise<void>;
  /**
   * Runs `operation` once authoring is ready, or, with `repairing`, while `repairing()` holds
   * when its turn comes: a held start's repair candidate.
   */
  afterAuthoring<T>(
    operation: (runtime: FinalProjectAuthoringRuntime) => T | Promise<T>,
    repairing?: () => boolean,
  ): Promise<T>;
  firstEditSubmitted(): void;
  firstEditCompleted(): void;
  /**
   * The session's owner reported its start: a fresh opening that reached authoring-ready starts
   * its warm list now, so the list's main-thread work holds neither serving-ready nor the report.
   * A restart's list starts after its authoring recovery instead, which already runs after
   * serving. Idempotent; a closing session starts nothing.
   */
  startWarmWork(): void;
}

export interface ProjectSessionAuthorityReadinessAttemptV1 {
  readonly kind: "ready" | "held";
  readonly diagnostics: readonly unknown[];
  readonly work: Partial<ProjectReadinessWorkCountersV1>;
}

const PROJECT_SESSION_READINESS = new WeakMap<object, ProjectSessionReadinessAccessV1>();
const PROJECT_SESSION_AUTHORITY_READINESS = new WeakMap<
  object,
  Readonly<{
    recoveryReady?(): void;
    authoringReady(signal?: AbortSignal): Promise<ProjectSessionAuthorityReadinessAttemptV1>;
  }>
>();

export function bindProjectSessionAuthorityReadinessV1(
  authorities: FinalProjectSessionAuthoritySet,
  readiness: Readonly<{
    recoveryReady?(): void;
    authoringReady(signal?: AbortSignal): Promise<ProjectSessionAuthorityReadinessAttemptV1>;
  }>,
): void {
  if (PROJECT_SESSION_AUTHORITY_READINESS.has(authorities)) {
    throw new TypeError("project session authority readiness is already bound");
  }
  PROJECT_SESSION_AUTHORITY_READINESS.set(authorities, Object.freeze(readiness));
}

export function projectSessionAuthorityReadinessV1(authorities: FinalProjectSessionAuthoritySet):
  | Readonly<{
      recoveryReady?(): void;
      authoringReady(signal?: AbortSignal): Promise<ProjectSessionAuthorityReadinessAttemptV1>;
    }>
  | undefined {
  return PROJECT_SESSION_AUTHORITY_READINESS.get(authorities);
}

export function bindProjectSessionReadinessV1(
  state: ReadyProjectSessionState,
  access: ProjectSessionReadinessAccessV1,
): void {
  if (PROJECT_SESSION_READINESS.has(state)) {
    throw new TypeError("project session readiness is already bound");
  }
  PROJECT_SESSION_READINESS.set(state, Object.freeze(access));
}

/** Package-private projection; this module is not a package export. */
export function projectSessionReadinessV1(
  state: ReadyProjectSessionState,
): ProjectSessionReadinessAccessV1 {
  const access = PROJECT_SESSION_READINESS.get(state);
  if (access === undefined) throw new TypeError("project session readiness is unavailable");
  return access;
}

type MutableMilestone = {
  state: ProjectReadinessMilestoneObservationV1["state"];
  submittedAtMs: number;
  completedAtMs: number | null;
  diagnostics: readonly ProjectInspectDiagnostic[];
};

type MutableWork = { -readonly [Key in keyof ProjectReadinessWorkCountersV1]: number };

let nextReadinessIdentity = 1;

const WORK_KEYS = [
  "acceptedCurrentRows",
  "pendingDeliveryStates",
  "servingAttempts",
  "servingCompletions",
  "authoringAttempts",
  "authoringCompletions",
  "checkerStartups",
  "analysisPagesRead",
  "analysisPagesWritten",
  "analysisPagesReused",
  "analysisSnapshotsRejected",
  "nativeCaptureAttempts",
  "nativeAuthoringAttempts",
  "nativeAcknowledgementAttempts",
  "nativeRecoveryAttempts",
  "firstEditSubmissions",
  "firstEditCompletions",
] as const satisfies readonly (keyof ProjectReadinessWorkCountersV1)[];

function ownMilestone(value: MutableMilestone): ProjectReadinessMilestoneObservationV1 {
  return Object.freeze({ ...value, diagnostics: Object.freeze([...value.diagnostics]) });
}

function readinessDiagnostic(value: unknown): ProjectInspectDiagnostic {
  if (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof value.code === "string" &&
    "fault" in value &&
    (value.fault === "user" || value.fault === "system")
  ) {
    const repair =
      "repair" in value
        ? value.repair
        : "repairId" in value &&
            typeof value.repairId === "string" &&
            "params" in value &&
            Array.isArray(value.params) &&
            value.params.every(
              (row) =>
                typeof row === "object" &&
                row !== null &&
                "key" in row &&
                typeof row.key === "string" &&
                "value" in row &&
                typeof row.value === "string",
            )
          ? Object.freeze({
              id: value.repairId,
              params: Object.freeze(
                Object.fromEntries(value.params.map((row) => [row.key, row.value])),
              ),
            })
          : undefined;
    return projectInspectDiagnosticFrom({
      code: value.code,
      fault: value.fault,
      message:
        "message" in value && typeof value.message === "string"
          ? value.message
          : `Project readiness reported ${value.code}.`,
      ...(repair === undefined ? {} : { repair }),
    });
  }
  return projectInspectDiagnosticFrom(
    projectHostFailed("project-readiness", "session-state-failed", errorDetail(value), value),
  );
}

function diagnosticsFrom(value: unknown): readonly ProjectInspectDiagnostic[] {
  if (typeof value === "object" && value !== null) {
    const diagnostics = Reflect.get(value, "diagnostics");
    if (Array.isArray(diagnostics) && diagnostics.length > 0) {
      return Object.freeze(diagnostics.map(readinessDiagnostic));
    }
    const cause = Reflect.get(value, "cause");
    if (cause !== undefined) {
      const nested = diagnosticsFrom(cause);
      if (nested.length > 0) return nested;
    }
  }
  return Object.freeze([readinessDiagnostic(value)]);
}

function preparationWork(
  attempts: readonly (ProjectAuthoringAttemptWorkV2 | ProjectAuthoringRecoveryWorkV2)[],
): Pick<
  ProjectReadinessWorkCountersV1,
  | "checkerStartups"
  | "analysisPagesRead"
  | "analysisPagesWritten"
  | "analysisPagesReused"
  | "analysisSnapshotsRejected"
> {
  let checkerStartups = 0;
  let analysisSnapshotsRejected = 0;
  let analysisPagesRead = 0;
  let analysisPagesWritten = 0;
  let analysisPagesReused = 0;
  for (const attempt of attempts) {
    for (const row of attempt.preparation) {
      checkerStartups += row.installedChecker?.startups.length ?? 0;
      analysisSnapshotsRejected += row.analysisSnapshotsRejected;
    }
    for (const row of attempt.history) {
      analysisPagesRead += row.work.analysisPagesRead;
      analysisPagesWritten += row.work.analysisPagesWritten;
      analysisPagesReused += row.work.analysisPagesReused;
    }
  }
  return Object.freeze({
    checkerStartups,
    analysisPagesRead,
    analysisPagesWritten,
    analysisPagesReused,
    analysisSnapshotsRejected,
  });
}

export function projectReadinessPreparationWorkV1(
  ...attempts: readonly (ProjectAuthoringAttemptWorkV2 | ProjectAuthoringRecoveryWorkV2)[]
): Partial<ProjectReadinessWorkCountersV1> {
  return preparationWork(attempts);
}

export function projectReadinessNativeBindingWorkV1(
  work: NativeWorkspaceBindingAttemptWorkV2,
): Partial<ProjectReadinessWorkCountersV1> {
  return Object.freeze({
    ...preparationWork([...work.authoring, ...work.recovery]),
    nativeCaptureAttempts: work.capture.length,
    nativeAuthoringAttempts: work.authoring.length,
    nativeAcknowledgementAttempts: work.acknowledgement.length,
    nativeRecoveryAttempts: work.recovery.length,
  });
}

function deferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
} {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  // A stage may fail before its first consumer attaches. Retain the rejected
  // promise as the authority while preventing a process-level unhandled rejection.
  void promise.catch(() => undefined);
  return Object.freeze({ promise, resolve, reject });
}

/**
 * What readiness adds to session status: the held milestones' diagnostics, each distinct row once
 * (same code, fault, message and repair), whether the repeat is in another milestone or the same
 * one. One refusal can hold two milestones (a refused startup re-check holds authoring, and serving
 * holds on it too); it is one refusal for the author to repair.
 */
export function projectReadinessStatusDiagnosticsV1(
  observed: ProjectReadinessObservationV1,
): readonly ProjectInspectDiagnostic[] {
  const listed = new Set<string>();
  return Object.freeze(
    Object.values(observed.milestones)
      .filter((milestone) => milestone.state === "held")
      .flatMap((milestone) => milestone.diagnostics)
      .filter((row) => {
        const key = JSON.stringify([row.code, row.fault, row.message, row.repair]);
        if (listed.has(key)) return false;
        listed.add(key);
        return true;
      }),
  );
}

/**
 * Package-private readiness and first-edit work observer. A milestone settles once, `ready` or
 * `held`; a held milestone can be lifted to `ready` once (a held start's repair), never back.
 */
export function createProjectReadinessV1(now: () => number = () => performance.now()): Readonly<{
  readiness: ProjectReadinessV1;
  ready(milestone: ProjectReadinessMilestoneV1): void;
  held(milestone: ProjectReadinessMilestoneV1, error: unknown): void;
  /**
   * Replaces a held milestone's value and rows (a still-refused repair); publishes no event, and
   * tells `onHeld` listeners.
   */
  replaceHold(milestone: ProjectReadinessMilestoneV1, error: unknown): void;
  /** Moves a held milestone to `ready`, once; status drops its rows. */
  lift(milestone: ProjectReadinessMilestoneV1): void;
  add(work: Partial<ProjectReadinessWorkCountersV1>): void;
  /** Publishes warm-ready; a start publishes it once. */
  warmReady(items: readonly ProjectReadinessWarmItemV1[]): void;
  firstEditSubmitted(): void;
  firstEditCompleted(): void;
}> {
  const readinessIdentity = nextReadinessIdentity++;
  const startedAt = now();
  const milestones: Record<ProjectReadinessMilestoneV1, MutableMilestone> = {
    "accepted-ready": {
      state: "pending",
      submittedAtMs: startedAt,
      completedAtMs: null,
      diagnostics: [],
    },
    "serving-ready": {
      state: "pending",
      submittedAtMs: startedAt,
      completedAtMs: null,
      diagnostics: [],
    },
    "authoring-ready": {
      state: "pending",
      submittedAtMs: startedAt,
      completedAtMs: null,
      diagnostics: [],
    },
  };
  const promises: Record<ProjectReadinessMilestoneV1, ReturnType<typeof deferred>> = {
    "accepted-ready": deferred(),
    "serving-ready": deferred(),
    "authoring-ready": deferred(),
  };
  const work = Object.fromEntries(WORK_KEYS.map((key) => [key, 0])) as MutableWork;
  const holdListeners = new Set<
    Readonly<{
      milestone: ProjectReadinessMilestoneV1;
      listener: (diagnostics: readonly ProjectInspectDiagnostic[]) => void;
    }>
  >();
  const heldRows = (milestone: ProjectReadinessMilestoneV1): void => {
    for (const held of [...holdListeners])
      if (held.milestone === milestone) held.listener(milestones[milestone].diagnostics);
  };
  let firstEditSubmittedAtMs: number | null = null;
  let firstEditCompletedAtMs: number | null = null;
  let warmReady: ProjectReadinessWarmObservationV1 | null = null;
  let lastAt = startedAt;
  const timestamp = (): number => {
    const observed = now();
    lastAt = Math.max(lastAt, observed);
    return lastAt;
  };
  const settle = (
    milestone: ProjectReadinessMilestoneV1,
    state: "ready" | "held",
    error?: unknown,
    from: "pending" | "held" = "pending",
  ): void => {
    const current = milestones[milestone];
    if (current.state !== from) return;
    current.state = state;
    current.completedAtMs = timestamp();
    current.diagnostics = state === "held" ? diagnosticsFrom(error) : Object.freeze([]);
    // A lift leaves the held promise rejected for whoever already holds it; a reader that asks
    // after the lift gets a resolved one.
    if (from === "held") promises[milestone] = deferred();
    if (state === "ready") promises[milestone].resolve();
    else promises[milestone].reject(error);
    if (state === "held") heldRows(milestone);
    try {
      publishInstalledMeasurement(() => ({
        kind: "project-readiness",
        readinessIdentity,
        milestone,
        state,
        work: Object.freeze({ ...work }),
        ...(state === "held" ? { diagnostics: current.diagnostics } : {}),
      }));
    } catch {
      // Measurement subscribers must not change the readiness result.
    }
  };
  const readiness = Object.freeze<ProjectReadinessV1>({
    get acceptedReady() {
      return promises["accepted-ready"].promise;
    },
    get servingReady() {
      return promises["serving-ready"].promise;
    },
    get authoringReady() {
      return promises["authoring-ready"].promise;
    },
    observe: () =>
      Object.freeze({
        milestones: Object.freeze({
          "accepted-ready": ownMilestone(milestones["accepted-ready"]),
          "serving-ready": ownMilestone(milestones["serving-ready"]),
          "authoring-ready": ownMilestone(milestones["authoring-ready"]),
        }),
        warmReady,
        work: Object.freeze({ ...work }),
        firstEditSubmittedAtMs,
        firstEditCompletedAtMs,
      }),
    onHeld(milestone, listener) {
      const held = Object.freeze({ milestone, listener });
      holdListeners.add(held);
      if (milestones[milestone].state === "held") listener(milestones[milestone].diagnostics);
      return () => {
        holdListeners.delete(held);
      };
    },
  });
  return Object.freeze({
    readiness,
    ready: (milestone) => settle(milestone, "ready"),
    held: (milestone, error) => settle(milestone, "held", error),
    replaceHold(milestone, error) {
      const current = milestones[milestone];
      if (current.state !== "held") return;
      current.diagnostics = diagnosticsFrom(error);
      promises[milestone] = deferred();
      promises[milestone].reject(error);
      heldRows(milestone);
    },
    lift: (milestone) => settle(milestone, "ready", undefined, "held"),
    add(input) {
      for (const key of WORK_KEYS) work[key] += input[key] ?? 0;
    },
    warmReady(items) {
      if (warmReady !== null) return;
      warmReady = Object.freeze({
        completedAtMs: timestamp(),
        items: Object.freeze(
          items.map((row) =>
            Object.freeze({
              item: row.item,
              outcome: row.outcome,
              diagnostics: Object.freeze((row.diagnostics ?? []).map(readinessDiagnostic)),
            }),
          ),
        ),
      });
      try {
        // A work mark and not a `project-readiness` event: that event's readers count on one event
        // per milestone of the record.
        workMark(
          "milestone.warm-ready",
          Object.fromEntries(items.map((row) => [row.item, row.outcome])),
        );
      } catch {
        // Measurement sinks must not change the readiness result.
      }
    },
    firstEditSubmitted() {
      work.firstEditSubmissions += 1;
      firstEditSubmittedAtMs ??= timestamp();
    },
    firstEditCompleted() {
      work.firstEditCompletions += 1;
      firstEditCompletedAtMs ??= timestamp();
    },
  });
}
