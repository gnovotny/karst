import type { AdmissionConfigurationV1 } from "@karst/nf-core";
import type {
  CompleteCanonicalProjectAssetsV1,
  NativeAcceptedProjectHistory,
  ProjectAuthoring,
  ResolvedDerivationContextV1,
  ProjectSnapshotV3,
} from "@karst/authoring/project-session";
import {
  abandonProjectAuthoringAttemptV1,
  sameAdmissionConfigurationV1,
  type AcceptedProjectRevisionV3,
} from "@karst/authoring/project-session";
import {
  isProjectDependencyPath,
  type CompleteCanonicalProjectSourceV1,
  type ProjectDependencyFileV1,
} from "@karst/atlas";
import type {
  LibraryChangeV1,
  RevisionCommitOriginV1,
} from "@karst/authoring/project-history-metadata";
import type { CandidateKeyWire, ProjectInspectDiagnostic } from "./control-protocol.js";
import type { ProjectAuthoringHostV2 } from "./project-authoring-host.js";
import type { CapturedProjectWorkspace, ProjectSourceStores } from "./bootstrap.js";
import { refuseUnansweredShapeRenamesV1 } from "./project-shape-rename-admission.js";
import type { ProjectShapeRenameAssessmentV1 } from "./project-shape-misfits.js";

/** A partition change whose library is not known names both, as a swap does. */
export const LIBRARY_CHANGE_UNKNOWN: readonly LibraryChangeV1[] = Object.freeze([
  "helm",
  "catalog",
]);

/**
 * A start's or `karst upgrade`'s successor origin. Edits made in the folder while stopped (a
 * source or asset path other than a dependency file) or a `karst.config.json` edit are `folder`.
 * Otherwise a changed derivation context is `karst`, titled "Karst updated", with the dependency
 * files Karst wrote beside it, and a changed library link alone is `library`.
 */
export function upgradeOriginV1(
  candidate: Parameters<ProjectAuthoring["commit"]>[0],
  change: {
    readonly contextChanged: boolean;
    readonly configurationChanged: boolean;
    readonly libraryChanged: boolean;
  },
): Extract<RevisionCommitOriginV1, "karst" | "library" | "folder"> {
  const request = candidate.prepared.occurrenceRequest;
  if (
    change.configurationChanged ||
    request.kind !== "successor" ||
    request.sourceDelta.mutations.some((mutation) => !isProjectDependencyPath(mutation.path)) ||
    request.assetDelta.mutations.length > 0
  )
    return "folder";
  if (change.contextChanged) return "karst";
  return change.libraryChanged ? "library" : "folder";
}

type PathBytes = readonly { readonly path: string; readonly bytes: Uint8Array }[];

function samePathBytes(left: PathBytes, right: PathBytes): boolean {
  return (
    left.length === right.length &&
    left.every((file, index) => {
      const other = right[index]!;
      // `Buffer.compare` reads both without a copy.
      return (
        file.path === other.path &&
        file.bytes.byteLength === other.bytes.byteLength &&
        Buffer.compare(file.bytes, other.bytes) === 0
      );
    })
  );
}

/** Equal authored files and assets; both sides are canonical, so in path order. */
function sameAuthoredContent(
  left: {
    readonly source: CompleteCanonicalProjectSourceV1;
    readonly assets: CompleteCanonicalProjectAssetsV1;
  },
  right: {
    readonly source: CompleteCanonicalProjectSourceV1;
    readonly assets: CompleteCanonicalProjectAssetsV1;
  },
): boolean {
  return (
    samePathBytes(left.source.files, right.source.files) &&
    samePathBytes(left.assets.assets, right.assets.assets)
  );
}

/** A folder capture a newer save superseded before commit: nothing was committed. */
export class StartupCaptureStaleError extends Error {
  constructor(readonly outcome: { readonly kind: string }) {
    super(`the folder changed during the startup admission (${outcome.kind})`);
    this.name = "StartupCaptureStaleError";
  }
}

/**
 * A start's candidate asks for the person's confirmation (`admission.confirmations`), which the
 * start itself cannot wait for: a folder start parks, and its repair loop asks.
 */
export class StartupConfirmationRequiredError extends Error {
  constructor(readonly reasons: readonly string[]) {
    super(`the startup admission asks for a confirmation (${reasons.join(", ")})`);
    this.name = "StartupConfirmationRequiredError";
  }
}

/**
 * A held repair candidate's request for the person's confirmation, in the shape a running folder
 * save's request has (`karst confirm` takes `assessmentId` as its `patchId`, with `candidateKey`).
 */
export interface StartupConfirmationRequestV1 {
  readonly assessmentId: `aa2_b3:${string}`;
  readonly reasons: readonly string[];
  readonly candidateKey: CandidateKeyWire;
}

/** How a confirmed held repair attempt ended. */
export type HeldStartConfirmationOutcomeV1<Accepted> =
  | { readonly kind: "accepted"; readonly accepted: Accepted }
  /** The folder changed after the request, or it was answered or withdrawn already. */
  | { readonly kind: "stale" }
  | { readonly kind: "refused"; readonly error: unknown };

/** A held repair attempt's wait for the person's answer; null when the request was withdrawn. */
export type StartupConfirmationWaitV1 = (
  request: StartupConfirmationRequestV1,
  signal: AbortSignal,
) => Promise<StartupConfirmationV1 | null>;

type StartupConfirmationV1 = NonNullable<
  Parameters<ProjectAuthoringHostV2["authoring"]["commit"]>[1]
>;

/** A held repair's open confirmation request. */
export interface HeldStartConfirmationPendingV1<Accepted> {
  readonly request: StartupConfirmationRequestV1;
  /**
   * `karst confirm`: the request's `patchId` (its assessment id) and candidate key. A request for
   * another candidate is `stale` and leaves this one waiting; the matching one resolves once the
   * confirmed attempt ends.
   */
  answer(confirm: {
    readonly patchId: string;
    readonly candidateKey: CandidateKeyWire;
  }): Promise<HeldStartConfirmationOutcomeV1<Accepted>>;
}

/** The same candidate: the workspace revision, the accepted head and the derivation context. */
export function sameCandidateKeyWire(left: CandidateKeyWire, right: CandidateKeyWire): boolean {
  return (
    left.derivationFingerprint === right.derivationFingerprint &&
    left.workspace.attachmentId === right.workspace.attachmentId &&
    left.workspace.bindingIncarnation === right.workspace.bindingIncarnation &&
    left.workspace.generation === right.workspace.generation &&
    left.workspace.contentId === right.workspace.contentId &&
    left.head.sessionId === right.head.sessionId &&
    left.head.walEpoch === right.head.walEpoch &&
    left.head.seq === right.head.seq &&
    left.head.projectId === right.head.projectId
  );
}

/**
 * Whether a startup admission's failure holds a folder start for repair: an assessment refusal
 * (the source does not pass), a capture a newer save superseded, or a candidate that asks for a
 * confirmation. Anything else is a Karst or system fault and is reported as one, with no hold.
 */
export function isRepairableStartupRefusal(
  error: unknown,
): error is
  | { readonly kind: "refused"; readonly diagnostics: readonly unknown[] }
  | StartupCaptureStaleError
  | StartupConfirmationRequiredError {
  return (
    error instanceof StartupCaptureStaleError ||
    error instanceof StartupConfirmationRequiredError ||
    isStartupAssessmentRefusal(error)
  );
}

/** A startup re-check's refused assessment, as `admitProjectStartupConfigurationV1` throws it. */
export function isStartupAssessmentRefusal(
  error: unknown,
): error is { readonly kind: "refused"; readonly diagnostics: readonly unknown[] } {
  return (
    typeof error === "object" &&
    error !== null &&
    Reflect.get(error, "kind") === "refused" &&
    Array.isArray(Reflect.get(error, "diagnostics"))
  );
}

/** Runs one operation at a time, in call order. */
export type RepairSectionV1 = <T>(run: () => Promise<T>) => Promise<T>;

/** The section a held start's repair attempts and its dependency changes take in turn. */
export function createRepairSectionV1(): RepairSectionV1 {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(run: () => Promise<T>): Promise<T> => {
    const result = tail.then(run);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

function headMovedError(): TypeError {
  return new TypeError("the accepted head moved under a held start's repair; restart to repair");
}

/** A standing start hold as a dependency change sees it. */
export interface HeldStartDependencyGateV1 {
  /** Whether a change against the head `head` still answers the hold (no repair committed). */
  repairing(head: string | undefined): boolean;
  /** Withdraws a repair attempt's confirmation wait, so the attempt leaves the repair section. */
  interrupt(): void;
  /** Settles once the start stopped waiting on the hold. */
  readonly ended: Promise<unknown>;
}

/**
 * Resolves once no held start is resuming a repair: none stands, or its repair is still open. A
 * start whose repair committed or was handed over is waited on until it ended, so a dependency
 * change that waits here before its transaction turn moves no head under the start's recovery.
 */
export async function heldStartSettledV1(input: {
  readonly standing: () => HeldStartDependencyGateV1 | undefined;
  readonly acceptedRecord: () => string | undefined;
}): Promise<void> {
  for (;;) {
    const start = input.standing();
    if (start === undefined || start.repairing(input.acceptedRecord())) return;
    await start.ended.catch(() => undefined);
    endedStarts.add(start);
    // A start that ended still standing (unreachable by construction) is not waited on again.
    if (input.standing() === start) return;
  }
}

/** Starts whose `ended` settled: a change passes them unheld instead of yielding its turn again. */
const endedStarts = new WeakSet<HeldStartDependencyGateV1>();

/**
 * Runs a dependency change's gate section (`exclusive`) against a held start. While the hold can
 * still be repaired, the change interrupts the repair and holds the repair section across the
 * gate, so it never commits between a repair's assessment and its commit, and the loop reads its
 * outcome before the moved head. Once a repair committed or was handed over, a change that can
 * leave its transaction turn throws `resumed()` instead of running the gate: committing then moves
 * the head under the start's recovery, and waiting here holds the turn that vendoring for a
 * resumed save needs (the caller waits in `heldStartSettledV1`, outside the turn, and takes a new
 * one). One that cannot (vendoring, restore) runs unheld. With no hold standing it runs at once.
 * The section is taken outside the gate: a repair attempt's own assessment and commit are gate
 * mutations.
 */
export async function heldStartDependencyExclusiveV1<T>(input: {
  readonly standing: () => HeldStartDependencyGateV1 | undefined;
  readonly acceptedRecord: () => string | undefined;
  readonly section: RepairSectionV1;
  readonly exclusive: () => Promise<T>;
  /** The signal a change that can leave its turn throws once a repair committed. */
  readonly resumed?: () => Error;
}): Promise<T> {
  for (;;) {
    const start = input.standing();
    if (start === undefined) return input.exclusive();
    if (!start.repairing(input.acceptedRecord())) {
      if (input.resumed !== undefined && !endedStarts.has(start)) throw input.resumed();
      return input.exclusive();
    }
    start.interrupt();
    const ran = await input.section(async () =>
      input.standing() === start && start.repairing(input.acceptedRecord())
        ? { value: await input.exclusive() }
        : undefined,
    );
    if (ran !== undefined) return ran.value;
  }
}

/** The work of a commit a held repair answered before it ran. */
const NO_ATTEMPT_WORK = Object.freeze({
  nativeInput: Object.freeze([]),
  preparation: Object.freeze([]),
  history: Object.freeze([]),
  gate: Object.freeze([]),
  settlement: Object.freeze([]),
  stylePublication: Object.freeze([]),
  deliveryPublication: Object.freeze([]),
});

/**
 * A held history-sourced repair's authoring over `shaped`: each assessment and each commit holds
 * `section`, and a candidate commits only under the dependency state (`state`) it was assessed
 * under. Assessed under an earlier state, its commit answers the hold's rows while the hold stands
 * (`hold`), so the next draft edit is assessed under the kept dependencies, and answers `stale`
 * once a dependency change lifted the hold, as a commit on a moved basis does. Any other commit
 * takes the ordinary path. The caller binds the attempt lifecycle.
 */
export function sectionedHeldRepairAuthoringV1(input: {
  readonly shaped: ProjectAuthoring;
  readonly section: RepairSectionV1;
  readonly state: () => number;
  readonly hold: () => unknown;
}): ProjectAuthoring {
  const { shaped, section } = input;
  /** The dependency state each candidate was assessed under. */
  const assessedUnder = new WeakMap<object, number>();
  return Object.freeze<ProjectAuthoring>({
    ...(shaped.configureOperations === undefined
      ? {}
      : {
          configureOperations: (
            service: Parameters<NonNullable<ProjectAuthoring["configureOperations"]>>[0],
          ) => shaped.configureOperations!(service),
        }),
    assess: (request, signal) =>
      section(async () => {
        const state = input.state();
        const assessed = await shaped.assess(request, signal);
        if ("candidate" in assessed) assessedUnder.set(assessed.candidate, state);
        return assessed;
      }),
    commit: (candidate, confirmation, signal, origin, revisionMetadata, invocation, overlap) =>
      section(async () => {
        if (assessedUnder.get(candidate) === input.state())
          return shaped.commit(
            candidate,
            confirmation,
            signal,
            origin,
            revisionMetadata,
            invocation,
            overlap,
          );
        const hold = input.hold();
        return hold === undefined
          ? Object.freeze({
              kind: "stale" as const,
              stage: "basis" as const,
              work: NO_ATTEMPT_WORK,
            })
          : Object.freeze({
              kind: "held" as const,
              stage: "basis" as const,
              diagnostics: Object.freeze(Reflect.get(hold as object, "diagnostics") as unknown[]),
              work: NO_ATTEMPT_WORK,
            });
      }),
  });
}

/**
 * The capture loop of a held folder start. Each folder observation captures the folder once the
 * running attempt ends (observations during it coalesce into one capture); a capture equal to
 * the last refused content is not assessed again. A capture is admitted as the start would admit
 * it: a refusal is reported through `refusedAttempt` and becomes the content to skip, a capture a
 * newer save superseded is captured again, and the first committed upgrade resolves. A failed
 * capture or a failed attempt that is no refusal is reported and waits for the next observation,
 * which may retry the same content. Each attempt holds `section`, the repair section a dependency
 * change admitted while held (`external`) holds too, so no change installs a new dependency state
 * between an attempt's assessment and its commit. A change interrupts the repair first (a waiting
 * confirmation is withdrawn), and its outcome is read wherever the loop reads the head: one that
 * hands the hold the current head (its commit, or the head itself) ends the loop with it, and one
 * that keeps a new dependency state makes the last refused content worth assessing again. A head
 * that moves under the loop otherwise (an attempt that committed and then failed, a hand-over the
 * head is not, a revision no change handed over) ends it with an error: the loop assessed against
 * the head it started from. Aborting `signal` ends the loop once the running attempt ends.
 *
 * A candidate that asks for a confirmation waits for it, as a running folder save does: `awaiting`
 * publishes the request and withdraws it (null) when the wait ends. The person's answer commits it;
 * the next folder observation withdraws it, and the newer capture is admitted instead.
 */
export async function repairHeldFolderStartV1<Accepted>(input: {
  /** The content the start refused; absent when the start refused no capture. */
  readonly refused?: Pick<CapturedProjectWorkspace, "source" | "assets">;
  /** Calls `changed` on each folder observation; returns the unsubscribe. */
  readonly observe: (changed: () => void) => () => void;
  readonly capture: (signal: AbortSignal) => Promise<CapturedProjectWorkspace>;
  readonly admit: (
    capture: CapturedProjectWorkspace,
    signal: AbortSignal,
    awaitConfirmation: StartupConfirmationWaitV1,
  ) => Promise<Accepted>;
  /** The accepted head's record id now. */
  readonly acceptedRecord: () => string | undefined;
  /** The record id of a revision a dependency change hands over. */
  readonly recordOf: (accepted: Accepted) => string | undefined;
  /** The repair section each attempt holds (`createRepairSectionV1`); absent, none is shared. */
  readonly section?: RepairSectionV1;
  /**
   * Subscribes to the dependency changes admitted while held; returns the unsubscribe. A change
   * calls `interrupt` before it waits for the repair section, then `changed` inside it, before it
   * can commit, with its outcome: the revision it hands the hold, `"reassess"` when it kept a new
   * dependency state without one, or undefined. The outcome settles before the change leaves the
   * section.
   */
  readonly external?: (listener: {
    interrupt(): void;
    changed(outcome: Promise<Accepted | "reassess" | undefined>): void;
  }) => () => void;
  readonly refusedAttempt: (error: unknown) => void;
  /**
   * Publishes a confirmation request, or ends it (null): `answered` when `karst confirm` took it,
   * otherwise it was withdrawn (a newer save, a close).
   */
  readonly awaiting?: (
    pending: HeldStartConfirmationPendingV1<Accepted> | null,
    answered?: boolean,
  ) => void;
  readonly signal: AbortSignal;
}): Promise<Accepted> {
  const { signal } = input;
  const head = input.acceptedRecord();
  const headMoved = () => input.acceptedRecord() !== head;
  let dirty = true;
  let wake: (() => void) | undefined;
  /** Ends an open confirmation wait: a newer save withdraws its request. */
  let withdraw: (() => void) | undefined;
  /** Reports how a confirmed attempt ended to the person who confirmed it. */
  let ended: ((outcome: HeldStartConfirmationOutcomeV1<Accepted>) => void) | undefined;
  const unsubscribe = input.observe(() => {
    dirty = true;
    wake?.();
    withdraw?.();
  });
  /** The dependency changes admitted while held whose outcomes the loop has not read. */
  const pending: Promise<Accepted | "reassess" | undefined>[] = [];
  const interrupted = () => {
    dirty = true;
    wake?.();
    withdraw?.();
  };
  const unsubscribeExternal =
    input.external?.({
      interrupt: interrupted,
      changed: (outcome) => {
        void outcome.catch(() => undefined);
        pending.push(outcome);
        interrupted();
      },
    }) ?? (() => undefined);
  const section: RepairSectionV1 = input.section ?? ((run) => run());
  /**
   * The revision a dependency change handed over, which must be the head; a kept state clears the
   * content to skip.
   */
  const handedOver = async (): Promise<Accepted | undefined> => {
    while (pending.length > 0) {
      const outcome = await pending.shift()!.catch(() => undefined);
      if (outcome === "reassess") last = undefined;
      else if (outcome !== undefined) {
        if (input.recordOf(outcome) !== input.acceptedRecord()) throw headMovedError();
        return outcome;
      }
    }
    return undefined;
  };
  const awaitConfirmation: StartupConfirmationWaitV1 = (request, attemptSignal) => {
    if (dirty || attemptSignal.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (answer: StartupConfirmationV1 | null) => {
        if (settled) return;
        settled = true;
        withdraw = undefined;
        attemptSignal.removeEventListener("abort", aborted);
        input.awaiting?.(null, answer !== null);
        resolve(answer);
      };
      const aborted = () => finish(null);
      withdraw = aborted;
      attemptSignal.addEventListener("abort", aborted);
      input.awaiting?.(
        Object.freeze({
          request,
          answer: (confirm: Parameters<HeldStartConfirmationPendingV1<Accepted>["answer"]>[0]) =>
            settled ||
            confirm.patchId !== request.assessmentId ||
            !sameCandidateKeyWire(confirm.candidateKey, request.candidateKey)
              ? Promise.resolve(Object.freeze({ kind: "stale" as const }))
              : new Promise<HeldStartConfirmationOutcomeV1<Accepted>>((report) => {
                  ended = report;
                  finish(
                    Object.freeze({
                      assessmentId: request.assessmentId,
                      confirmationId: confirm.patchId,
                    }),
                  );
                }),
        }),
      );
    });
  };
  const aborted = (): void => wake?.();
  signal.addEventListener("abort", aborted);
  let last = input.refused;
  try {
    for (;;) {
      if (signal.aborted) throw signal.reason;
      if (!dirty) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
        continue;
      }
      const external = await handedOver();
      if (external !== undefined) return external;
      if (signal.aborted) throw signal.reason;
      dirty = false;
      let capture: CapturedProjectWorkspace;
      try {
        capture = await input.capture(signal);
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        input.refusedAttempt(error);
        continue;
      }
      const handed = await handedOver();
      if (handed !== undefined) return handed;
      if (last !== undefined && sameAuthoredContent(capture, last)) continue;
      if (headMoved()) throw headMovedError();
      try {
        // One gate mutation: no dependency change runs between its assessment and its commit.
        const attempt = await section(
          async (): Promise<{ readonly handed: Accepted } | { readonly accepted: Accepted }> => {
            const handedMeanwhile = await handedOver();
            if (handedMeanwhile !== undefined) return { handed: handedMeanwhile };
            if (headMoved()) throw headMovedError();
            return { accepted: await input.admit(capture, signal, awaitConfirmation) };
          },
        );
        if ("handed" in attempt) return attempt.handed;
        const { accepted } = attempt;
        ended?.(Object.freeze({ kind: "accepted", accepted }));
        return accepted;
      } catch (error) {
        ended?.(
          Object.freeze(
            error instanceof StartupCaptureStaleError
              ? { kind: "stale" as const }
              : { kind: "refused" as const, error },
          ),
        );
        ended = undefined;
        if (signal.aborted) throw signal.reason;
        if (headMoved()) throw error;
        if (error instanceof StartupCaptureStaleError) {
          dirty = true;
          continue;
        }
        // Only content the assessment judged is skipped; a fault retries on the next observation.
        if (isStartupAssessmentRefusal(error)) last = capture;
        input.refusedAttempt(error);
      }
    }
  } finally {
    unsubscribe();
    unsubscribeExternal();
    signal.removeEventListener("abort", aborted);
  }
}

/** Admit changed startup settings or installed authority with exact saved source. */
export async function admitProjectStartupConfigurationV1(input: {
  readonly history: NativeAcceptedProjectHistory;
  readonly host: ProjectAuthoringHostV2;
  readonly configuration: AdmissionConfigurationV1;
  readonly context: (snapshot: ProjectSnapshotV3) => Promise<ResolvedDerivationContextV1>;
  readonly signal: AbortSignal;
  /**
   * Drift already established by the installation owner before recovery: the start upgrades even
   * under an equal context, since a partition change keeps the context and changes only the link.
   */
  readonly installedAuthorityChanged?: true;
  readonly workspace?: {
    readonly capture: CapturedProjectWorkspace;
    readonly snapshotter: ProjectSourceStores["snapshotter"];
  };
  /**
   * The capture is a held start's repair candidate: the start already proved the accepted source
   * refuses in this context, so it is not re-checked alone.
   */
  readonly repair?: true;
  /**
   * A held start's installed dependency files when they are not the head's (its session kept a
   * dependency change no revision records): a repair candidate records them.
   */
  readonly dependencies?: readonly ProjectDependencyFileV1[];
  /**
   * The project's rename questions. A start or a held repair save cannot answer them: a candidate
   * that leaves one open is refused, coded, with the `separate-saves` way (D6).
   */
  readonly shapeRenames?: ProjectShapeRenameAssessmentV1;
  /**
   * A held repair's wait for the person's confirmation of a candidate that asks for one
   * (`admission.confirmations`, D6). Absent at the start, which then throws
   * StartupConfirmationRequiredError so a folder start parks and its repair loop asks.
   */
  readonly awaitConfirmation?: StartupConfirmationWaitV1;
}) {
  const { history, configuration, context, signal } = input;
  const host: ProjectAuthoringHostV2 =
    input.shapeRenames === undefined
      ? input.host
      : {
          ...input.host,
          authoring: refuseUnansweredShapeRenamesV1({
            host: input.host,
            shapeRenames: input.shapeRenames,
            ways: ["separate-saves"],
          }),
        };
  const accepted = history.accepted();
  if (accepted === null) throw new TypeError("configuration admission has no accepted basis");
  if (
    input.installedAuthorityChanged !== true &&
    sameAdmissionConfigurationV1(accepted.admissionConfiguration, configuration)
  )
    return accepted;
  const snapshot = host.acceptedSnapshot();
  if (snapshot === null) throw new TypeError("startup admission requires an accepted basis");
  const selectedContext = await context(snapshot);
  // Drift under an equal context and configuration is a partition change alone: a library revision.
  // Which library changed is not known, so it names both, as a swap does.
  const libraryChange =
    sameAdmissionConfigurationV1(accepted.admissionConfiguration, configuration) &&
    snapshot.derivationContextId === selectedContext.id
      ? LIBRARY_CHANGE_UNKNOWN
      : undefined;
  const loaded = await history.loadAcceptedRevision(snapshot.accepted);
  if (loaded.kind !== "loaded") throw loaded;
  if (!sameAdmissionConfigurationV1(selectedContext.admissionConfiguration, configuration)) {
    throw new TypeError("configuration admission context differs from requested configuration");
  }
  // Start installed the accepted dependency files; files edited on disk are
  // the running service's observed change, with approval, so the upgrade records the accepted ones,
  // or a held start's installed ones once its session kept a dependency change.
  const capture = input.workspace?.capture;
  const installed = input.dependencies ?? loaded.material.source.dependencies;
  const assess = (
    source: CompleteCanonicalProjectSourceV1,
    assets: CompleteCanonicalProjectAssetsV1,
  ) =>
    host.authoring.assess(
      {
        kind: "project-upgrade",
        snapshot,
        source,
        assets,
        derivationContext: selectedContext,
        ...(libraryChange === undefined ? {} : { libraryChange }),
        // Without installed-authority drift the preparer keeps the admitted facts for the first save.
        // An installed-authority start recovers the new head after this, as a release upgrade does.
        ...(input.installedAuthorityChanged === true
          ? {}
          : { startupConfiguration: true as const }),
      },
      signal,
    );
  let assessed = await assess(
    capture === undefined
      ? loaded.material.source
      : installed === undefined
        ? capture.source
        : Object.freeze({ ...capture.source, dependencies: installed }),
    (capture ?? loaded.material).assets,
  );
  // A refused folder capture that differs from the accepted source holds the author's save: the
  // accepted source is admitted alone, so the start serves it, and the folder binding gates the
  // save after the start like any other save. A refusal of the accepted source too keeps the
  // capture's refusal, which names the folder the person repairs.
  let admittedCapture = capture !== undefined;
  if (
    assessed.kind === "refused" &&
    capture !== undefined &&
    input.repair !== true &&
    !sameAuthoredContent(capture, loaded.material)
  ) {
    const acceptedOnly = await assess(loaded.material.source, loaded.material.assets);
    if (acceptedOnly.kind === "ready") {
      assessed = acceptedOnly;
      admittedCapture = false;
    } else if ("candidate" in acceptedOnly)
      await abandonProjectAuthoringAttemptV1(host.authoring, acceptedOnly.candidate);
  }
  if (assessed.kind !== "ready") {
    if (assessed.kind === "refused" && "assessment" in assessed) {
      throw Object.freeze({
        ...assessed,
        diagnostics: Object.freeze(
          assessed.assessment.assessment.diagnostics.map((row) =>
            Object.freeze({
              code: row.code,
              fault: row.fault,
              message: `configuration admission ${row.code}`,
              repair: Object.freeze({
                id: row.repairId,
                params: Object.freeze(
                  Object.fromEntries(row.params.map((param) => [param.key, param.value])),
                ),
              }),
            }),
          ),
        ),
      });
    }
    if (assessed.kind !== "confirmation-required") throw assessed;
  }
  // A candidate that asks for a confirmation waits for the person's answer, as a running folder
  // save does; a withdrawn request (a newer save) makes the capture stale.
  let confirmation: StartupConfirmationV1 | undefined;
  if (assessed.kind === "confirmation-required") {
    const gate = assessed.candidate.gate;
    const reasons = gate.kind === "confirmation-required" ? gate.assessment.reasons : [];
    if (input.awaitConfirmation === undefined || capture === undefined || !admittedCapture) {
      await abandonProjectAuthoringAttemptV1(host.authoring, assessed.candidate);
      throw new StartupConfirmationRequiredError(reasons);
    }
    const answer = await input.awaitConfirmation(
      Object.freeze({
        assessmentId: gate.assessment.assessmentId,
        reasons,
        candidateKey: Object.freeze({
          workspace: Object.freeze({ ...capture.revision.ref }),
          head: Object.freeze({ ...snapshot.head }),
          derivationFingerprint: selectedContext.id,
        }),
      }),
      signal,
    );
    if (answer === null) {
      await abandonProjectAuthoringAttemptV1(host.authoring, assessed.candidate);
      throw new StartupCaptureStaleError({ kind: "withdrawn" });
    }
    confirmation = answer;
  }
  if (admittedCapture && input.workspace !== undefined) {
    const current = await input.workspace.snapshotter.verifyCurrent(
      input.workspace.capture.revision,
      signal,
    );
    if (current.outcome.kind !== "current") {
      await abandonProjectAuthoringAttemptV1(host.authoring, assessed.candidate);
      // A newer save, or a scan that found the folder mid-save, makes the capture stale; any other
      // outcome (a held, cancelled or failed verification) is a fault.
      if (
        current.outcome.kind === "changed" ||
        (current.outcome.kind === "transient-failure" &&
          Reflect.get(current.outcome, "reason") === "unstable-snapshot")
      )
        throw new StartupCaptureStaleError(current.outcome);
      throw current.outcome;
    }
  }
  // A held start's repair is the folder's save.
  const origin: RevisionCommitOriginV1 =
    input.repair === true
      ? "folder"
      : upgradeOriginV1(assessed.candidate, {
          contextChanged: snapshot.derivationContextId !== selectedContext.id,
          configurationChanged: !sameAdmissionConfigurationV1(
            accepted.admissionConfiguration,
            configuration,
          ),
          libraryChanged: libraryChange !== undefined,
        });
  const committed = await host.authoring.commit(assessed.candidate, confirmation, signal, origin);
  // Held after commit fails the start with its coded diagnostics. History holds the revision,
  // so the next start finds its configuration equal to the request and returns early.
  if (committed.kind === "held-after-commit") throw committed;
  if (committed.kind !== "accepted") {
    const reconciled = await history.lookupAcceptedAssessment(assessed.candidate.gate.assessment);
    if (
      reconciled.kind !== "accepted" ||
      !sameAdmissionConfigurationV1(reconciled.value.admissionConfiguration, configuration)
    )
      throw committed;
  }
  // Accepted history reconciles uncertain outcomes; its head is stored.
  const settled = history.accepted();
  if (
    settled === null ||
    !sameAdmissionConfigurationV1(settled.admissionConfiguration, configuration)
  ) {
    throw new TypeError("durable configuration admission did not select the requested closure");
  }
  const settledSnapshot: ProjectSnapshotV3 = Object.freeze({
    revision: 3,
    accepted: {
      acceptedRevisionId: settled.acceptedRevisionId,
      acceptedRecordId: settled.acceptedRecordId,
    },
    head: settled.head,
    derivationContextId: settled.derivationAuthority.derivationContextId,
  });
  // A commit reconciled from history above never settled as committed, so the preparer holds no
  // facts for the head and this recovers them. A settled commit's are held; if the preparer's
  // retention guards refused them, the first save recovers instead.
  if ((await host.inspection(settledSnapshot)).kind !== "available") {
    const recovery = await host.recovery.recoverAccepted(
      {
        snapshot: settledSnapshot,
        derivationContext: await context(settledSnapshot),
        reason: "accepted-facts-missing",
      },
      signal,
    );
    if (recovery.outcome.kind !== "recovered") throw recovery.outcome;
  }
  return settled;
}

/**
 * Assess the accepted source and assets with the installed
 * candidate dependency `files` under `context` (the candidate dependency state) and commit. A
 * refused or held assessment returns its diagnostics and commits nothing.
 *
 * A library swap admits the same way with the accepted dependency files
 * (`files` omitted) under its candidate installed authority, as a `library` revision. Under the
 * accepted context it is a relink successor; under another context it is an upgrade.
 */
export async function admitDependencyRevisionV1(input: {
  readonly history: NativeAcceptedProjectHistory;
  readonly host: ProjectAuthoringHostV2;
  /** The candidate dependency files; omitted keeps the accepted revision's. */
  readonly files?: readonly ProjectDependencyFileV1[];
  /** A library swap's replaced libraries, which title its revision. */
  readonly libraryChange?: readonly LibraryChangeV1[];
  readonly context: (snapshot: ProjectSnapshotV3) => Promise<ResolvedDerivationContextV1>;
  /** The status form of one assessment diagnostic. */
  readonly diagnostic: (row: unknown) => ProjectInspectDiagnostic;
  /**
   * Runs once the revision is committed, before it is delivered: the service then serves the
   * candidate state.
   */
  readonly committed: (accepted: AcceptedProjectRevisionV3) => Promise<void>;
  readonly signal: AbortSignal;
  /** Elapsed milliseconds of each phase, for a caller that reports them. */
  readonly onPhase?: (phase: string, ms: number) => void;
}): Promise<
  /** `diagnostics`: a revision held after commit, accepted with its holds. */
  | {
      readonly kind: "accepted";
      readonly accepted: AcceptedProjectRevisionV3;
      readonly diagnostics?: readonly ProjectInspectDiagnostic[];
    }
  | {
      readonly kind: "refused";
      readonly diagnostics: readonly ProjectInspectDiagnostic[];
    }
> {
  const { history, host, signal } = input;
  let phaseStart = performance.now();
  const phase = (name: string) => {
    const now = performance.now();
    input.onPhase?.(name, now - phaseStart);
    phaseStart = now;
  };
  const snapshot = host.acceptedSnapshot();
  if (snapshot === null) throw new TypeError("dependency admission requires an accepted basis");
  const loaded = await history.loadAcceptedRevision(snapshot.accepted);
  if (loaded.kind !== "loaded")
    throw new TypeError("the accepted revision is unavailable for dependency admission");
  phase("load");
  const derivationContext = await input.context(snapshot);
  phase("context");
  let candidate: Parameters<typeof host.authoring.commit>[0] | undefined;
  try {
    const libraryChange =
      input.libraryChange === undefined ? {} : { libraryChange: input.libraryChange };
    const upgrade = () =>
      host.authoring.assess(
        {
          kind: "project-upgrade",
          snapshot,
          source:
            input.files === undefined
              ? loaded.material.source
              : Object.freeze({ ...loaded.material.source, dependencies: input.files }),
          assets: loaded.material.assets,
          derivationContext,
          ...libraryChange,
        },
        signal,
      );
    // A swap that keeps the context relinks the accepted source with warm facts and checker. A
    // relink answers `cold-required` when the preparer holds no facts for the head (after a
    // dependency revision or a swap admitted as an upgrade, which keep none); the swap then upgrades.
    let assessed: Awaited<ReturnType<typeof upgrade>> | undefined;
    if (input.files === undefined && derivationContext.id === snapshot.derivationContextId) {
      const relinked = await host.authoring.assess(
        { kind: "project-relink", snapshot, derivationContext, ...libraryChange },
        signal,
      );
      phase("relink");
      if (relinked.kind !== "cold-required") assessed = relinked;
    }
    if (assessed === undefined) {
      assessed = await upgrade();
      phase("assess");
    }
    // The assessment's own stages, summed over its preparations.
    if (input.onPhase !== undefined && "work" in assessed) {
      const stages: Record<string, number> = { ...assessed.work.stageDurationsMs };
      for (const report of assessed.work.preparation) {
        for (const [stage, ms] of Object.entries(report.stageDurationsMs ?? {}))
          stages[stage] = (stages[stage] ?? 0) + (ms ?? 0);
      }
      for (const [stage, ms] of Object.entries(stages))
        if (ms !== undefined) input.onPhase(`assess.${stage}`, ms);
    }
    if (assessed.kind !== "ready") {
      const rows: readonly unknown[] =
        assessed.kind === "refused" && "assessment" in assessed
          ? assessed.assessment.assessment.diagnostics
          : "diagnostics" in assessed &&
              Array.isArray(assessed.diagnostics) &&
              assessed.diagnostics.length > 0
            ? assessed.diagnostics
            : [assessmentEnded(assessed)];
      if (assessed.kind === "confirmation-required") candidate = assessed.candidate;
      return Object.freeze({
        kind: "refused",
        diagnostics: Object.freeze(rows.map(input.diagnostic)),
      });
    }
    candidate = assessed.candidate;
    const attempt = await host.authoring.commit(
      candidate,
      undefined,
      signal,
      input.libraryChange === undefined ? "dependency" : "library",
    );
    candidate = undefined;
    phase("commit");
    if (attempt.kind !== "accepted" && attempt.kind !== "held-after-commit") {
      // A held or refused commit (a failed COMMIT, e.g. KST_BROWSER_STORAGE_QUOTA_EXCEEDED quota) carries its diagnostics.
      const rows: readonly unknown[] =
        "diagnostics" in attempt && attempt.diagnostics.length > 0
          ? attempt.diagnostics
          : ["code" in attempt ? attempt : assessmentEnded(attempt)];
      return Object.freeze({
        kind: "refused",
        diagnostics: Object.freeze(rows.map(input.diagnostic)),
      });
    }
    const committed = attempt.kind === "accepted" ? attempt : attempt.accepted;
    await input.committed(committed.accepted);
    return Object.freeze({
      kind: "accepted",
      accepted: committed.accepted,
      ...(attempt.kind === "held-after-commit"
        ? { diagnostics: Object.freeze(attempt.diagnostics.map(input.diagnostic)) }
        : {}),
    });
  } finally {
    if (candidate !== undefined) await abandonProjectAuthoringAttemptV1(host.authoring, candidate);
  }
}

/** An assessment or commit that ended without coded diagnostics, as an error naming how it ended. */
function assessmentEnded(value: object): unknown {
  const fields = Object.entries(value)
    .filter(([, field]) => typeof field === "string")
    .map(([key, field]) => `${key}=${String(field)}`)
    .join(" ");
  return new TypeError(`dependency admission ended without a coded diagnostic: ${fields}`);
}
