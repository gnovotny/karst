import {
  canonicalProjectChange,
  abandonProjectAuthoringAttemptV1,
  disposeProjectAuthoringAttemptsV1,
  encodeProjectSnapshotV3,
  validateAcceptedProjectRevisionV3,
  type AcceptedProjectRevisionV3,
  type AdmissionAssessmentV2,
  type BoundProjectChange,
  type ProjectSnapshotV3,
  type SourceChangeV1,
  type ResolvedDerivationContextV1,
  type AcceptedProjectHistory,
  type AcceptedProjectHistoryWorkReport,
  type ProjectAuthoring,
  type ProjectAuthoringAttemptWorkV2,
  type ProjectAuthoringRecoveryWorkV2,
  type ProjectAuthoringAttemptReleaseV1,
  type ProspectiveAcceptedRevisionV1,
} from "@karst/authoring/project-session";
import {
  canonicalBytewiseCompare,
  hashCanonicalId,
  lengthPrefixedBytes,
  lengthPrefixedUtf8,
} from "@karst/crypto";
import type { ToolInvocationTransportV1 } from "@karst/authoring-surface/tool-invocation-context-v1";

import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import {
  sourceSynchronizationNotApplicable,
  sourceSynchronizationNotApplicableRow,
} from "./diagnostics.js";
import type { ProjectAuthoringHostV2 } from "./project-authoring-host.js";
import type { ProjectDurableGateV1 } from "./project-lifecycle.js";
import { HistoryStateError } from "./project-history-diagnostics.js";
import { storageFolderDiagnostic } from "./storage-folder-failure.js";
import {
  captureMilestoneAssignmentV1,
  type PendingRevisionMetadataV1,
  type RevisionCommitOriginV1,
  type RevisionMetadataInputV1,
  type SourceInvocationKeyV1,
} from "@karst/authoring/project-history-metadata";

type Candidate = Parameters<ProjectAuthoring["commit"]>[0];
type Assessment = Exclude<AdmissionAssessmentV2, { readonly outcome: "refuse" }>;
type AssessAttempt = Awaited<ReturnType<ProjectAuthoringHostV2["authoring"]["assess"]>>;

class FinalAuthoringAttemptDisposalError extends Error {
  readonly releases: readonly ProjectAuthoringAttemptReleaseV1[];
  readonly diagnostics: readonly unknown[];

  constructor(releases: readonly ProjectAuthoringAttemptReleaseV1[]) {
    super("one or more authoring attempts could not be released during disposal");
    this.name = "FinalAuthoringAttemptDisposalError";
    this.releases = Object.freeze([...releases]);
    this.diagnostics = Object.freeze(
      releases.flatMap((release) =>
        release.kind === "held" ? [...(release.diagnostics ?? [])] : [],
      ),
    );
  }
}

type FinalAuthoringInvocationWorkV1 =
  | Readonly<{
      readonly phase: "assessment" | "reassessment" | "commit";
      readonly work: ProjectAuthoringAttemptWorkV2;
    }>
  | Readonly<{ readonly phase: "recovery"; readonly work: ProjectAuthoringRecoveryWorkV2 }>
  | Readonly<{ readonly phase: "accepted-lookup"; readonly work: AcceptedProjectHistoryWorkReport }>
  | Readonly<{ readonly phase: "delivery"; readonly work: Readonly<Record<string, number>> }>;

export type FinalAuthoringSourceSynchronizationV1 =
  | Readonly<{ readonly kind: "pending"; readonly acceptedHead: AcceptedProjectRevisionV3["head"] }>
  | Readonly<{
      readonly kind: "synchronized";
      readonly acceptedHead: AcceptedProjectRevisionV3["head"];
    }>
  /** A history-sourced project has no folder to synchronize. */
  | Readonly<{ readonly kind: "not-applicable" }>
  | Readonly<{
      readonly kind: "held";
      readonly acceptedHead: AcceptedProjectRevisionV3["head"];
      readonly diagnostics: readonly [unknown, ...unknown[]];
    }>;

type FinalAuthoringApplicationV1 =
  | Readonly<{ readonly kind: "active"; readonly acceptedHead: AcceptedProjectRevisionV3["head"] }>
  | Readonly<{
      readonly kind: "held";
      readonly acceptedHead: AcceptedProjectRevisionV3["head"];
      readonly diagnostics: readonly [unknown, ...unknown[]];
    }>
  | Readonly<{ readonly kind: "inactive" | "none" }>
  | Readonly<{
      readonly kind: "unavailable";
      readonly diagnostics: readonly [unknown, ...unknown[]];
    }>;

type FinalAuthoringServedPromotionV1 =
  | Readonly<{
      readonly kind: "served" | "pending";
      readonly acceptedHead: AcceptedProjectRevisionV3["head"];
    }>
  | Readonly<{
      readonly kind: "held";
      readonly acceptedHead: AcceptedProjectRevisionV3["head"];
      readonly diagnostics: readonly [unknown, ...unknown[]];
    }>
  | Readonly<{ readonly kind: "none" }>
  | Readonly<{
      readonly kind: "unavailable";
      readonly diagnostics: readonly [unknown, ...unknown[]];
    }>;

export interface FinalAuthoringDeliveryV1 {
  readonly sourceSynchronization: FinalAuthoringSourceSynchronizationV1;
  readonly application: FinalAuthoringApplicationV1;
  readonly servedPromotion: FinalAuthoringServedPromotionV1;
}

/**
 * The delivery of a committed revision a later one replaced before its call was answered from
 * history: the engine delivers only the head, so nothing was delivered for it.
 */
export type FinalAuthoringSupersededDeliveryV1 = Readonly<{
  readonly sourceSynchronization: Readonly<{
    readonly kind: "superseded";
    readonly acceptedHead: AcceptedProjectRevisionV3["head"];
  }>;
  readonly application: Readonly<{ readonly kind: "none" }>;
  readonly servedPromotion: Readonly<{ readonly kind: "none" }>;
}>;

/**
 * A revision delivered while its history write waits (history-commit-off-serving-path §3): the
 * material a history load would return once it is stored, and the write's gate.
 */
export interface ProspectiveDeliveryV1 extends ProjectDurableGateV1 {
  readonly material: ProspectiveAcceptedRevisionV1["material"];
}

export interface FinalAuthoringDeliveryPortV1 {
  /**
   * With `sourceSettled`, a delivery that only re-verifies an already served revision settles its
   * source step before publication and then calls it, whatever the source outcome; the rest of
   * that delivery depends on no later accepted revision. Any other delivery never calls it.
   * `serving` is called once the browsers are served this revision (the `serving` activity), before
   * its tail; a delivery that settles without serving never calls it.
   * With `prospective`, `accepted` is not yet durable: the delivery starts the write when it would
   * wait for its host, or when it ends, and nothing it serves or writes names the revision before
   * the write lands. A write that does not land ends the delivery quietly: the revision never existed.
   */
  deliver(
    accepted: AcceptedProjectRevisionV3,
    signal: AbortSignal,
    observeWork: (work: Readonly<Record<string, number>>) => void,
    sourceSettled?: () => void,
    serving?: () => void,
    prospective?: ProspectiveDeliveryV1,
  ): Promise<FinalAuthoringDeliveryV1>;
}

/** What a caller's planner decides on the head a call binds. */
export type FinalAuthoringPlanV1 =
  | Readonly<{
      readonly kind: "changes";
      readonly changes: readonly [
        SourceChangeV1["changes"][number],
        ...SourceChangeV1["changes"][number][],
      ];
    }>
  | Readonly<{ readonly kind: "unchanged" }>
  | Readonly<{
      readonly kind: "refused" | "held" | "stale";
      readonly diagnostics: readonly [unknown, ...unknown[]];
    }>;

export type FinalAuthoringInvocationTerminalV1 =
  | Readonly<{
      readonly kind: "unchanged";
      readonly snapshot: ProjectSnapshotV3;
      readonly work: readonly FinalAuthoringInvocationWorkV1[];
    }>
  | Readonly<{
      readonly kind: "confirmation-required";
      readonly snapshot: ProjectSnapshotV3;
      readonly assessment: Extract<
        AdmissionAssessmentV2,
        { readonly outcome: "confirmation-required" }
      >;
      readonly work: readonly FinalAuthoringInvocationWorkV1[];
    }>
  | Readonly<{
      readonly kind: "accepted";
      readonly accepted: AcceptedProjectRevisionV3;
      /**
       * The sorted paths the revision changed: the change's own paths, or after a restart the
       * module paths of the request whose bytes differ from the revision it succeeded (possibly
       * none).
       */
      readonly paths: readonly string[];
      readonly delivery: FinalAuthoringDeliveryV1 | FinalAuthoringSupersededDeliveryV1;
      /** The assessment's diagnostics, and any delivery hold; none for a call answered from history. */
      readonly diagnostics: readonly unknown[];
      readonly work: readonly FinalAuthoringInvocationWorkV1[];
    }>
  | Readonly<{
      readonly kind: "refused" | "stale" | "held" | "cancelled" | "reconciling";
      readonly diagnostics: readonly unknown[];
      readonly work: readonly FinalAuthoringInvocationWorkV1[];
    }>;

export interface FinalAuthoringInvocationEngineV1 {
  /**
   * One engine call, in the project queue: an id this process answered replays that answer; an id
   * history's commit recorded answers `accepted` from that revision; otherwise `plan` runs on the
   * head, an allowed assessment commits under the invocation key, and the commit is delivered.
   */
  run(input: FinalAuthoringRunRequestV1): Promise<FinalAuthoringInvocationTerminalV1>;
  /** Serialize a viewing control change after the engine's calls. */
  runHistoryControl<T>(operation: () => Promise<T>): Promise<T>;
  /** Package-private process-lifetime cleanup. */
  dispose?(): Promise<readonly ProjectAuthoringAttemptReleaseV1[]>;
}

export interface FinalAuthoringRunRequestV1 {
  /** `reprint` or `program-promote`; with `transport` it names the key's attachment. */
  readonly toolName: string;
  readonly transport: ToolInvocationTransportV1;
  readonly invocationId: string;
  /** The request's exact bytes, which the key's fingerprint hashes. */
  readonly requestBytes: Uint8Array;
  readonly metadata?: RevisionMetadataInputV1;
  /** The caller's planner on the head the call binds; never runs for a committed id. */
  readonly plan: (snapshot: ProjectSnapshotV3) => Promise<FinalAuthoringPlanV1>;
  /**
   * Whether `path` is one this request may change; an answer from history names only these.
   * Absent, every path.
   */
  readonly requested?: (path: string) => boolean;
  /**
   * A refusal of a new call (one this process did not answer and history did not record), as its
   * diagnostics; null admits it. Its refusal is not kept.
   */
  readonly refuseNew?: () => Promise<readonly [unknown, ...unknown[]] | null>;
}

export interface CreateFinalAuthoringInvocationEngineInputV1 {
  readonly host: ProjectAuthoringHostV2;
  readonly history: Pick<AcceptedProjectHistory, "lookupInvocation" | "loadAcceptedRevision"> & {
    /**
     * The source mode accepted history records;
     * `false` is history sourcing. Absent means folder sourcing.
     */
    readonly nativeFilesystem?: boolean;
  };
  readonly readDefaultMilestoneId?: () => Promise<string | null>;
  readonly authoringGuard?: () => void | Promise<void>;
  readonly derivationContext: (
    snapshot: ProjectSnapshotV3,
  ) => ResolvedDerivationContextV1 | Promise<ResolvedDerivationContextV1>;
  readonly delivery: FinalAuthoringDeliveryPortV1;
  readonly observeWork?: (row: FinalAuthoringInvocationWorkV1) => void;
  /**
   * Vendor the URL imports a submitted change was refused for
   * (KST_URL_IMPORT_NOT_VENDORED) as a dependency change. Resolves when that change settles, without waiting for its
   * delivery. `vendored`: the change settles `stale` with the KST_URL_IMPORT_NOT_VENDORED rows replaced by
   * `diagnostics` (KST_URL_IMPORTS_NOW_VENDORED and KST_URL_IMPORT_UNTYPED warnings), and admits when submitted again. `failed`: the
   * refusal stands with its KST_URL_IMPORT_NOT_VENDORED rows replaced by `diagnostics`. Absent: the refusal stands.
   */
  readonly vendorUrlImports?: (
    urls: readonly string[],
  ) => Promise<
    | { readonly kind: "vendored"; readonly diagnostics: readonly unknown[] }
    | { readonly kind: "failed"; readonly diagnostics: readonly unknown[] }
  >;
  readonly faults?: Readonly<{
    readonly afterAuthoringCommit?: () => Promise<void>;
    readonly afterDelivery?: () => Promise<void>;
    readonly beforeResponse?: () => Promise<void>;
  }>;
}

function systemDiagnostic(message: string, reason: string): Readonly<Record<string, unknown>> {
  if (reason === "response-lost" || reason === "accepted-delivery-held") {
    return Object.freeze({
      code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN",
      fault: "system",
      message,
      repair: Object.freeze({
        id: "reconcile-tool-invocation",
        params: Object.freeze({ reason: "outcome-unknown" }),
      }),
    });
  }
  return Object.freeze({
    code: "KST_INTERNAL_FAULT",
    fault: "system",
    message,
    repair: Object.freeze({ id: "report-system-fault", params: Object.freeze({ reason }) }),
  });
}
function basisDriftDiagnostic(
  message: string,
  expected: ProjectSnapshotV3,
  actual: ProjectSnapshotV3,
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    code: "KST_ACCEPTED_HEAD_CHANGED",
    fault: "user",
    message,
    repair: Object.freeze({
      id: "reprepare-revision",
      params: Object.freeze({
        expected: Object.freeze({ ...expected.head }),
        actual: Object.freeze({ ...actual.head }),
      }),
    }),
  });
}
function identityConflict(
  fingerprint: string,
  attachment: string,
  bound: Readonly<{ readonly fingerprint: string; readonly attachment: string }>,
): Readonly<Record<string, unknown>> | null {
  if (bound.fingerprint !== fingerprint)
    return Object.freeze({
      code: "KST_TOOL_INVOCATION_ID_REUSED",
      fault: "system",
      message: "invocation identity is already bound to different request bytes",
      repair: Object.freeze({
        id: "reconcile-invocation-identity-conflict",
        params: Object.freeze({ reason: "request-fingerprint-mismatch" }),
      }),
    });
  if (bound.attachment !== attachment)
    return systemDiagnostic(
      "invocation identity is already bound to different input",
      "identity-conflict",
    );
  return null;
}
function sameSnapshot(left: ProjectSnapshotV3, right: ProjectSnapshotV3): boolean {
  return Buffer.from(encodeProjectSnapshotV3(left)).equals(
    Buffer.from(encodeProjectSnapshotV3(right)),
  );
}
function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return Buffer.from(left).equals(Buffer.from(right));
}

function sameHead(
  left: AcceptedProjectRevisionV3["head"],
  right: AcceptedProjectRevisionV3["head"],
): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.walEpoch === right.walEpoch &&
    left.seq === right.seq &&
    left.projectId === right.projectId
  );
}
function ownDiagnostics(value: readonly unknown[], at: string): readonly [unknown, ...unknown[]] {
  if (value.length === 0) throw new TypeError(`${at} requires diagnostics`);
  return Object.freeze(structuredClone([...value])) as readonly [unknown, ...unknown[]];
}

/** The request bytes' identity digest; the key binds the tool and transport separately. */
function authoringInvocationRequestFingerprint(requestBytes: Uint8Array): `atr1_b3:${string}` {
  const domain = lengthPrefixedUtf8("authoring-invocation-request-v1");
  const request = lengthPrefixedBytes(requestBytes);
  const preimage = new Uint8Array(domain.byteLength + request.byteLength);
  preimage.set(domain);
  preimage.set(request, domain.byteLength);
  return hashCanonicalId("atr1_b3:", preimage);
}
/**
 * True when source synchronization needs no further delivery: the folder holds
 * the accepted sources, or the project has no folder. Call only on an owned
 * delivery, whose `not-applicable` arm already proved history sourcing.
 */
export function finalAuthoringSourceSettledV1(
  value: FinalAuthoringSourceSynchronizationV1,
): boolean {
  return value.kind === "synchronized" || value.kind === "not-applicable";
}

/**
 * Own one delivery result. `historySourced` is the source mode accepted history
 * records: `not-applicable` is accepted only under it,
 * and a folder-sourced project that reports it fails with KST_SOURCE_SYNC_NOT_APPLICABLE.
 */
export function ownFinalAuthoringDeliveryV1(
  accepted: AcceptedProjectRevisionV3,
  value: FinalAuthoringDeliveryV1,
  historySourced: boolean,
): FinalAuthoringDeliveryV1 {
  if (
    value.sourceSynchronization.kind !== "pending" &&
    value.sourceSynchronization.kind !== "synchronized" &&
    value.sourceSynchronization.kind !== "held" &&
    value.sourceSynchronization.kind !== "not-applicable"
  ) {
    throw new TypeError("delivery source synchronization arm is invalid");
  }
  if (!["active", "held", "inactive", "none", "unavailable"].includes(value.application.kind)) {
    throw new TypeError("delivery application arm is invalid");
  }
  if (!["served", "pending", "held", "none", "unavailable"].includes(value.servedPromotion.kind)) {
    throw new TypeError("delivery served-promotion arm is invalid");
  }
  if (value.sourceSynchronization.kind === "not-applicable") {
    if (!historySourced) throw sourceSynchronizationNotApplicable("accepted delivery");
  } else if (!sameHead(value.sourceSynchronization.acceptedHead, accepted.head)) {
    throw new TypeError("delivery source names a different accepted head");
  }
  const source =
    value.sourceSynchronization.kind === "not-applicable"
      ? Object.freeze({ kind: "not-applicable" as const })
      : value.sourceSynchronization.kind === "pending" ||
          value.sourceSynchronization.kind === "synchronized"
        ? Object.freeze({ kind: value.sourceSynchronization.kind, acceptedHead: accepted.head })
        : Object.freeze({
            kind: "held" as const,
            acceptedHead: accepted.head,
            diagnostics: ownDiagnostics(
              value.sourceSynchronization.diagnostics,
              "held source synchronization",
            ),
          });
  const application =
    value.application.kind === "active"
      ? Object.freeze({ kind: "active" as const, acceptedHead: accepted.head })
      : value.application.kind === "held"
        ? Object.freeze({
            kind: "held" as const,
            acceptedHead: accepted.head,
            diagnostics: ownDiagnostics(value.application.diagnostics, "held application"),
          })
        : value.application.kind === "unavailable"
          ? Object.freeze({
              kind: "unavailable" as const,
              diagnostics: ownDiagnostics(value.application.diagnostics, "unavailable application"),
            })
          : Object.freeze({ kind: value.application.kind });
  if (
    (value.application.kind === "active" || value.application.kind === "held") &&
    !sameHead(value.application.acceptedHead, accepted.head)
  ) {
    throw new TypeError("delivery application names a different accepted head");
  }
  const served =
    value.servedPromotion.kind === "served" || value.servedPromotion.kind === "pending"
      ? Object.freeze({ kind: value.servedPromotion.kind, acceptedHead: accepted.head })
      : value.servedPromotion.kind === "held"
        ? Object.freeze({
            kind: "held" as const,
            acceptedHead: accepted.head,
            diagnostics: ownDiagnostics(value.servedPromotion.diagnostics, "held served promotion"),
          })
        : value.servedPromotion.kind === "unavailable"
          ? Object.freeze({
              kind: "unavailable" as const,
              diagnostics: ownDiagnostics(
                value.servedPromotion.diagnostics,
                "unavailable served promotion",
              ),
            })
          : Object.freeze({ kind: "none" as const });
  if (
    (value.servedPromotion.kind === "served" ||
      value.servedPromotion.kind === "pending" ||
      value.servedPromotion.kind === "held") &&
    !sameHead(value.servedPromotion.acceptedHead, accepted.head)
  ) {
    throw new TypeError("delivery serving names a different accepted head");
  }
  if (application.kind !== "active" && served.kind !== "none" && served.kind !== "pending") {
    throw new TypeError("inactive application cannot claim serving");
  }
  return Object.freeze({ sourceSynchronization: source, application, servedPromotion: served });
}

/**
 * The invocation engine of `reprint` and program promotion. Exactly-once lives in history: an
 * allowed change commits under the call's invocation key (`engine:<tool>/<transport>`, the request
 * fingerprint), and `run` looks the id up before it plans, so a retry after a COMMIT answers from
 * that revision and never commits again. Nothing is written outside history; results are held in
 * memory by id, so a retry in the same process replays its first answer.
 */
export function createFinalAuthoringInvocationEngineV1(
  input: CreateFinalAuthoringInvocationEngineInputV1,
): FinalAuthoringInvocationEngineV1 {
  // Only a recorded history-sourced project accepts `not-applicable`.
  const historySourced = input.history.nativeFilesystem === false;
  const ownDelivery = (accepted: AcceptedProjectRevisionV3, value: FinalAuthoringDeliveryV1) =>
    ownFinalAuthoringDeliveryV1(accepted, value, historySourced);
  const signal = new AbortController().signal;
  /** Answers this process gave, by invocation id; a held, cancelled or reconciling one is not kept. */
  const answered = new Map<
    string,
    Readonly<{
      fingerprint: string;
      attachment: string;
      result: FinalAuthoringInvocationTerminalV1;
    }>
  >();
  let projectTail: Promise<void> = Promise.resolve();
  let disposalPromise: Promise<readonly ProjectAuthoringAttemptReleaseV1[]> | undefined;

  const serialProject = async <T>(operation: () => Promise<T>): Promise<T> => {
    const prior = projectTail;
    let release!: () => void;
    projectTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prior.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
    }
  };

  const observe = (
    rows: FinalAuthoringInvocationWorkV1[],
    row: FinalAuthoringInvocationWorkV1,
  ): void => {
    const frozen = Object.freeze({ ...row }) as FinalAuthoringInvocationWorkV1;
    rows.push(frozen);
    input.observeWork?.(frozen);
  };
  const releaseExactCandidate = async (
    candidate: Candidate,
  ): Promise<ProjectAuthoringAttemptReleaseV1> => {
    const released = await abandonProjectAuthoringAttemptV1(input.host.authoring, candidate);
    if (released.kind === "held") throw new Error("authoring attempt abandonment was held");
    return released;
  };
  const terminal = (
    kind: "refused" | "stale" | "held" | "cancelled" | "reconciling",
    rows: readonly FinalAuthoringInvocationWorkV1[],
    diagnostics: readonly unknown[],
  ): FinalAuthoringInvocationTerminalV1 =>
    Object.freeze({
      kind,
      diagnostics: Object.freeze(
        diagnostics.length === 0
          ? [systemDiagnostic(`authoring invocation ${kind}`, kind)]
          : [...diagnostics],
      ),
      work: Object.freeze([...rows]),
    });
  /** Refusals of an id bound to another request or caller; the id's binding stays its owner's. */
  const unstored = new WeakSet<FinalAuthoringInvocationTerminalV1>();
  const conflicted = (rows: FinalAuthoringInvocationWorkV1[], conflict: unknown) => {
    const value = terminal("refused", rows, [conflict]);
    unstored.add(value);
    return value;
  };
  const unavailable = (rows: FinalAuthoringInvocationWorkV1[], message: string) =>
    terminal("held", rows, [systemDiagnostic(message, "accepted-snapshot-absent")]);
  const contextFor = async (snapshot: ProjectSnapshotV3): Promise<ResolvedDerivationContextV1> => {
    const context = await input.derivationContext(snapshot);
    if (context.id !== snapshot.derivationContextId)
      throw new TypeError("derivation context does not match the bound snapshot");
    return context;
  };

  /**
   * Assess `change` on `snapshot`, recovering a cold basis once. A head that moved from the basis
   * settles `stale`.
   */
  const assess = async (
    snapshot: ProjectSnapshotV3,
    change: BoundProjectChange,
    metadata: PendingRevisionMetadataV1,
    rows: FinalAuthoringInvocationWorkV1[],
  ): Promise<
    | Readonly<{ kind: "attempt"; value: AssessAttempt }>
    | Readonly<{ kind: "terminal"; value: FinalAuthoringInvocationTerminalV1 }>
  > => {
    const settled = (value: FinalAuthoringInvocationTerminalV1) =>
      Object.freeze({ kind: "terminal" as const, value });
    const attempt = (value: AssessAttempt) => Object.freeze({ kind: "attempt" as const, value });
    const moved = (message: string): FinalAuthoringInvocationTerminalV1 | null => {
      const current = input.host.acceptedSnapshot();
      if (current === null) return unavailable(rows, "the current accepted project is unavailable");
      return sameSnapshot(current, snapshot)
        ? null
        : terminal("stale", rows, [basisDriftDiagnostic(message, snapshot, current)]);
    };
    let context: ResolvedDerivationContextV1;
    try {
      context = await contextFor(snapshot);
    } catch (error) {
      // A coded user refusal of the context (a held start's KST_STARTUP_UPGRADE_HELD: the head's configuration is not selected)
      // refuses this invocation.
      if (!isProjectDiagnosticError(error) || error.fault !== "user") throw error;
      return settled(
        terminal("refused", rows, [
          Object.freeze({
            code: error.code,
            fault: error.fault,
            message: error.message,
            repair: error.repair,
          }),
        ]),
      );
    }
    const request = Object.freeze({
      kind: "project-source" as const,
      change,
      derivationContext: context,
      metadata,
    }) as Parameters<ProjectAuthoring["assess"]>[0];
    const assessOnce = async (phase: "assessment" | "reassessment") => {
      const assessed = await input.host.authoring.assess(request, signal);
      try {
        observe(rows, { phase, work: assessed.work });
      } catch (error) {
        if (assessed.kind === "ready" || assessed.kind === "confirmation-required") {
          await releaseExactCandidate(assessed.candidate);
        }
        throw error;
      }
      return assessed;
    };
    const result = await assessOnce("assessment");
    if (result.kind !== "cold-required") return attempt(result);
    const before = moved("the accepted project moved before recovery");
    if (before !== null) return settled(before);
    const recovery = await input.host.recovery.recoverAccepted(
      { snapshot, derivationContext: context, reason: result.reason },
      signal,
    );
    observe(rows, { phase: "recovery", work: recovery.work });
    if (recovery.outcome.kind !== "recovered") {
      return settled(
        terminal(
          "held",
          rows,
          "diagnostics" in recovery.outcome
            ? recovery.outcome.diagnostics
            : [systemDiagnostic("accepted basis recovery did not complete", recovery.outcome.kind)],
        ),
      );
    }
    const during = moved("the accepted project moved during recovery");
    return during !== null ? settled(during) : attempt(await assessOnce("reassessment"));
  };
  /**
   * A submitted change refused because the vendor lock lacks its URL imports (KST_URL_IMPORT_NOT_VENDORED)
   * vendors them before it settles. Once vendoring is accepted the basis moved: the change settles
   * `stale` with KST_URL_IMPORTS_NOW_VENDORED in place of the KST_URL_IMPORT_NOT_VENDORED rows, and the agent submits it again on the new
   * basis. A failure keeps the refusal with the vendoring diagnostics (KST_URL_VENDORING_FAILED) instead.
   */
  const vendoredRefusal = async (result: AssessAttempt): Promise<AssessAttempt> => {
    if (
      input.vendorUrlImports === undefined ||
      result.kind !== "refused" ||
      !("diagnostics" in result)
    )
      return result;
    const urlsOf = (row: unknown): readonly string[] | undefined => {
      const value = row as {
        readonly code?: unknown;
        readonly repair?: { readonly params?: { readonly urls?: unknown } };
      };
      const urls =
        value?.code === "KST_URL_IMPORT_NOT_VENDORED" ? value.repair?.params?.urls : undefined;
      return Array.isArray(urls) && urls.every((url) => typeof url === "string")
        ? (urls as readonly string[])
        : undefined;
    };
    const urls = [...new Set(result.diagnostics.flatMap((row) => urlsOf(row) ?? []))].sort();
    if (urls.length === 0) return result;
    const vendored = await input.vendorUrlImports(urls);
    const kept = result.diagnostics.filter((row) => urlsOf(row) === undefined);
    const diagnostics = Object.freeze([...kept, ...vendored.diagnostics]);
    return (
      vendored.kind === "vendored"
        ? Object.freeze({ kind: "stale", diagnostics, work: result.work })
        : Object.freeze({ ...result, diagnostics })
    ) as typeof result;
  };

  /** Deliver a committed revision; a delivery that throws reports a held source step. */
  const deliver = async (
    accepted: AcceptedProjectRevisionV3,
    paths: readonly string[],
    diagnostics: readonly unknown[],
    rows: FinalAuthoringInvocationWorkV1[],
    guarded = false,
  ): Promise<FinalAuthoringInvocationTerminalV1> => {
    let delivery: FinalAuthoringDeliveryV1;
    let failure: unknown;
    try {
      if (!guarded) await input.authoringGuard?.();
      delivery = ownDelivery(
        accepted,
        await input.delivery.deliver(accepted, signal, (work) => {
          observe(rows, { phase: "delivery", work: Object.freeze({ ...work }) });
        }),
      );
      await input.faults?.afterDelivery?.();
    } catch (error) {
      failure =
        isProjectDiagnosticError(error) && error.code === "KST_SOURCE_SYNC_NOT_APPLICABLE"
          ? sourceSynchronizationNotApplicableRow("accepted delivery")
          : systemDiagnostic(
              `accepted delivery held (${error instanceof Error ? error.message : String(error)})`,
              "accepted-delivery-held",
            );
      delivery = ownDelivery(accepted, {
        sourceSynchronization: {
          kind: "held",
          acceptedHead: accepted.head,
          diagnostics: [failure],
        },
        application: { kind: "none" },
        servedPromotion: { kind: "none" },
      });
    }
    await input.faults?.beforeResponse?.();
    return Object.freeze({
      kind: "accepted",
      accepted,
      paths,
      delivery,
      diagnostics: Object.freeze(
        failure === undefined ? [...diagnostics] : [...diagnostics, failure],
      ),
      work: Object.freeze([...rows]),
    });
  };

  /**
   * The reduced `accepted` answer of an id whose commit history recorded: its revision, the
   * request's module paths whose bytes differ from the revision it succeeded, and no assessment
   * diagnostics. Only the head is delivered again; a revision a later one replaced answers
   * `superseded` without touching the delivery port.
   */
  const fromHistory = async (
    found: Extract<ReturnType<AcceptedProjectHistory["lookupInvocation"]>, { kind: "committed" }>,
    requested: ((path: string) => boolean) | undefined,
    rows: FinalAuthoringInvocationWorkV1[],
  ): Promise<FinalAuthoringInvocationTerminalV1> => {
    const modules = async (selector: AcceptedProjectRevisionV3 | null) => {
      if (selector === null) return new Map<string, Uint8Array>();
      const loaded = await input.history.loadAcceptedRevision({
        acceptedRevisionId: selector.acceptedRevisionId,
        acceptedRecordId: selector.acceptedRecordId,
      });
      observe(rows, { phase: "accepted-lookup", work: loaded.work });
      if (loaded.kind !== "loaded") return loaded;
      return new Map(
        loaded.material.source.files
          .filter((file) => file.kind === "module")
          .map((file) => [file.path, file.bytes] as const),
      );
    };
    const after = await modules(found.accepted);
    if (!(after instanceof Map)) return terminal("reconciling", rows, after.diagnostics);
    const before = await modules(found.previous as AcceptedProjectRevisionV3 | null);
    if (!(before instanceof Map)) return terminal("reconciling", rows, before.diagnostics);
    // Auto-repair may have rewritten modules outside the request: they are not the call's.
    const paths = Object.freeze(
      [...new Set([...before.keys(), ...after.keys()])]
        .filter((path) => {
          if (requested !== undefined && !requested(path)) return false;
          const left = before.get(path);
          const right = after.get(path);
          return left === undefined || right === undefined || !sameBytes(left, right);
        })
        .sort(canonicalBytewiseCompare),
    );
    const acceptedHead = found.accepted.head;
    const undelivered = (
      delivery: FinalAuthoringDeliveryV1 | FinalAuthoringSupersededDeliveryV1,
    ): FinalAuthoringInvocationTerminalV1 =>
      Object.freeze({
        kind: "accepted",
        accepted: found.accepted,
        paths,
        delivery: Object.freeze(delivery),
        diagnostics: Object.freeze([]),
        work: Object.freeze([...rows]),
      });
    const current = input.host.acceptedSnapshot();
    if (
      current !== null &&
      (current.accepted.acceptedRevisionId !== found.accepted.acceptedRevisionId ||
        current.accepted.acceptedRecordId !== found.accepted.acceptedRecordId)
    ) {
      return undelivered({
        sourceSynchronization: Object.freeze({ kind: "superseded", acceptedHead }),
        application: Object.freeze({ kind: "none" }),
        servedPromotion: Object.freeze({ kind: "none" }),
      });
    }
    try {
      await input.authoringGuard?.();
    } catch (error) {
      if (!(error instanceof HistoryStateError && error.reason === "historical-mode")) throw error;
      // A historical view is selected: the head is delivered when latest is selected again. Not
      // kept, so a retry after that delivers.
      const pending = undelivered({
        sourceSynchronization: Object.freeze({ kind: "pending", acceptedHead }),
        application: Object.freeze({ kind: "none" }),
        servedPromotion: Object.freeze({ kind: "pending", acceptedHead }),
      });
      unstored.add(pending);
      return pending;
    }
    return deliver(found.accepted, paths, [], rows, true);
  };

  /** What history says of `id`: a committed revision's answer, `reconciling` while held, or null. */
  const lookedUp = async (
    request: FinalAuthoringRunRequestV1,
    fingerprint: string,
    attachment: string,
    rows: FinalAuthoringInvocationWorkV1[],
  ): Promise<FinalAuthoringInvocationTerminalV1 | null> => {
    const found = input.history.lookupInvocation(request.invocationId);
    if (found.kind === "absent") return null;
    if (found.kind === "held") return terminal("reconciling", rows, found.diagnostics);
    const conflict = identityConflict(fingerprint, attachment, found.key);
    if (conflict !== null) return conflicted(rows, conflict);
    return fromHistory(found, request.requested, rows);
  };

  const commit = async (
    snapshot: ProjectSnapshotV3,
    candidate: Candidate,
    assessment: Assessment,
    paths: readonly string[],
    key: SourceInvocationKeyV1,
    origin: RevisionCommitOriginV1,
    rows: FinalAuthoringInvocationWorkV1[],
  ): Promise<FinalAuthoringInvocationTerminalV1> => {
    const current = input.host.acceptedSnapshot();
    if (current === null || !sameSnapshot(current, snapshot)) {
      await releaseExactCandidate(candidate);
      return current === null
        ? unavailable(rows, "the current accepted project is unavailable")
        : terminal("stale", rows, [
            basisDriftDiagnostic(
              "the accepted project moved from the bound basis",
              snapshot,
              current,
            ),
          ]);
    }
    await input.authoringGuard?.();
    let result;
    try {
      result = await input.host.authoring.commit(
        candidate,
        undefined,
        signal,
        origin,
        undefined,
        key,
      );
      observe(rows, { phase: "commit", work: result.work });
      await input.faults?.afterAuthoringCommit?.();
    } catch (error) {
      await releaseExactCandidate(candidate);
      return terminal("reconciling", rows, [
        systemDiagnostic(
          `authoring commit response was lost (${error instanceof Error ? error.message : String(error)})`,
          "response-lost",
        ),
      ]);
    }
    // A COMMIT whose outcome stayed unknown (KST_HISTORY_WRITE_OUTCOME_UNKNOWN) may be stored: the retry's lookup decides.
    if (
      result.kind === "held" &&
      result.diagnostics.some(
        (row) => (row as { readonly code?: unknown }).code === "KST_HISTORY_WRITE_OUTCOME_UNKNOWN",
      )
    ) {
      return terminal("reconciling", rows, result.diagnostics);
    }
    if (result.kind === "accepted" || result.kind === "held-after-commit") {
      const accepted = result.kind === "accepted" ? result.accepted : result.accepted.accepted;
      validateAcceptedProjectRevisionV3(accepted, assessment);
      return deliver(
        accepted,
        paths,
        [
          ...assessment.diagnostics,
          ...(result.kind === "held-after-commit" ? result.diagnostics : []),
        ],
        rows,
      );
    }
    const diagnostics =
      "diagnostics" in result
        ? result.diagnostics
        : [systemDiagnostic(`authoring commit ended ${result.kind}`, result.kind)];
    return terminal(
      result.kind === "stale" || result.kind === "cancelled" || result.kind === "held"
        ? result.kind
        : "refused",
      rows,
      diagnostics,
    );
  };

  /** Plan, assess and commit a call history has not recorded. */
  const fresh = async (
    request: FinalAuthoringRunRequestV1,
    key: SourceInvocationKeyV1,
    rows: FinalAuthoringInvocationWorkV1[],
  ): Promise<FinalAuthoringInvocationTerminalV1> => {
    await input.authoringGuard?.();
    const snapshot = input.host.acceptedSnapshot();
    if (snapshot === null) return unavailable(rows, "authoring requires an accepted snapshot");
    const metadata = captureMilestoneAssignmentV1(
      request.metadata ?? {},
      (await input.readDefaultMilestoneId?.()) ?? null,
    );
    const plan = await request.plan(snapshot);
    if (plan.kind === "unchanged")
      return Object.freeze({ kind: "unchanged", snapshot, work: Object.freeze([...rows]) });
    if (plan.kind !== "changes") return terminal(plan.kind, rows, plan.diagnostics);
    const change = canonicalProjectChange({
      kind: "source-change",
      version: 1,
      basis: snapshot,
      changes: plan.changes,
    }) as BoundProjectChange;
    const paths = Object.freeze(
      plan.changes.map((item) => item.path).sort(canonicalBytewiseCompare),
    );
    const assessed = await assess(snapshot, change, metadata, rows);
    if (assessed.kind === "terminal") return assessed.value;
    const result = await vendoredRefusal(assessed.value);
    if (result.kind === "unchanged")
      return Object.freeze({ kind: "unchanged", snapshot, work: Object.freeze([...rows]) });
    if (result.kind === "refused")
      return terminal(
        "refused",
        rows,
        "assessment" in result ? result.assessment.assessment.diagnostics : result.diagnostics,
      );
    if (result.kind === "stale" || result.kind === "cancelled" || result.kind === "held")
      return terminal(
        result.kind,
        rows,
        "diagnostics" in result
          ? result.diagnostics
          : [systemDiagnostic(`authoring assessment ${result.kind}`, result.kind)],
      );
    if (result.kind === "cold-required")
      return terminal("held", rows, [
        systemDiagnostic("authoring remained cold after explicit recovery", "recovery-incomplete"),
      ]);
    if (result.kind !== "ready" && result.kind !== "confirmation-required")
      return terminal("refused", rows, [
        systemDiagnostic(`authoring assessment ended ${String(result.kind)}`, result.kind),
      ]);
    const assessment = result.candidate.gate.assessment;
    if (
      (result.kind === "confirmation-required") !==
      (assessment.outcome === "confirmation-required")
    ) {
      await releaseExactCandidate(result.candidate);
      return terminal("held", rows, [
        systemDiagnostic("assessment arm and proof disagree", "assessment-mismatch"),
      ]);
    }
    if (assessment.outcome === "confirmation-required") {
      // Nothing parks: the candidate is released now, and the call answers without a hold.
      const released = await abandonProjectAuthoringAttemptV1(
        input.host.authoring,
        result.candidate,
      );
      if (released.kind === "held")
        return terminal(
          "held",
          rows,
          released.diagnostics?.length
            ? released.diagnostics
            : [systemDiagnostic("assessed candidate cleanup was held", "attempt-release-held")],
        );
      return Object.freeze({
        kind: "confirmation-required",
        snapshot,
        assessment,
        work: Object.freeze([...rows]),
      });
    }
    // An MCP call is the agent's; a direct one is a person's (`karst reprint`), as Helm's are.
    const origin = request.transport === "mcp" ? "agent" : "studio";
    return commit(snapshot, result.candidate, assessment, paths, key, origin, rows);
  };

  /** A throw: a commit history recorded under the id answers from it; else the call is held. */
  const caught = async (
    request: FinalAuthoringRunRequestV1,
    fingerprint: string,
    attachment: string,
    rows: FinalAuthoringInvocationWorkV1[],
    error: unknown,
  ): Promise<FinalAuthoringInvocationTerminalV1> => {
    try {
      const found = await lookedUp(request, fingerprint, attachment, rows);
      if (found !== null) return found;
    } catch (lookup) {
      return terminal("reconciling", rows, [
        systemDiagnostic(
          `authoring invocation outcome is unknown (${lookup instanceof Error ? lookup.message : String(lookup)})`,
          "response-lost",
        ),
      ]);
    }
    if (error instanceof HistoryStateError) {
      return terminal("refused", rows, [
        Object.freeze({
          code: error.code,
          fault: error.fault,
          message: error.message,
          repair: error.repair,
        }),
      ]);
    }
    // A browser storage-folder write that did not commit reports the coded storage cause.
    return terminal("held", rows, [
      storageFolderDiagnostic(error) ??
        systemDiagnostic(
          `authoring invocation operation held (${error instanceof Error ? error.message : String(error)})`,
          "operation-held",
        ),
    ]);
  };

  return Object.freeze({
    run: (request: FinalAuthoringRunRequestV1) => {
      const owned = Object.freeze({
        ...request,
        requestBytes: Uint8Array.from(request.requestBytes),
      });
      return serialProject(async () => {
        const rows: FinalAuthoringInvocationWorkV1[] = [];
        const id = owned.invocationId;
        const fingerprint = authoringInvocationRequestFingerprint(owned.requestBytes);
        const attachment = `engine:${owned.toolName}/${owned.transport}`;
        const held = answered.get(id);
        if (held !== undefined) {
          const conflict = identityConflict(fingerprint, attachment, held);
          return conflict === null ? held.result : conflicted(rows, conflict);
        }
        let result: FinalAuthoringInvocationTerminalV1;
        try {
          const known = await lookedUp(owned, fingerprint, attachment, rows);
          if (known !== null) result = known;
          else {
            // Only a new call meets the caller's guard: an answered id keeps its one answer.
            const refusal = await owned.refuseNew?.();
            if (refusal != null) {
              const refused = terminal("refused", rows, refusal);
              unstored.add(refused);
              return refused;
            }
            result = await fresh(owned, { invocationId: id, attachment, fingerprint }, rows);
          }
        } catch (error) {
          result = await caught(owned, fingerprint, attachment, rows, error);
        }
        if (
          result.kind !== "held" &&
          result.kind !== "cancelled" &&
          result.kind !== "reconciling" &&
          !unstored.has(result)
        )
          answered.set(id, Object.freeze({ fingerprint, attachment, result }));
        return result;
      });
    },
    runHistoryControl: <T>(operation: () => Promise<T>) => serialProject(operation),
    dispose: () => {
      disposalPromise ??= serialProject(async () => {
        const released = await disposeProjectAuthoringAttemptsV1(input.host.authoring);
        if (released.some((release) => release.kind === "held")) {
          throw new FinalAuthoringAttemptDisposalError(released);
        }
        return released;
      });
      return disposalPromise;
    },
  });
}
