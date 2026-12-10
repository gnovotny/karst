/**
 * The page's attached-program activation.
 * It follows the installable selection the page holds
 * (`attachment-selection-holder.ts`) and runs one attachment per executing program:
 *
 * 1. Nothing loads while the page holds no selection with entries. With
 *    `execution.attachmentHooks` off the host delivers none, so the program runtime asset is never
 *    fetched for attachments.
 * 2. Per program: one pinned activation of its exact revision for the page's installed release
 *    (`openRevision`, refused KST_ATTACHED_REVISION_NOT_EXECUTING unless the host's current selection executes it), shared by
 *    every environment of that program on the page. The program runtime binds, qualifies and
 *    resolves it once against the support tables the installed client image carried
 *    (`onAttachmentSupport`) and places it in every matching native owner.
 * 3. SUCCESSION. The page tracks the selection it runs (`runningSelectionId`) apart from
 *    the one the holder installed (`installedSelectionId`). Moving from one to the other is one
 *    all-or-nothing step: every added program is opened and prepared, every program whose
 *    revision changed prepares an in-place update (state carried by origin), and only when all
 *    of them prepared do they commit together with the removals. A transient refusal (a race, an
 *    unreachable gateway or host, a runtime that did not load) aborts them all (KST_ATTACHMENT_SUCCESSION_ABORTED; removals still
 *    apply) and the page keeps the selection it runs. A refusal that is the program's own at this
 *    base and image does not hold the others back: a refused open leaves that program not
 *    executing (coded, `refused`), and a refused in-place update becomes a replace (the running
 *    attachment detaches and a fresh open of the same activation commits in its place, coded
 *    reset); the rest commits and the page runs the installed selection. A commit that throws is
 *    contained to its program (coded, not executing). Successions run one at a
 *    time; a succession overtaken by another event (a reveal, a newer selection, another release)
 *    aborts and the page reconciles again.
 * 4. REVEAL. A native reveal does not stop attachments: each follows the successor image.
 *    The page joins the reveal (`revealParticipant`): when it settles, each attachment settles
 *    against the image and the selection installed with it (a program the release's selection no
 *    longer executes detaches); when it fails, each settles against the restored image and the
 *    selection it ran. A program whose revision the release's selection changed detaches (coded
 *    KST_ATTACHED_PROGRAM_START_FAILED `superseded`; the old revision was qualified at the old base) and the next succession
 *    opens the new revision fresh. A kept program's activation binds the old release's server
 *    image, so its new calls wait until the installed release (`releaseInstalled`) reopens its exact
 *    revision; calls in flight finish on the old activation, released once they drain. A route
 *    answer applies only while its route is current: a later reveal or an activation a succession
 *    assigns supersedes it, and its activation is released unused. A transient route refusal is
 *    retried a bounded number of times; otherwise the program closes, coded. An attachment that stops (a cold replacement,
 *    operations that no longer resolve) is opened again.
 *    HOLD. A release that committed in place without its selection (the holder is
 *    `requalifying`) runs a base the host has not requalified the page's programs at yet. Its
 *    settlement holds every attachment instead (`ProgramAttachmentV1.hold`): nothing settles, no
 *    environment opens, a re-run host's environment waits orphaned with its state and its handlers
 *    dispatch to the base, and no succession or route opens (the host would refuse KST_ATTACHED_REVISION_NOT_EXECUTING);
 *    status shows it `held`. The selection read for the release ends it: a program kept at its
 *    revision settles with the answer's entry and reopens its route, one at a moved revision
 *    updates in place under the hold and settles at its commit, one no longer selected
 *    (suspended, removed) closes, reported (KST_ATTACHED_PROGRAM_CONTINUITY_LOST `host-rerun`), as do the programs of a cold
 *    or island commit without a selection. The hold is bounded: the page drops its selection when
 *    the read does not answer (`requalificationRetry`), and a held update that fails transiently
 *    `ROUTE_ATTEMPTS` times closes its program, reported.
 * 5. RETRY. Every page event that can change a succession's outcome (an installed release, a
 *    library, a selection change, a stop, a settled reveal) starts a new attempt generation; a
 *    failed succession is attempted again only in a later generation, so a refusal or race is
 *    retried exactly when something moved, and never in a loop.
 * 6. CALLS. A program's server calls go through its current activation and are counted per
 *    activation; an activation the page no longer runs is released once its calls drained, so a
 *    call issued under one revision completes there while new calls reach the next.
 * 7. Environment failures aggregate per (program, code, phase, cause) with an owner count in
 *    `status()`; the first of each is reported through the page's client diagnostics path. An
 *    operation interpreted elements refuse (KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE per element) is one row per (operation,
 *    reason) counting the live refusing elements, gone at zero. A refused callback of a retired
 *    run (KST_ATTACHED_PROGRAM_RETIRED_CALLBACK) and the interpreted continuity reports (KST_ATTACHED_PROGRAM_CONTINUITY_LOST `host-rerun`: a re-run host's
 *    environment reopened fresh; `host-dropped`: a held host's environment closed unclaimed;
 *    `repeated-element`: placements reopened at a repeated element) are reported each time as
 *    events and are not owner failures.
 */
import { decodeOperationResult, encodeTransportTuple } from "@karst/server-operation";
import type {
  AttachmentEntryV1,
  ClientRevealParticipant,
  InstallableAttachmentSelectionV1,
} from "@karst/atlas";
import type {
  AttachmentPageDiagnosticV1,
  AttachmentSupportTablesV1,
  ProgramAttachmentEventV1,
  ProgramAttachmentInputV1,
  ProgramAttachmentUpdateBeginV1,
  ProgramAttachmentV1,
  PreparedProgramAttachmentResultV1,
  PreparedProgramAttachmentRevisionV1,
  PreparedProgramAttachmentV1,
} from "@karst/client-runtime/program-attachment-activation";
import type {
  ProgramClientCrossHostCall,
  ProgramClientCrossHostDispatchPort,
  ProgramClientImagePort,
} from "@karst/client-runtime/program-client-binding";

import {
  ProgramStyleError,
  ProgramStyleEpochError,
  ProgramStyleRefusal,
  type ProgramStyleRegistry,
  type ProgramStyleTransaction,
} from "./program-style-registry";
import type { AttachmentSelectionHolderV1 } from "./attachment-selection-holder";
import { ProgramCallFailure } from "./program-controller";
import type { ProgramClientSuccessorMessage } from "@karst/client-runtime/program-client-mount";
import {
  ProgramGatewayError,
  type ProgramGatewayPort,
  type ProgramSuccessorWireV1,
  type ProgramWireDiagnosticV1,
} from "./program-protocol";

/** The runtime module's attachment export (`program-runtime-entry.ts`). */
export interface AttachmentRuntimeModule {
  prepareProgramAttachment(
    message: ProgramClientSuccessorMessage,
    input: ProgramAttachmentInputV1,
  ): Promise<PreparedProgramAttachmentResultV1>;
}

type PageDiagnostic = AttachmentPageDiagnosticV1 | ProgramWireDiagnosticV1;

/** KST_ATTACHMENT_SUCCESSION_ABORTED: a succession aborted; the page keeps running `runningSelectionId`. */
interface AttachmentSuccessionDiagnosticV1 {
  readonly code: "KST_ATTACHMENT_SUCCESSION_ABORTED";
  readonly fault: "system";
  readonly message: string;
  readonly repairId: "refetch-attachment-selection";
  readonly params: {
    /** The installed selection the page could not move to. */
    readonly selectionId: string | null;
    /** The selection the page keeps running (`null`: none). */
    readonly runningSelectionId: string | null;
    /** Programs whose preparation failed, in program order. */
    readonly programIds: readonly string[];
    /** Their diagnostics' codes, in order. */
    readonly causes: readonly string[];
  };
}

/**
 * One failure cause of one program: the number of owners it disposed, or, for an operation
 * interpreted elements refuse, the number of live elements refusing it.
 */
interface AttachmentFailureStatusV1 {
  readonly diagnostic: AttachmentPageDiagnosticV1;
  readonly owners: number;
}

interface AttachmentProgramStatusV1 {
  readonly programId: string;
  /** The revision it runs; while not running, the revision the installed selection names. */
  readonly revisionId: string;
  /**
   * `running` with live environments; `held` while the page waits for its requalification (point
   * 4, HOLD); `opening` while a succession prepares it; `waiting` for the page's next event (a
   * race, or another program's failure aborted the succession); `refused` until something moves
   * (its own preparation was refused).
   */
  readonly phase: "opening" | "running" | "held" | "waiting" | "refused";
  /** Owners with a live environment. */
  readonly environments: number;
  /** Why its last preparation failed (open refusal, start failure, operation refusal, update). */
  readonly diagnostics: readonly PageDiagnostic[];
  /** Running but failing in N owners (refusing in N elements), per cause. */
  readonly failures: readonly AttachmentFailureStatusV1[];
}

export interface AttachmentActivationStatusV1 {
  /** The selection every running attachment belongs to; null before the first succession. */
  readonly runningSelectionId: string | null;
  /** The selection the holder installed; the page moves to it as one succession. */
  readonly installedSelectionId: string | null;
  /** The last aborted succession, until one commits. */
  readonly diagnostics: readonly AttachmentSuccessionDiagnosticV1[];
  readonly programs: readonly AttachmentProgramStatusV1[];
  /** Activations the page no longer runs, released once their in-flight calls drain (point 6). */
  readonly draining: readonly {
    readonly programId: string;
    readonly activationId: string;
    readonly calls: number;
  }[];
}

export interface AttachmentActivationControllerOptions {
  readonly gateway: Pick<ProgramGatewayPort, "openRevision" | "release" | "call">;
  readonly styles?: ProgramStyleRegistry;
  /** The page's program runtime module loader (shared with program mounts); called only with entries. */
  readonly loadRuntime: () => Promise<Partial<AttachmentRuntimeModule>>;
  /** Report one coded diagnostic through the page's client diagnostics path. Never throws. */
  readonly report?: (diagnostic: PageDiagnostic | AttachmentSuccessionDiagnosticV1) => void;
  /** Defers a reconciliation past the current task; default `setTimeout(run, 0)`. */
  readonly defer?: (run: () => void) => void;
}

export interface AttachmentActivationController {
  /** Follow `holder`; returns the unsubscribe. */
  follow(holder: AttachmentSelectionHolderV1): () => void;
  /** The served library: its installed-image port. Answers an undo for a boot that rolls back. */
  bindLibrary(namespace: Readonly<Record<string, unknown>>): () => void;
  /** A client image's support tables, before it is revealed. */
  noteSupport(releaseImageId: string, tables: AttachmentSupportTablesV1): void;
  /** The page installed another release. */
  releaseInstalled(): void;
  /**
   * Join one in-place native reveal. The page commits it before the holder adopts the release's
   * selection, settles it after the reveal, and aborts it after the holder restored its selection.
   */
  revealParticipant(): ClientRevealParticipant;
  /** `pagehide`: release every activation with `keepalive`. */
  releaseAll(): void;
  status(): AttachmentActivationStatusV1;
  subscribe(listener: (status: AttachmentActivationStatusV1) => void): () => void;
}

interface ProgramRecord {
  readonly programId: string;
  /** The entry it runs; while not running, the entry the installed selection names. */
  entry: AttachmentEntryV1;
  attachment: ProgramAttachmentV1 | undefined;
  /** The activation its calls go through: the running revision's. */
  activationId: string | undefined;
  /** Identifies the attachment events belong to; replaced at each open. */
  run: object;
  phase: AttachmentProgramStatusV1["phase"];
  diagnostics: readonly PageDiagnostic[];
  readonly failures: Map<string, { diagnostic: AttachmentPageDiagnosticV1; owners: number }>;
  /** The generation its last open was refused deterministically in; not opened again within it. */
  refusedAt: number | undefined;
  /** Set while new calls wait for the activation of the release a reveal installed. */
  route: { readonly promise: Promise<void>; readonly open: () => void } | undefined;
  /** A settled reveal moved the release: the next installed release reopens its server route. */
  reroute: boolean;
  /**
   * Replaced by each settled reveal and each activation assignment: a route answer opened under
   * an older token serves nothing (a newer reveal or an assigned activation superseded it).
   */
  routeToken: object;
  /** Ends the attachment's hold while the page requalifies (point 4, HOLD). */
  hold: (() => void) | undefined;
  /** Successions under its hold that failed transiently; at `ROUTE_ATTEMPTS` it closes. */
  heldFailures: number;
  /** Its attachment stopped and no reopen was attempted since. */
  stopped: boolean;
  /** Its close for a release without its selection was reported (KST_ATTACHED_PROGRAM_CONTINUITY_LOST); reset when it runs. */
  reported: boolean;
  /** Running when a release dropped its selection: its close reports, unless a selection keeps it. */
  closing: boolean;
}

/** Keep the support tables of this many recent images (current, a candidate, a rollback); the running image's are never evicted. */
const SUPPORT_IMAGES = 4;
/** Attempts to reopen a kept program's server route after a reveal while its refusals are transient. */
const ROUTE_ATTEMPTS = 3;

/**
 * KST_ATTACHED_PROGRAM_START_FAILED raised here (the runtime raises its own): the program could not start on this page.
 * `runtime` (the program runtime module did not load) and `gateway` are transient; `prepare` (its
 * message did not decode, or preparing or beginning it threw) and `commit` (committing it threw)
 * are the program's own.
 */
function startFailure(
  entry: AttachmentEntryV1,
  reason: "runtime" | "gateway" | "prepare" | "commit",
  error: unknown,
): AttachmentPageDiagnosticV1 {
  return Object.freeze({
    code: "KST_ATTACHED_PROGRAM_START_FAILED",
    fault: "system",
    repairId: "reload-current-release",
    message: `attached program ${entry.programId} could not start on this page (${reason}: ${error instanceof Error ? error.message : String(error)})`,
    params: Object.freeze({
      programId: entry.programId,
      revisionId: entry.revisionId,
      reason,
      causes: Object.freeze([]),
    }),
  });
}

/**
 * KST_ATTACHED_PROGRAM_CONTINUITY_LOST `host-rerun` for a program the page closed because the release it runs has no
 * selection for it: its environments closed with their state; a later selection opens it fresh.
 */
function releaseClosed(record: { readonly entry: AttachmentEntryV1 }): AttachmentPageDiagnosticV1 {
  return Object.freeze({
    code: "KST_ATTACHED_PROGRAM_CONTINUITY_LOST",
    fault: "user",
    repairId: null,
    message: `attached program ${record.entry.programId} closed on this page: the release it runs re-ran its host and selects it no more at ${record.entry.revisionId}; its state was reset`,
    params: Object.freeze({
      programId: record.entry.programId,
      revisionId: record.entry.revisionId,
      phase: "refresh",
      cause: "host-rerun",
    }),
  });
}

/**
 * A program style failure as the program's diagnostics: the page's coded style errors as they are,
 * the server's coded `/styles` refusal, a `/styles` transport failure as `gateway` (transient).
 */
function styleFailure(entry: AttachmentEntryV1, error: unknown): readonly PageDiagnostic[] {
  if (error instanceof ProgramStyleEpochError || error instanceof ProgramStyleError) return [error];
  if (error instanceof ProgramStyleRefusal) {
    return error.diagnostics.length > 0
      ? error.diagnostics
      : [new ProgramStyleError(error.message, "coherence")];
  }
  return [startFailure(entry, error instanceof ProgramGatewayError ? "gateway" : "prepare", error)];
}

/** A refusal that only means the page's release, image or selection is moving: wait for the next event. */
function isRace(diagnostic: PageDiagnostic): boolean {
  if (
    diagnostic.code === "KST_PROGRAM_ACTIVATION_NOT_READY" ||
    diagnostic.code === "KST_PROGRAM_IMAGE_NOT_CURRENT" ||
    diagnostic.code === "KST_ATTACHED_REVISION_NOT_EXECUTING"
  )
    return true;
  if (diagnostic.code !== "KST_ATTACHED_PROGRAM_START_FAILED" || !("params" in diagnostic))
    return false;
  const params = diagnostic.params as {
    readonly reason?: string;
    readonly causes?: readonly string[];
  };
  return (
    params.reason === "superseded" ||
    (params.reason === "bind" &&
      params.causes?.includes("KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT") === true)
  );
}

/**
 * A refusal another page event may lift: a race, an unreachable gateway or host (KST_PROGRAM_SERVER_HOST_UNREACHABLE
 * `host-unreachable`, KST_PROGRAM_SERVER_ACTIVATION_NOT_ESTABLISHED `host-answer-invalid`), a runtime that did not load. Any other refusal is
 * the program's own at this base and image (operations that do not resolve, a qualify refusal, an
 * update that cannot carry, a message that does not prepare): it is deterministic.
 */
function isTransient(diagnostic: PageDiagnostic): boolean {
  if ("repair" in diagnostic && diagnostic.repair.id === "retry-after") return true;
  if (isRace(diagnostic)) return true;
  if (diagnostic.code === "KST_PROGRAM_SERVER_ACTIVATION_NOT_ESTABLISHED" && "repair" in diagnostic)
    return diagnostic.repair.params?.reason === "host-answer-invalid";
  if (diagnostic.code !== "KST_ATTACHED_PROGRAM_START_FAILED" || !("params" in diagnostic))
    return false;
  const reason = (diagnostic.params as { readonly reason?: string }).reason;
  return reason === "runtime" || reason === "gateway";
}

/** One program's prepared part of a succession. */
type Prepared =
  /** A fresh open; `replaces` names why a running attachment of the program is replaced instead of updated. */
  | {
      readonly kind: "open";
      readonly record: ProgramRecord;
      readonly entry: AttachmentEntryV1;
      readonly activationId: string;
      readonly prepared: PreparedProgramAttachmentV1;
      readonly run: object;
      readonly replaces: readonly PageDiagnostic[] | undefined;
      readonly styles?: ProgramStyleTransaction;
    }
  | {
      readonly kind: "update";
      readonly record: ProgramRecord;
      readonly entry: AttachmentEntryV1;
      readonly activationId: string;
      readonly revision: PreparedProgramAttachmentRevisionV1;
      readonly message: ProgramSuccessorWireV1;
      readonly retained: ProgramAttachmentV1["units"];
      readonly styles?: ProgramStyleTransaction;
    };

/**
 * A part to prepare: an open, an in-place update, or a replace of a refused update with its
 * message, issued against the running attachment's record (`retained` are that record's units).
 */
type Part =
  | {
      readonly mode: "open" | "update";
      readonly record: ProgramRecord;
      readonly entry: AttachmentEntryV1;
    }
  | {
      readonly mode: "replace";
      readonly record: ProgramRecord;
      readonly entry: AttachmentEntryV1;
      readonly activationId: string;
      readonly message: ProgramSuccessorWireV1;
      readonly retained: ProgramAttachmentV1["units"];
      readonly because: readonly PageDiagnostic[];
      readonly styles?: ProgramStyleTransaction;
    };

export function createAttachmentActivationController(
  options: AttachmentActivationControllerOptions,
): AttachmentActivationController {
  const defer =
    options.defer ??
    ((run: () => void) => {
      setTimeout(run, 0);
    });
  /** By Program ID: running programs and the installed selection's other programs. */
  const records = new Map<string, ProgramRecord>();
  const support = new Map<string, AttachmentSupportTablesV1>();
  const listeners = new Set<(status: AttachmentActivationStatusV1) => void>();
  let holder: AttachmentSelectionHolderV1 | undefined;
  let image: ProgramClientImagePort | undefined;
  let runtime: Promise<AttachmentRuntimeModule> | undefined;
  let scheduled = false;
  /** Bumped by every event that can change a succession's outcome; see the header, point 5. */
  let generation = 0;
  /** The generation of the last succession that failed; it is not attempted again within it. */
  let failedAt: number | undefined;
  let succeeding = false;
  /** Set between a reveal's commit and its settle or abort. */
  let revealing = false;
  let runningSelectionId: string | null = null;
  let successionDiagnostics: readonly AttachmentSuccessionDiagnosticV1[] = Object.freeze([]);
  /** In-flight calls per activation, and activations to release once theirs drained. */
  const inflight = new Map<string, number>();
  const draining = new Set<string>();
  /** The program of each activation with in-flight calls, for `status().draining`. */
  const activationPrograms = new Map<string, string>();
  /** Activations opened for a succession or reroute and not yet running or released (`releaseAll`). */
  const pendingActivations = new Set<string>();

  const report = (diagnostic: PageDiagnostic | AttachmentSuccessionDiagnosticV1): void => {
    try {
      options.report?.(diagnostic);
    } catch {
      /* reporting never affects activation */
    }
  };
  const installedEntries = (): ReadonlyMap<string, AttachmentEntryV1> =>
    new Map(
      (holder?.installed?.selection.composition.entries ?? []).map(
        (entry) => [entry.programId, entry] as const,
      ),
    );
  const status = (): AttachmentActivationStatusV1 =>
    Object.freeze({
      runningSelectionId,
      installedSelectionId: holder?.installed?.selection.selectionId ?? null,
      diagnostics: successionDiagnostics,
      programs: Object.freeze(
        [...records.values()].map((record) =>
          Object.freeze({
            programId: record.programId,
            revisionId: record.entry.revisionId,
            phase: record.hold !== undefined ? "held" : record.phase,
            environments: record.attachment?.environments() ?? 0,
            diagnostics: record.diagnostics,
            failures: Object.freeze(
              [...record.failures.values()].map((row) => Object.freeze({ ...row })),
            ),
          }),
        ),
      ),
      draining: Object.freeze(
        [...draining].map((activationId) =>
          Object.freeze({
            programId: activationPrograms.get(activationId) ?? "",
            activationId,
            calls: inflight.get(activationId) ?? 0,
          }),
        ),
      ),
    });
  const changed = (): void => {
    if (listeners.size === 0) return;
    const next = status();
    for (const listener of [...listeners]) {
      try {
        listener(next);
      } catch {
        /* an observer cannot affect activation */
      }
    }
  };
  const currentImageId = (): string | undefined => {
    try {
      return image?.current()?.releaseImageId;
    } catch {
      return undefined;
    }
  };
  const loadRuntime = (): Promise<AttachmentRuntimeModule> => {
    runtime ??= options
      .loadRuntime()
      .then((module) => {
        if (typeof module?.prepareProgramAttachment !== "function") {
          throw new TypeError(
            "the program runtime module does not export prepareProgramAttachment",
          );
        }
        return module as AttachmentRuntimeModule;
      })
      .catch((error: unknown) => {
        runtime = undefined;
        throw error;
      });
    return runtime;
  };

  /** Release `activationId` once its calls drained. */
  const releaseActivation = (activationId: string | undefined): void => {
    if (activationId === undefined) return;
    pendingActivations.delete(activationId);
    if ((inflight.get(activationId) ?? 0) > 0) {
      draining.add(activationId);
      changed();
      return;
    }
    void options.gateway.release([activationId], false).catch(() => undefined);
  };
  /** Let calls waiting for a reroute go (they read the activation the record has then). */
  const freeCalls = (record: ProgramRecord): void => {
    const route = record.route;
    record.route = undefined;
    route?.open();
  };
  /**
   * Point the program's calls at `activationId` (or none). A route a reveal left pending is
   * superseded: its answer serves nothing, and calls waiting for it go to this activation.
   */
  const assignActivation = (record: ProgramRecord, activationId: string | undefined): void => {
    record.activationId = activationId;
    record.routeToken = {};
    record.reroute = false;
    freeCalls(record);
  };
  /**
   * Report, once until it runs again, that a running or stopped program closes because the release
   * the page runs does not select it (KST_ATTACHED_PROGRAM_CONTINUITY_LOST `host-rerun`): it loses its state.
   */
  const reportClosed = (record: ProgramRecord): void => {
    if (record.reported || (record.attachment === undefined && !record.stopped)) return;
    record.reported = true;
    report(releaseClosed(record));
  };
  /** Detach now: native dispatch and output return before this returns. */
  const close = (record: ProgramRecord): void => {
    const attachment = record.attachment;
    const activationId = record.activationId;
    if (record.closing) reportClosed(record);
    record.closing = false;
    record.stopped = false;
    record.attachment = undefined;
    record.hold = undefined;
    record.run = {};
    assignActivation(record, undefined);
    try {
      attachment?.detach();
    } finally {
      options.styles?.release(record);
      releaseActivation(activationId);
    }
  };

  /** End a held attachment's hold: `settle(entry)` runs as the hold ends (point 4, HOLD). */
  const settleHeld = (record: ProgramRecord, entry: AttachmentEntryV1): void => {
    const end = record.hold;
    record.hold = undefined;
    try {
      record.attachment?.settle(entry);
    } catch {
      /* a settlement contains its own failures */
    } finally {
      end?.();
    }
  };

  /** A program's calls go through the activation it runs now. */
  const dispatchFor = (record: ProgramRecord): ProgramClientCrossHostDispatchPort =>
    Object.freeze({
      async dispatch(call: ProgramClientCrossHostCall): Promise<unknown> {
        // After a native reveal, new calls wait for the activation of the release it installed.
        while (record.route !== undefined) await record.route.promise;
        const activationId = record.activationId;
        if (activationId === undefined)
          throw new TypeError(`attached program ${record.programId} is not running`);
        const target =
          call.querySourceId === undefined
            ? { entryId: call.entryId }
            : { querySourceId: call.querySourceId };
        const encoded = encodeTransportTuple(call.args);
        if (!encoded.ok)
          throw new TypeError(
            `attached program ${record.programId}: arguments are not transportable`,
          );
        inflight.set(activationId, (inflight.get(activationId) ?? 0) + 1);
        activationPrograms.set(activationId, record.programId);
        let answer;
        try {
          answer = await options.gateway.call({
            activationId,
            ...target,
            encodedArgs: encoded.encoded,
          });
        } finally {
          const left = (inflight.get(activationId) ?? 1) - 1;
          if (left > 0) inflight.set(activationId, left);
          else {
            inflight.delete(activationId);
            activationPrograms.delete(activationId);
            if (draining.delete(activationId)) {
              releaseActivation(activationId);
              changed();
            }
          }
        }
        if (answer.kind === "failed") throw new ProgramCallFailure(answer.error);
        const decoded = decodeOperationResult(answer.encodedResult);
        if (!decoded.ok)
          throw new TypeError(`attached program ${record.programId}: invalid operation result`);
        return decoded.value;
      },
    });

  const onEvent = (record: ProgramRecord, run: object, event: ProgramAttachmentEventV1): void => {
    if (record.run !== run) return;
    if (
      event.kind === "callback-refused" ||
      event.diagnostic.code === "KST_ATTACHED_PROGRAM_CONTINUITY_LOST"
    ) {
      // An event, not an owner failure: only that callback did not run, or a host's environment
      // reopened, closed with its host, or kept running with fresh placements; nothing here would
      // ever clear it from the failing owners.
      report(event.diagnostic);
      return;
    }
    if (event.kind !== "stopped") {
      // Counted per (code, phase or reason, cause or operation).
      const params = event.diagnostic.params as Readonly<Record<string, unknown>>;
      const key = JSON.stringify([
        event.diagnostic.code,
        params.phase ?? params.reason,
        params.stopCode ?? null,
        params.cause ?? params.operationId ?? null,
      ]);
      const row = record.failures.get(key);
      if (event.kind === "elements-refused") {
        // The page's current count of live refusing elements replaces the row; none left removes it.
        if (event.elements === 0) {
          if (!record.failures.delete(key)) return;
        } else if (row === undefined) {
          record.failures.set(key, { diagnostic: event.diagnostic, owners: event.elements });
          report(event.diagnostic);
        } else if (row.owners === event.elements) return;
        else row.owners = event.elements;
        changed();
        return;
      }
      if (row === undefined) {
        record.failures.set(key, { diagnostic: event.diagnostic, owners: 1 });
        report(event.diagnostic);
      } else {
        row.owners += 1;
      }
      changed();
      return;
    }
    // Stopped (no successor image, or its operations no longer resolve): everything is already
    // disposed. Open it again for the image the page runs, counting its failures afresh.
    const activationId = record.activationId;
    record.attachment = undefined;
    record.hold = undefined;
    record.stopped = true;
    record.run = {};
    assignActivation(record, undefined);
    record.failures.clear();
    options.styles?.release(record);
    releaseActivation(activationId);
    record.phase = "waiting";
    generation += 1;
    changed();
    schedule();
  };

  /**
   * A committed release cannot style the program's classes: it detaches,
   * coded, and the next succession opens it again in the release's epoch, where the server styles
   * or refuses it. A succession preparing it meanwhile is overtaken, so nothing commits unstyled.
   */
  const styleStop =
    (record: ProgramRecord) =>
    (error: unknown): void => {
      if (record.attachment !== undefined) {
        const diagnostics = styleFailure(record.entry, error);
        close(record);
        record.phase = diagnostics.every(isTransient) ? "waiting" : "refused";
        noteDiagnostics(record, diagnostics);
      }
      generation += 1;
      changed();
      schedule();
    };

  const recordFor = (entry: AttachmentEntryV1): ProgramRecord => {
    let record = records.get(entry.programId);
    if (record === undefined) {
      record = {
        programId: entry.programId,
        entry,
        attachment: undefined,
        activationId: undefined,
        run: {},
        phase: "opening",
        diagnostics: Object.freeze([]),
        failures: new Map(),
        refusedAt: undefined,
        route: undefined,
        reroute: false,
        routeToken: {},
        hold: undefined,
        heldFailures: 0,
        stopped: false,
        reported: false,
        closing: false,
      };
      records.set(entry.programId, record);
    }
    return record;
  };

  /** Prepare a fresh open of `message` (activation `activationId`) for `record`. */
  const prepareOpen = async (
    module: AttachmentRuntimeModule,
    record: ProgramRecord,
    entry: AttachmentEntryV1,
    activationId: string,
    message: ProgramSuccessorWireV1,
    replaces: readonly PageDiagnostic[] | undefined,
    retained?: ProgramAttachmentV1["units"],
  ): Promise<Prepared | readonly PageDiagnostic[]> => {
    const run = {};
    const result = await module.prepareProgramAttachment(message, {
      image: image!,
      dispatch: dispatchFor(record),
      entry,
      ...(retained === undefined ? {} : { retained }),
      supportTables: (releaseImageId) => support.get(releaseImageId),
      onEvent: (event) => onEvent(record, run, event),
    });
    if (!result.ok) return result.diagnostics;
    return { kind: "open", record, entry, activationId, prepared: result.prepared, run, replaces };
  };

  /**
   * Prepare one part. An in-place update the attachment refuses deterministically becomes a
   * replace of the same activation: a fresh open that commits in its place (coded reset).
   */
  const prepare = async (
    module: AttachmentRuntimeModule,
    part: Part,
  ): Promise<Prepared | readonly PageDiagnostic[]> => {
    const { record, entry } = part;
    let activationId: string;
    let message: ProgramSuccessorWireV1;
    let styles: ProgramStyleTransaction | undefined =
      part.mode === "replace" ? part.styles : undefined;
    // An in-place update names the record the running attachment runs; its message carries only
    // the units that record lacks, and state evidence for exactly that transition.
    const running =
      part.mode === "replace" ? undefined : part.mode === "update" ? record.attachment : undefined;
    if (part.mode === "replace") {
      activationId = part.activationId;
      message = part.message;
    } else {
      let answer;
      try {
        answer = await options.gateway.openRevision!(
          entry.programId,
          entry.revisionId,
          running?.recordId,
        );
      } catch (error) {
        return [startFailure(entry, "gateway", error)];
      }
      if (answer.kind === "refused") return answer.diagnostics;
      activationId = answer.activationId;
      pendingActivations.add(activationId);
      try {
        message = answer.successor;
        if (options.styles !== undefined) {
          if (answer.styles === undefined)
            throw new ProgramStyleError("attached answer carries no styles");
          styles = await options.styles.beginRevision(record, answer.styles, styleStop(record));
        }
      } catch (error) {
        releaseActivation(activationId);
        return styleFailure(entry, error);
      }
    }
    try {
      let outcome: Prepared | readonly PageDiagnostic[];
      if (part.mode === "update" && running !== undefined) {
        const result = await running.prepareRevision(message, entry);
        if (result.ok)
          return {
            kind: "update",
            record,
            entry,
            activationId,
            revision: result.revision,
            message,
            retained: running.units,
            styles,
          };
        outcome = result.diagnostics.some(isTransient)
          ? result.diagnostics
          : await prepareOpen(
              module,
              record,
              entry,
              activationId,
              message,
              result.diagnostics,
              running.units,
            );
      } else {
        outcome = await prepareOpen(
          module,
          record,
          entry,
          activationId,
          message,
          part.mode === "replace" ? part.because : undefined,
          part.mode === "replace" ? part.retained : undefined,
        );
      }
      if (!("kind" in outcome)) {
        styles?.rollback();
        releaseActivation(activationId);
        return outcome;
      }
      return { ...outcome, styles };
    } catch (error) {
      styles?.rollback();
      releaseActivation(activationId);
      return styleFailure(entry, error);
    }
  };

  const abortPrepared = (prepared: Iterable<Prepared>): void => {
    for (const part of prepared) {
      if (part.kind === "open") {
        try {
          part.prepared.abort();
        } catch {
          /* releases its binding either way */
        }
      }
      part.styles?.rollback();
      releaseActivation(part.activationId);
    }
  };

  /** Record and report a program's own diagnostics once. */
  const noteDiagnostics = (record: ProgramRecord, diagnostics: readonly PageDiagnostic[]): void => {
    const reported = new Set(record.diagnostics.map((row) => row.code));
    record.diagnostics = Object.freeze([...diagnostics]);
    for (const diagnostic of diagnostics) if (!reported.has(diagnostic.code)) report(diagnostic);
  };

  /**
   * Move from the running selection to `target` as one step; see the header, point 3. A transient
   * refusal anywhere aborts every prepared part (removals still apply). A program refused
   * deterministically does not hold the others back: it does not execute here (coded) and the
   * rest commits.
   */
  const succeed = async (
    target: InstallableAttachmentSelectionV1 | null,
    desired: ReadonlyMap<string, AttachmentEntryV1>,
    initial: readonly Part[],
    removed: readonly ProgramRecord[],
  ): Promise<void> => {
    const at = generation;
    succeeding = true;
    const prepared = new Map<ProgramRecord, Prepared>();
    const refused = new Map<ProgramRecord, readonly PageDiagnostic[]>();
    let begun: {
      readonly record: ProgramRecord;
      readonly started: Extract<ProgramAttachmentUpdateBeginV1, { ok: true }>;
    }[] = [];
    let pending: readonly Part[] = initial;
    const overtaken = (): boolean =>
      generation !== at ||
      revealing ||
      (holder?.installed ?? null) !== target ||
      [...prepared.values()].some((part) =>
        part.kind === "open" ? !part.prepared.valid() : !part.revision.valid(),
      );
    try {
      // The runtime loads once, before any part holds an activation or a style transaction: a
      // replace (below) never meets a load failure that would strand what its update prepared.
      let module: AttachmentRuntimeModule | undefined;
      try {
        module = await loadRuntime();
      } catch (error) {
        for (const { record, entry } of pending)
          refused.set(record, [startFailure(entry, "runtime", error)]);
      }
      while (module !== undefined && pending.length > 0) {
        const loaded = module;
        await Promise.all(
          pending.map(async (part) => {
            const outcome = await prepare(loaded, part);
            if ("kind" in outcome) prepared.set(part.record, outcome);
            else refused.set(part.record, outcome);
          }),
        );
        pending = [];
        if (
          overtaken() ||
          [...refused.values()].some((diagnostics) => diagnostics.some(isTransient))
        )
          break;
        // Every update begins before anything commits. One the environments refuse is replaced:
        // the others revert, the replace prepares, and the updates begin again.
        const replaces: Part[] = [];
        for (const part of prepared.values()) {
          if (part.kind !== "update") continue;
          let started: ProgramAttachmentUpdateBeginV1;
          try {
            started = part.revision.begin();
          } catch (error) {
            started = { ok: false, diagnostics: [startFailure(part.entry, "prepare", error)] };
          }
          if (started.ok) {
            begun.push({ record: part.record, started });
            continue;
          }
          replaces.push({
            mode: "replace",
            record: part.record,
            entry: part.entry,
            activationId: part.activationId,
            message: part.message,
            retained: part.retained,
            because: started.diagnostics,
            styles: part.styles,
          });
        }
        if (replaces.length === 0) break;
        for (const { started } of begun.reverse()) {
          try {
            started.abort();
          } catch {
            /* each environment reverts or stops */
          }
        }
        begun = [];
        for (const part of replaces) prepared.delete(part.record);
        pending = replaces;
      }
    } finally {
      succeeding = false;
    }
    const abortAll = (): void => {
      for (const { started } of begun.reverse()) {
        try {
          started.abort();
        } catch {
          /* each environment reverts or stops */
        }
      }
      begun = [];
      abortPrepared(prepared.values());
    };
    const commitRemovals = (): void => {
      for (const record of removed) {
        try {
          close(record);
        } finally {
          records.delete(record.programId);
        }
      }
    };
    if (overtaken()) {
      abortAll();
      for (const { record } of initial) if (record.phase === "opening") record.phase = "waiting";
      changed();
      schedule();
      return;
    }
    const transient = [...refused].filter(([, diagnostics]) => diagnostics.some(isTransient));
    if (transient.length > 0) {
      abortAll();
      commitRemovals();
      failedAt = at;
      const failedPrograms = transient
        .map(([record]) => record)
        .sort((left, right) => (left.programId < right.programId ? -1 : 1));
      for (const { record } of initial) {
        // Its reopen was attempted: a later drop has no stop of it to report.
        if (record.attachment === undefined) record.stopped = false;
        const own = refused.get(record);
        if (own !== undefined) {
          noteDiagnostics(record, own);
          record.phase =
            record.attachment !== undefined
              ? "running"
              : own.every(isTransient)
                ? "waiting"
                : "refused";
        } else {
          record.diagnostics = Object.freeze([]);
          record.phase = record.attachment === undefined ? "waiting" : "running";
        }
      }
      const diagnostic: AttachmentSuccessionDiagnosticV1 = Object.freeze({
        code: "KST_ATTACHMENT_SUCCESSION_ABORTED",
        fault: "system",
        repairId: "refetch-attachment-selection",
        message: `the page could not move its attached programs to the installed selection; it keeps running ${runningSelectionId ?? "none"}`,
        params: Object.freeze({
          selectionId: target?.selection.selectionId ?? null,
          runningSelectionId,
          programIds: Object.freeze(failedPrograms.map((record) => record.programId)),
          causes: Object.freeze(
            failedPrograms.flatMap((record) => refused.get(record)!.map((row) => row.code)),
          ),
        }),
      });
      if (successionDiagnostics[0]?.params.selectionId !== diagnostic.params.selectionId)
        report(diagnostic);
      successionDiagnostics = Object.freeze([diagnostic]);
      // A held program's update failing transiently retries a bounded number of times (each in
      // its own generation), then the program closes, reported, rather than stay held.
      let retry = false;
      for (const { record } of initial) {
        if (record.hold === undefined) continue;
        record.heldFailures += 1;
        if (record.heldFailures < ROUTE_ATTEMPTS) {
          retry = true;
          continue;
        }
        reportClosed(record);
        close(record);
        record.entry = desired.get(record.programId) ?? record.entry;
        record.phase = "waiting";
      }
      if (retry)
        defer(() => {
          generation += 1;
          schedule();
        });
      changed();
      return;
    }
    // Commit together: removals, updates, replaces and opens; deterministic refusals stop executing.
    // A commit that throws is contained to its program: it stops executing, coded (`commit`).
    const refuse = (record: ProgramRecord, diagnostics: readonly PageDiagnostic[]): void => {
      close(record);
      record.entry = desired.get(record.programId) ?? record.entry;
      record.phase = "refused";
      record.refusedAt = at;
      noteDiagnostics(record, diagnostics);
    };
    commitRemovals();
    const failedCommits = new Set<ProgramRecord>();
    for (const { record, started } of begun) {
      try {
        started.commit();
      } catch (error) {
        failedCommits.add(record);
        refused.set(record, [
          startFailure(desired.get(record.programId) ?? record.entry, "commit", error),
        ]);
      }
    }
    for (const [record, diagnostics] of refused) refuse(record, diagnostics);
    for (const part of prepared.values()) {
      const record = part.record;
      pendingActivations.delete(part.activationId);
      if (failedCommits.has(record)) {
        part.styles?.rollback();
        releaseActivation(part.activationId);
        continue;
      }
      if (part.kind === "update") {
        const previous = record.activationId;
        assignActivation(record, part.activationId);
        record.entry = part.entry;
        releaseActivation(previous);
        record.diagnostics = Object.freeze([]);
        // Updated under its hold (a moved revision after a requalification): it settles now.
        if (record.hold !== undefined) settleHeld(record, part.entry);
      } else {
        // A replace detaches the running attachment first (its state resets, coded).
        if (record.attachment !== undefined) close(record);
        record.entry = part.entry;
        record.failures.clear();
        let attachment: ProgramAttachmentV1;
        try {
          attachment = part.prepared.commit();
        } catch (error) {
          part.styles?.rollback();
          releaseActivation(part.activationId);
          refuse(record, [...(part.replaces ?? []), startFailure(part.entry, "commit", error)]);
          continue;
        }
        record.run = part.run;
        record.attachment = attachment;
        record.stopped = false;
        record.reported = false;
        record.closing = false;
        assignActivation(record, part.activationId);
        if (part.replaces === undefined) record.diagnostics = Object.freeze([]);
        else noteDiagnostics(record, part.replaces);
      }
      part.styles?.commit();
      record.refusedAt = undefined;
      record.phase = "running";
    }
    for (const [programId, entry] of desired) {
      const record = records.get(programId);
      if (record?.attachment !== undefined && record.entry.revisionId === entry.revisionId)
        record.entry = entry;
    }
    runningSelectionId = target?.selection.selectionId ?? null;
    successionDiagnostics = Object.freeze([]);
    failedAt = undefined;
    changed();
  };

  /**
   * Reopen a kept program's server route against the release the page now runs (an activation
   * binds its release's server image). New calls wait meanwhile; calls in flight finish on the
   * old activation, released once they drained. The answer applies only while the route it was
   * opened for is current (same token and activation): a newer reveal, an activation a succession
   * assigned, or a close supersedes it, and its activation is released unused. A transient
   * refusal tries again, up to `ROUTE_ATTEMPTS`; a deterministic one, or the last attempt, closes
   * the program, coded, and the next succession opens it fresh.
   */
  const reroute = async (record: ProgramRecord, attempt = 1): Promise<void> => {
    record.reroute = false;
    const token = record.routeToken;
    const activationId = record.activationId;
    const entry = record.entry;
    const current = (): boolean =>
      record.routeToken === token &&
      record.activationId === activationId &&
      record.attachment !== undefined;
    let answer;
    try {
      answer = await options.gateway.openRevision!(
        entry.programId,
        entry.revisionId,
        record.attachment?.recordId,
      );
    } catch (error) {
      answer = { kind: "refused" as const, diagnostics: [startFailure(entry, "gateway", error)] };
    }
    if (!current()) {
      if (answer.kind !== "refused")
        void options.gateway.release([answer.activationId], false).catch(() => undefined);
      return;
    }
    if (answer.kind === "refused") {
      const transient = answer.diagnostics.every(isTransient);
      if (transient && attempt < ROUTE_ATTEMPTS) {
        // Calls stay held; the retry serves the same route unless something superseded it.
        defer(() => {
          if (current()) void reroute(record, attempt + 1);
        });
        return;
      }
      close(record);
      record.phase = transient ? "waiting" : "refused";
      noteDiagnostics(record, answer.diagnostics);
      generation += 1;
      changed();
      schedule();
      return;
    }
    const previous = record.activationId;
    assignActivation(record, answer.activationId);
    releaseActivation(previous);
    changed();
  };

  /** Bring the running attachments to the installed selection. */
  const reconcile = (): void => {
    // Requalifying (point 4, HOLD): nothing opens or updates until the read answers.
    if (revealing || succeeding || holder?.requalifying === true) return;
    const target = holder?.installed ?? null;
    const desired = installedEntries();
    const removed = [...records.values()].filter((record) => !desired.has(record.programId));
    // A program that is not running and no longer selected has nothing to remove.
    for (const record of removed)
      if (record.attachment === undefined) records.delete(record.programId);
    const removing = removed.filter((record) => record.attachment !== undefined);
    const parts: Part[] = [];
    for (const [, entry] of desired) {
      const record = recordFor(entry);
      if (record.attachment === undefined) {
        // Refused deterministically in this generation: it does not execute until something moves.
        if (record.refusedAt === generation && record.entry.revisionId === entry.revisionId)
          continue;
        record.entry = entry;
        parts.push({ mode: "open", record, entry });
      } else if (record.entry.revisionId !== entry.revisionId) {
        parts.push({ mode: "update", record, entry });
      } else {
        record.entry = entry;
      }
    }
    if (parts.length === 0 && removing.length === 0) {
      runningSelectionId = target?.selection.selectionId ?? null;
      successionDiagnostics = Object.freeze([]);
      changed();
      return;
    }
    if (failedAt === generation) {
      changed();
      return;
    }
    if (
      parts.length > 0 &&
      (image === undefined ||
        currentImageId() === undefined ||
        options.gateway.openRevision === undefined)
    ) {
      for (const { record } of parts) if (record.attachment === undefined) record.phase = "waiting";
      changed();
      return;
    }
    for (const { record } of parts) if (record.attachment === undefined) record.phase = "opening";
    changed();
    void succeed(target, desired, parts, removing);
  };
  function schedule(): void {
    if (scheduled) return;
    scheduled = true;
    defer(() => {
      scheduled = false;
      reconcile();
    });
  }
  /**
   * The read a requalification waited for answered (point 4, HOLD): each held program the answer
   * keeps at its revision settles with the answer's entry and reopens its route; one at a moved
   * revision stays held for the succession that updates it in place; one it no longer selects
   * (suspended, removed) closes, reported.
   */
  const resumeHeld = (): void => {
    if (revealing || holder?.requalifying === true) return;
    const desired = installedEntries();
    for (const record of [...records.values()]) {
      if (record.hold === undefined) continue;
      const next = desired.get(record.programId);
      if (next === undefined) {
        reportClosed(record);
        try {
          close(record);
        } finally {
          records.delete(record.programId);
        }
        continue;
      }
      if (next.revisionId !== record.entry.revisionId) continue;
      record.entry = next;
      settleHeld(record, next);
      if (record.reroute && options.gateway.openRevision !== undefined) void reroute(record);
    }
  };
  const selectionChanged = (): void => {
    generation += 1;
    // A release with no selection for the page's programs: a stopped one is reported now, a running
    // one when it closes, whichever of its close and a later answer comes first; an answer that
    // selects it again before it closed keeps it.
    const dropped = holder?.closedByRelease === true && holder.installed === null;
    const desired = dropped ? undefined : installedEntries();
    for (const record of records.values()) {
      if (dropped && record.attachment === undefined) reportClosed(record);
      else if (dropped) record.closing = true;
      else if (desired!.has(record.programId)) record.closing = false;
    }
    resumeHeld();
    if (
      !revealing &&
      (records.size > 0 ||
        (holder?.installed?.selection.selectionId ?? null) !== runningSelectionId)
    )
      schedule();
    changed();
  };

  return Object.freeze({
    follow(next: AttachmentSelectionHolderV1) {
      holder = next;
      const unsubscribe = next.subscribe(selectionChanged);
      if (next.installed !== null) selectionChanged();
      return () => {
        unsubscribe();
        if (holder === next) holder = undefined;
        for (const record of [...records.values()]) close(record);
        records.clear();
        runningSelectionId = null;
      };
    },
    bindLibrary(namespace: Readonly<Record<string, unknown>>) {
      const port = namespace.installedClientImagePort as ProgramClientImagePort | undefined;
      if (port === undefined || typeof port.current !== "function") return () => undefined;
      const previous = image;
      image = port;
      generation += 1;
      if (records.size > 0) schedule();
      return () => {
        if (image === port) image = previous;
      };
    },
    noteSupport(releaseImageId: string, tables: AttachmentSupportTablesV1) {
      support.delete(releaseImageId);
      support.set(releaseImageId, tables);
      const running = currentImageId();
      for (const key of [...support.keys()]) {
        if (support.size <= SUPPORT_IMAGES) break;
        if (key !== running && key !== releaseImageId) support.delete(key);
      }
    },
    releaseInstalled() {
      generation += 1;
      // The release a settled reveal installed is now the page's: kept programs reopen their route.
      // Not while requalifying: the host refuses an unrequalified revision (KST_ATTACHED_REVISION_NOT_EXECUTING).
      if (options.gateway.openRevision !== undefined && holder?.requalifying !== true) {
        for (const record of records.values()) if (record.reroute) void reroute(record);
      }
      if (records.size > 0 || installedEntries().size > 0) schedule();
    },
    revealParticipant(): ClientRevealParticipant {
      let state: "idle" | "committed" | "closed" = "idle";
      /** Its activation binds the old release's server image: new calls wait for the next route. */
      const awaitRoute = (record: ProgramRecord): void => {
        // The installed release opens it (`releaseInstalled`); an earlier reveal's route is void.
        record.reroute = true;
        record.routeToken = {};
        if (record.route === undefined) {
          let open!: () => void;
          const promise = new Promise<void>((resolve) => {
            open = resolve;
          });
          record.route = { promise, open };
        }
      };
      const finish = (settled: boolean): void => {
        if (state !== "committed") return;
        state = "closed";
        revealing = false;
        if (holder?.requalifying === true) {
          // The page runs a release whose selection it has not read yet (point 4, HOLD): every
          // attachment holds, unsettled, until the read answers (`resumeHeld`).
          for (const record of records.values()) {
            if (record.attachment === undefined) continue;
            if (record.hold === undefined) {
              record.hold = record.attachment.hold();
              record.heldFailures = 0;
            }
            if (settled) awaitRoute(record);
          }
          generation += 1;
          changed();
          return;
        }
        const desired = settled ? installedEntries() : undefined;
        for (const record of [...records.values()]) {
          const attachment = record.attachment;
          if (attachment === undefined) continue;
          const next = desired?.get(record.programId);
          if (desired !== undefined && next === undefined) {
            // The release's selection no longer executes it.
            try {
              close(record);
            } finally {
              records.delete(record.programId);
            }
            continue;
          }
          if (next !== undefined && next.revisionId !== record.entry.revisionId) {
            // The release's selection runs another revision, qualified at the new base: the old
            // one never settles there. It detaches (its state resets, coded) and the next
            // succession opens the new revision fresh.
            close(record);
            noteDiagnostics(record, [
              Object.freeze({
                code: "KST_ATTACHED_PROGRAM_START_FAILED",
                fault: "system",
                repairId: "reload-current-release",
                message: `attached program ${record.programId} restarts at ${next.revisionId}: the reveal's selection changed its revision`,
                params: Object.freeze({
                  programId: record.programId,
                  revisionId: record.entry.revisionId,
                  reason: "superseded",
                  causes: Object.freeze(["KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT"]),
                }),
              }) as AttachmentPageDiagnosticV1,
            ]);
            record.entry = next;
            record.phase = "waiting";
            continue;
          }
          if (next !== undefined) record.entry = next;
          // A hold an earlier reveal opened ends here: the release carried its selection.
          if (record.hold !== undefined) settleHeld(record, record.entry);
          else
            try {
              attachment.settle(record.entry);
            } catch {
              /* a settlement contains its own failures */
            }
          if (settled) awaitRoute(record);
        }
        // Every program of the release's selection settled at its revision: the page runs it now.
        if (
          desired !== undefined &&
          [...desired].every(
            ([programId, entry]) =>
              records.get(programId)?.attachment !== undefined &&
              records.get(programId)!.entry.revisionId === entry.revisionId,
          )
        ) {
          runningSelectionId = holder?.installed?.selection.selectionId ?? null;
          successionDiagnostics = Object.freeze([]);
        }
        generation += 1;
        changed();
        schedule();
      };
      return Object.freeze({
        commit() {
          if (state !== "idle") return;
          state = "committed";
          revealing = true;
        },
        settle() {
          finish(true);
        },
        abort() {
          finish(false);
        },
      });
    },
    releaseAll() {
      const ids = new Set<string>([...draining, ...pendingActivations]);
      for (const record of records.values())
        if (record.activationId !== undefined) ids.add(record.activationId);
      draining.clear();
      pendingActivations.clear();
      if (ids.size > 0) void options.gateway.release([...ids], true).catch(() => undefined);
    },
    status,
    subscribe(listener: (next: AttachmentActivationStatusV1) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
}
