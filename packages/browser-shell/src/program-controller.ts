/**
 * The page's program lifecycle controller. It implements the
 * served runtime's `ProgramHost` contract (`@karst/client-runtime`
 * `image/program-host.ts`; this package does not import the client compiler, so the
 * shapes are restated here and a browser-shell test proves they still correspond).
 *
 * One mount:
 *
 * 1. `open` through the project gateway issues one client activation for the page's installed
 *    release. A KST_PROGRAM_ACTIVATION_NOT_READY or KST_PROGRAM_IMAGE_NOT_CURRENT refusal keeps the mount starting while it lives:
 *    - KST_PROGRAM_IMAGE_NOT_CURRENT `reload-current-release` (`image-not-current`): the page's release is not the current one;
 *      the open is retried only after the page installs another release (at once when one was
 *      installed while the refused open ran, e.g. a mount a reveal created). A mount rendered during
 *      the page's cold boot, before any release is installed (the gateway port's
 *      `no-installed-release`), waits for that install the same way.
 *    - `release-pending`: retried with capped backoff only.
 *    - otherwise (compatibility settling): retried with capped backoff, and at once when a status
 *      read shows an eligible head whose head or eligibility changed since the refusal.
 *    A KST_PROGRAM_HEAD_CONFLICT `missing` refusal of a program whose generation reservation is pending (its first
 *    generation run is still running; read through the gateway's generation status) also keeps the mount starting: it opens again on the program's next change or generation
 *    event, an events-stream (re)connect, or the capped pending backoff. A reservation the run
 *    left unfulfilled (it settled without a save), no reservation, a failed read, or a read that
 *    reports the generation record unavailable (its KST_PROGRAM_GENERATION_RECORD_UNREADABLE or store code follows) stops it with
 *    the refusal's codes.
 *    Any other refusal (KST_PROGRAM_SUSPENDED suspended, ...) stops the mount. A KST_PROGRAM_ENDED refusal (the program
 *    was ephemeral and ended: Discard, release or a restart), from the open, the reservation read,
 *    head following or a stream directive, stops it for good: no reopen on a later head, no
 *    pending-reservation retry.
 * 2. The program runtime module (never part of the served library) loads once, on first use, and
 *    `mountProgramClient` installs and renders the opened revision's successor message
 *    (every unit, since a new mount runs no record) with the served
 *    library's image port, a
 *    cross-host dispatch port that posts `{activationId, entryId, encodedArgs}` to the gateway, the
 *    container and the Solid owner of the mount position.
 * 3. Status keeps the settled head and its compatibility (read from the gateway) apart from the
 *    revision this instance actually runs. The settled head is the saved head of a durable program
 *    and the settled in-memory revision of an ephemeral one; status names it `settledHead`, and the
 *    mount follows it the same way for both. Every (re)connect of the project events stream and every
 *    change event re-reads status; a missed event is never relied on. A failed read is retried with
 *    the same capped backoff while a mount of that program lives.
 * 4. A startup refusal stops the mount with its codes. A later stop (`onFailure`) is reported;
 *    nothing retries or repairs it automatically (`repair` runs only when the mount's notice Repair button is clicked).
 * A mount stopped by a compatibility or program fault
 *    ({@link REOPEN_ON_NEW_HEAD_CODES}) reopens once when a status read shows a saved head other
 *    than the revision it stopped on (the saved head, not a streamed candidate), once per such
 *    head: a revision someone saved explicitly, never a model run started here. A stop on the
 *    same head stays stopped. A KST_PROGRAM_HEAD_CONFLICT `missing` stop (no reservation, or the first run ended
 *    unsaved) reopens on the program's first saved head. A cross-host call the owner refuses KST_PROGRAM_DISPATCH_REFUSED for this mount's
 *    own activation as `unknown-activation`, `retired-activation` or `pin-width-shed` also stops
 *    it: the owner could not re-establish its server route (its release is gone, or the host shed
 *    its image), so no later call can succeed. One exception, a race with the page's release install (an
 *    island successor's Frames create the mount): a bind refused KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT `image-mismatch` while
 *    the served library runs another image, or a KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT `rebind-unqualified` stop of a mount that
 *    had no verdict for that reveal, releases the activation and opens again once the release is
 *    installed (at once when it already was), once per installed image.
 * 5. Head following: when status shows an eligible saved head
 *    other than the running revision, the mount follows it in place, once per (running revision,
 *    head). `update` asks the owner, which moves the server side first and answers a client
 *    successor message of the head for the same activation, issued against the record the mount
 *    names as running (`x-karst-interpreted-have`), so it carries only the units that record
 *    lacks and state evidence only for that transition; `mount.update` applies it in place; `updated`
 *    reports the revision the instance then runs, so the owner routes its calls to an activation
 *    of exactly that revision. The mount's cross-host calls wait from the update request until
 *    the report is recorded. One update runs per mount; a newer head read meanwhile is followed
 *    after it settles. A final refusal (the owner's codes other than KST_PROGRAM_ACTIVATION_NOT_READY, KST_PROGRAM_IMAGE_NOT_CURRENT and `retry-after`)
 *    or a failed update (the mount's KST_INTERPRETED_CLIENT_UPDATE_REFUSED, KST_PROGRAM_CLIENT_UPDATE_FAILED) keeps the instance running its
 *    revision, is reported in `error`, and that (running, head) pair is not tried again. A head
 *    the instance cannot take in place (the mount's KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE: another execution profile, module
 *    set, roster, ...) is mounted fresh from the same issued message instead:
 * no state is carried, `runningRevision` is the head and `error` keeps the KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE refusal
 *    as the reason; a fresh mount that fails stops the mount. A
 *    temporary refusal or a gateway failure is retried on the pending backoff or the next status
 *    read, except `image-not-current`, which, like an open, waits until the page installs another
 *    release. The owner's answer, the in-place update and the report are each bounded (10 s): past
 *    it the mount stops (KST_PROGRAM_MOUNT_NOT_UPDATED `update-timeout`, `report-failed`), since its held calls or its
 *    server route would otherwise wait unbounded. Apart from KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE, nothing here disposes and
 *    remounts to follow a head, which would reset state.
 * 6. `dispose` disposes the instance and releases its activation exactly once; `pagehide`
 *    releases every live activation with `keepalive`.
 * 7. A `program-streamed` event reaches every current browser. Each running mount of that
 *    program then asks `stream` for its next directive and applies it in place, one at a time; an
 *    event that arrives meanwhile asks once more afterwards, so a mount behind the stream skips to
 *    the latest candidate. A `streamed` candidate is an unsaved revision: status reads
 *    `streaming: true` with the candidate as `runningRevision`, and head following waits. `ended`
 *    carries the saved revision to return to (the admitted head, or a revert); `streaming` is set
 *    only once a candidate applied (a failed apply leaves it false with the error); once applied and
 *    reported, `streaming` clears and head following resumes. An instance that still runs
 *    streamed code after an abandoned end stops (KST_PROGRAM_PREVIEW_REVERT_FAILED `revert-failed`); after an admitted end
 *    it asks again once and the owner answers the revert. A gateway failure or a temporary
 *    refusal is asked again on the pending backoff; a final refusal while the instance runs
 *    streamed code stops the mount with the owner's codes. Every applied directive is reported
 *    with `updated`, and cross-host calls wait from the request to the report, as for head
 *    following.
 *
 * Supersession: a source edit does not reset a live mount.
 *
 * 1. Before the page commits a successor release in place, its install calls {@link
 *    ProgramController.announceReveal} with the successor and its client image. Nothing
 *    waits: a patch never waits for its mounted programs.
 * 2. At the reveal the mount reads `qualifiedFor(successorImageId, runningRevision)`: true for a
 *    running mount of the announced image, which then follows (the binding advances without
 *    disposing). A mount still opening, or one of an image nobody announced, stops.
 * 3. `onRebinding` (synchronous, as the mount follows the reveal) starts holding the mount's
 *    cross-host calls: they belong to the successor's route from then on. `onRebound` then asks
 *    the owner to rebind the activation, which judges its running revision at the successor's
 *    source and moves its server route there. That judgement is the program's only check of the
 *    edit. Cross-host calls of that mount wait until the rebind answered; a refusal stops the
 *    mount with the owner's codes, and a stop a saved successor can clear (KST_PROGRAM_ACTIVATION_NOT_READY
 *    `successor-pending`) reopens on that successor. Until the answer the mount renders against
 *    the successor's slots unjudged; it makes no server call meanwhile. The status (running
 *    revision included) is unchanged by a rebind.
 *
 * Every stop goes through one path (`stopMount`).
 */
import { workMark } from "@karst/crypto/work";
import {
  createQuestionMount,
  questionPageChannel,
  type QuestionChannel,
} from "@karst/chat/program-question";
import { encodeTransportTuple, decodeOperationResult } from "@karst/server-operation";

import type {
  ClientInterpreterFailure,
  ClientInterpreterStateReset,
} from "@karst/client-runtime/shared-client-adapter";
import type {
  ProgramClientCrossHostCall,
  ProgramClientCrossHostDispatchPort,
  ProgramClientImagePort,
} from "@karst/client-runtime/program-client-binding";
import type {
  ProgramClientMount,
  ProgramClientMountInput,
  ProgramClientMountResult,
  ProgramClientMountUpdateResult,
  ProgramClientSuccessorMessage,
} from "@karst/client-runtime/program-client-mount";

import {
  PROGRAM_REQUEST_MAX_BYTES,
  ProgramGatewayError,
  programArgumentsNotJsonV1,
  programArgumentsTooLargeV1,
  programHostFaultV1,
  ownProgramNameV1,
  programNotReboundV1,
  programNotUpdatedV1,
  programStreamRevertFailedV1,
  type ProgramGenerationGatewayPort,
  type ProgramCallErrorV1,
  type ProgramGatewayPort,
  type ProgramSuccessorWireV1,
  type ProgramWireDiagnosticV1,
  type ProgramWireStatusV1,
} from "./program-protocol";
import {
  ProgramStyleError,
  ProgramStyleEpochError,
  ProgramStyleRefusal,
  type ProgramStylesV1,
  type ProgramStyleRegistry,
} from "./program-style-registry";
import type { ProjectBrowserReleaseV1 } from "./project-browser-protocol";

// ── Host contract (restated from client-runtime `image/program-host.ts`) ───────────────

export interface ProgramHostDiagnostic {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message?: string;
  readonly repair: { readonly id: string; readonly params?: Readonly<Record<string, unknown>> };
}

export interface ProgramMountStatus {
  readonly phase: "starting" | "running" | "stopped";
  readonly settledHead: string | null;
  readonly compatibility: "eligible" | "pending" | "suspended" | "missing" | null;
  readonly runningRevision: string | null;
  readonly streaming: boolean;
  readonly error: readonly ProgramHostDiagnostic[] | null;
  readonly resetSignals: readonly string[];
}

export interface ProgramMountRequest {
  readonly programId?: string;
  readonly name?: string;
  readonly entryId?: string;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly container: Element;
  readonly owner: unknown;
}

export interface ProgramMountHandle {
  status(): ProgramMountStatus;
  /** Null: the name has no program; undefined: a named mount whose name is not resolved yet. */
  programId?(): string | null | undefined;
  /** False: this caller cannot write the program shown, so its conversation is not theirs. */
  writable?(): boolean;
  shownSettledHead?(): string | null;
  subscribe(listener: (status: ProgramMountStatus) => void): () => void;
  dispose(): void;
}

interface ProgramRepairRequest {
  readonly programId: string;
  readonly expectedHead: string;
  readonly problem?: string;
}

type ProgramRepairResult =
  | { readonly ok: true; readonly runId: string }
  | { readonly ok: false; readonly diagnostic: ProgramHostDiagnostic };

export interface ProgramHost {
  mount(request: ProgramMountRequest): ProgramMountHandle;
  repair?(request: ProgramRepairRequest): Promise<ProgramRepairResult>;
}

// ── Controller ──────────────────────────────────────────────────────────────────────────────────

/**
 * The mount's per-reveal decision inputs. `@karst/client-runtime`'s mount input
 * gains them; they are restated here so the controller passes them either way.
 */
interface ProgramClientRevealDecisionInput {
  /**
   * Read synchronously when a successor reveal starts. True: the binding advances to
   * `successorReleaseImageId` without disposing. False or absent: the mount stops at the reveal.
   */
  readonly qualifiedFor?: (successorReleaseImageId: string, programRevisionId: string) => boolean;
  /** Called synchronously once the mount follows the successor, before any refresh re-runs code. */
  readonly onRebinding?: (successorReleaseImageId: string) => void;
  /** Called once after that successor reveal settled with the binding advanced. */
  readonly onRebound?: (successorReleaseImageId: string) => void;
}

/** The lazily loaded program runtime module (`program-runtime-entry.ts`). */
export interface ProgramRuntimeModule {
  mountProgramClient(
    message: ProgramClientSuccessorMessage,
    input: ProgramClientMountInput & ProgramClientRevealDecisionInput,
  ): Promise<ProgramClientMountResult>;
}

export interface ProgramControllerOptions {
  readonly gateway: ProgramGatewayPort;
  readonly styles?: ProgramStyleRegistry;
  readonly questions?: QuestionChannel;
  /**
   * The generation status read. With it, a mount of a program whose first generation
   * run is still running waits for the run instead of stopping KST_PROGRAM_HEAD_CONFLICT `missing`.
   */
  readonly generation?: Pick<ProgramGenerationGatewayPort, "generation"> &
    Partial<Pick<ProgramGenerationGatewayPort, "repair" | "resolveName">>;
  /** Loads the program runtime module; called at most once while it succeeds. */
  readonly loadRuntime: () => Promise<ProgramRuntimeModule>;
  /** Delay before pending retry `attempt` (1-based). Default: 250 ms doubling, capped at 4 s. */
  readonly pendingRetryDelayMs?: (attempt: number) => number;
  /** The owner's bounded wait for pending compatibility inside one `open`. Default 2 s. */
  readonly openWaitMs?: number;
  /**
   * Bound on a post-reveal rebind (past it the mount stops, KST_PROGRAM_MOUNT_NOT_REBOUND `rebind-timeout`) and on the
   * report of a committed in-place update (KST_PROGRAM_MOUNT_NOT_UPDATED `report-failed`). Default 10 s.
   */
  readonly rebindTimeoutMs?: number;
}

export interface ProgramController extends ProgramHost {
  /**
   * The served client library the page booted. Installs this host into that library (the
   * `Program` component reads it there) and binds the library's installed-image port.
   * Answers an undo that rebinds the previous library's port, for a boot that rolls back.
   */
  bindLibrary(namespace: Readonly<Record<string, unknown>>): () => void;
  /** A `program` event named this program. */
  programChanged(programId: string): void;
  nameChanged(name: string): void;
  /** A `program-generation-changed` event named this program: reopen mounts waiting for its run. */
  generationChanged(programId: string): void;
  /** A `program-streamed` event named this program: its current preview changed. */
  programStreamed(programId: string): void;
  /** The project events stream (re)connected: re-read status for every open mount. */
  feedOpened(): void;
  /** The page installed another release: reopen mounts refused as `image-not-current`. */
  releaseInstalled(): void;
  /** `pagehide`: release every live activation with `keepalive`. */
  releaseAll(): void;
  /**
   * The page is about to commit `successor` in place; its client image is `successorClientImageId`.
   * Running mounts follow that reveal and are judged after it. Never throws.
   */
  announceReveal(successor: ProjectBrowserReleaseV1, successorClientImageId: string): void;
}

const defaultPendingRetryDelayMs = (attempt: number): number =>
  Math.min(250 * 2 ** (Math.max(attempt, 1) - 1), 4_000);
const RELEASE_BATCH = 256;
/** KST_PROGRAM_DISPATCH_REFUSED reasons for a call that mean the mount's activation has no server route left. */
const ROUTE_GONE = new Set(["unknown-activation", "retired-activation", "pin-width-shed"]);
const STATUS_BATCH = 64;
/** Above the owner's verdict wait plus a server activation start on a reachable host. */
const REBIND_TIMEOUT_MS = 10_000;

/**
 * A cross-host call that did not return. A `refusal` carries the owner's or this host's coded
 * fields; an `authored` throw carries only the name and message the server entry threw.
 */
export class ProgramCallFailure extends Error {
  readonly origin: ProgramCallErrorV1["origin"];
  readonly code: string | undefined;
  readonly fault: "user" | "system" | undefined;
  readonly reason: string | undefined;
  readonly repair: ProgramCallErrorV1["repair"];

  constructor(error: ProgramCallErrorV1) {
    super(error.message);
    this.name = error.name;
    this.origin = error.origin;
    this.code = error.code;
    this.fault = error.fault;
    this.reason = error.reason;
    this.repair = error.repair;
  }
}

function callFailureOf(diagnostic: ProgramWireDiagnosticV1): ProgramCallFailure {
  const reason = diagnostic.repair.params?.reason;
  return new ProgramCallFailure({
    origin: "refusal",
    name: "ProgramCallFailure",
    message: diagnostic.message,
    code: diagnostic.code,
    fault: diagnostic.fault,
    ...(typeof reason === "string" ? { reason } : {}),
    repair: diagnostic.repair,
  });
}

/** A call queued behind a rebind that stopped the mount fails with the stop's first cause. */
function stoppedCallFailure(record: { readonly status: ProgramMountStatus }): ProgramCallFailure {
  const cause = record.status.error?.[0];
  if (cause === undefined) {
    return new ProgramCallFailure({
      origin: "refusal",
      name: "ProgramCallFailure",
      message: "the program mount stopped",
    });
  }
  const reason = cause.repair.params?.reason;
  return new ProgramCallFailure({
    origin: "refusal",
    name: "ProgramCallFailure",
    message: cause.message ?? cause.code,
    code: cause.code,
    fault: cause.fault,
    ...(typeof reason === "string" ? { reason } : {}),
    repair: cause.repair as ProgramCallErrorV1["repair"],
  });
}

type CodedDiagnostic = Readonly<{
  code: string;
  fault: "user" | "system";
  message?: string;
  reason?: string;
  repair: Readonly<{ id: string; params?: Readonly<Record<string, unknown>> }>;
}>;

function hostDiagnostic(diagnostic: CodedDiagnostic): ProgramHostDiagnostic {
  const message = diagnostic.message ?? diagnostic.reason;
  return Object.freeze({
    code: diagnostic.code,
    fault: diagnostic.fault,
    ...(message === undefined ? {} : { message }),
    repair: Object.freeze({
      id: diagnostic.repair.id,
      ...(diagnostic.repair.params === undefined ? {} : { params: diagnostic.repair.params }),
    }),
  });
}

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * How a KST_PROGRAM_ACTIVATION_NOT_READY or KST_PROGRAM_IMAGE_NOT_CURRENT open refusal is retried: `release` waits for the page to install another release
 * (`reload-current-release`), `backoff` only on the timer (`release-pending`), `settling` on the
 * timer or at once when an eligible status read changed since the refusal. `generation` (a KST_PROGRAM_HEAD_CONFLICT
 * `missing` refusal while the program's reservation is pending) waits for the program's next
 * change or generation event, a status read that shows a head, an events-stream (re)connect, or
 * the capped backoff timer.
 */
type PendingRetry = "release" | "backoff" | "settling" | "generation";

function pendingRetryOf(diagnostic: ProgramWireDiagnosticV1): PendingRetry {
  if (diagnostic.repair.id === "reload-current-release") return "release";
  return diagnostic.repair.params?.reason === "release-pending" ? "backoff" : "settling";
}

/** The last status read of a program: undefined before any read, null when it has no head (no row, or ended). */
type StatusRead =
  | Readonly<{
      head: string;
      eligibility: Exclude<ProgramWireStatusV1["eligibility"], "ended">;
    }>
  | null
  | undefined;

/** The compatibility an open refusal states, when it states one. */
function refusedCompatibility(
  diagnostics: readonly ProgramWireDiagnosticV1[],
): ProgramMountStatus["compatibility"] | undefined {
  const first = diagnostics[0];
  if (
    first?.code === "KST_PROGRAM_ACTIVATION_NOT_READY" ||
    first?.code === "KST_PROGRAM_IMAGE_NOT_CURRENT"
  )
    return "pending";
  if (first?.code === "KST_PROGRAM_SUSPENDED") return "suspended";
  if (first?.code === "KST_PROGRAM_HEAD_CONFLICT" && first.repair.params?.reason === "missing")
    return "missing";
  return undefined;
}

function sameStatus(left: ProgramMountStatus, right: ProgramMountStatus): boolean {
  return (
    left.phase === right.phase &&
    left.settledHead === right.settledHead &&
    left.compatibility === right.compatibility &&
    left.runningRevision === right.runningRevision &&
    left.streaming === right.streaming &&
    left.error === right.error &&
    left.resetSignals.length === right.resetSignals.length &&
    left.resetSignals.every((name, index) => name === right.resetSignals[index])
  );
}

interface MountRecord {
  readonly request: ProgramMountRequest & { readonly programId: string };
  readonly styleRevisions: Map<string, ProgramStylesV1>;
  settledStyles: ProgramStylesV1 | undefined;
  shownSettledHead: string | null;
  status: ProgramMountStatus;
  readonly listeners: Set<(status: ProgramMountStatus) => void>;
  disposed: boolean;
  /** The client activation this mount holds, until released. */
  activationId: string | undefined;
  released: boolean;
  mounted:
    | Pick<
        ProgramClientMount,
        | "dispose"
        | "update"
        | "programRevisionId"
        | "recordId"
        | "units"
        | "preview"
        | "revertPreview"
      >
    | undefined;
  /** A pending open retry: its kind, the status read at the refusal, the timer and its immediate form. */
  retry:
    | {
        readonly kind: PendingRetry;
        readonly refusedAt: StatusRead;
        readonly timer: ReturnType<typeof setTimeout> | undefined;
        readonly now: () => void;
      }
    | undefined;
  attempts: number;
  /** The last status read of this mount's program. */
  read: StatusRead;
  /** The (running revision, saved head) pair head following last started for. */
  followed: string | undefined;
  /** The head following in flight; one per mount. */
  following: Promise<void> | undefined;
  /** Set from a head update's request until its report settled; cross-host calls wait for it. */
  holding: Promise<void> | undefined;
  /** A temporary head-following refusal's retry, on the pending backoff. */
  followRetry: ReturnType<typeof setTimeout> | undefined;
  followAttempts: number;
  /** The (running, head) pair refused `image-not-current`: followed again once a release installs. */
  followOnRelease: string | undefined;
  /**
   * Set by `onRebinding`: `open` answers the calls it holds once the announced rebind moved the
   * route (true) or the mount stopped (false); `earlier` is the rebind before it.
   */
  rebindGate:
    | { readonly open: (ok: boolean) => void; readonly earlier: Promise<boolean> | undefined }
    | undefined;
  /** The announced reveal this mount followed, until its rebind. */
  reveal: AnnouncedReveal | undefined;
  /** The stream directive run in flight; one per mount. */
  streamPull: Promise<void> | undefined;
  /** A streamed event arrived while `streamPull` ran: ask once more, for the latest candidate. */
  streamAgain: boolean;
  /** The streamed, unsaved revision the instance runs, if any. */
  streamedRevision: string | undefined;
  /** Last stream directive applied to this instance; metadata may change without a new revision. */
  streamedCursor: Readonly<{ streamId: string; seq: number }> | undefined;
  /** The stream whose `ended` message already failed to take the instance off streamed code once. */
  streamEndFailed: string | undefined;
  /** A stream ask that failed in transport or was refused temporarily, retried on the pending backoff. */
  streamRetry: ReturnType<typeof setTimeout> | undefined;
  streamAttempts: number;
  /** `releaseInstalled` calls seen when the last open started. */
  openEpoch: number;
  /** Installed client images this mount already reopened once for (an island successor's race). */
  readonly reopenedFor: Set<string>;
  /** A reservation read answered `fulfilled` after a `missing` refusal, and the mount opened once more. */
  reservationReopened: boolean;
  /** The rebind in flight; resolves false when it stopped the mount. Calls wait for it. */
  rebinding: Promise<boolean> | undefined;
  /**
   * The revision a compatibility or program stop happened on, or {@link NO_HEAD} for a KST_PROGRAM_HEAD_CONFLICT
   * `missing` stop; a new saved head reopens the mount.
   */
  stoppedOn: string | undefined;
  /** Saved heads this mount already reopened for after such a stop (one reopen per new head). */
  readonly reopenedHeads: Set<string>;
}

/**
 * Stops that a newly saved revision can clear: the saved head's compatibility (KST_PROGRAM_ACTIVATION_NOT_READY,
 * KST_PROGRAM_IMAGE_NOT_CURRENT, KST_PROGRAM_SUSPENDED, also as a source-edit stop's reasons) and the program's own client faults (KST_PROGRAM_CLIENT_JSX_UNSUPPORTED–
 * KST_PROGRAM_CLIENT_ENTRY_INVALID). The served runtime's `REPAIRABLE_STOP_CODES`, restated (a browser-shell test asserts
 * they are equal).
 */
export const REOPEN_ON_NEW_HEAD_CODES: ReadonlySet<string> = new Set([
  "KST_PROGRAM_CLIENT_JSX_UNSUPPORTED",
  "KST_PROGRAM_CLIENT_RESOURCES_EXHAUSTED",
  "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
  "KST_PROGRAM_CLIENT_ENTRY_INVALID",
  "KST_PROGRAM_ACTIVATION_NOT_READY",
  "KST_PROGRAM_SUSPENDED",
  "KST_PROGRAM_IMAGE_NOT_CURRENT",
]);

/** `stoppedOn` of a program that had no saved head (KST_PROGRAM_HEAD_CONFLICT `missing`): its first head reopens it. */
const NO_HEAD = "";

/** KST_PROGRAM_ENDED: the mount's ephemeral program ended (Discard, release or a restart). Terminal. */
const PROGRAM_ENDED = "KST_PROGRAM_ENDED";
const ended = (diagnostics: readonly { readonly code: string }[]): boolean =>
  diagnostics.some((row) => row.code === PROGRAM_ENDED);

/**
 * The revision a stop happened on: the running one (the saved head while it ran streamed, unsaved
 * code), else the refused head, else the saved head read.
 */
function stopRevision(
  record: MountRecord,
  diagnostics: readonly ProgramHostDiagnostic[],
): string | undefined {
  const status = record.status;
  if (status.streaming || record.streamedRevision !== undefined)
    return record.read?.head ?? status.settledHead ?? undefined;
  if (status.runningRevision !== null) return status.runningRevision;
  for (const diagnostic of diagnostics) {
    const revisionId = diagnostic.repair.params?.revisionId;
    if (typeof revisionId === "string") return revisionId;
  }
  return status.settledHead ?? undefined;
}

interface AnnouncedReveal {
  readonly imageId: string;
  readonly successor: ProjectBrowserReleaseV1;
}

/**
 * A reset state primitive as status names it: `modulePath#Declaration:binding`, or `primitive#index` (its
 * position among the declaration's resets of that primitive) without a binding.
 */
function resetName(reset: ClientInterpreterStateReset): string {
  return `${reset.declaration}:${reset.binding ?? `${reset.primitive}#${String(reset.index)}`}`;
}

const INITIAL_STATUS: ProgramMountStatus = Object.freeze({
  phase: "starting",
  settledHead: null,
  compatibility: null,
  runningRevision: null,
  streaming: false,
  error: null,
  resetSignals: Object.freeze([]),
});

export function createProgramController(options: ProgramControllerOptions): ProgramController {
  const gateway = options.gateway;
  const pendingDelay = options.pendingRetryDelayMs ?? defaultPendingRetryDelayMs;
  const openWaitMs = options.openWaitMs ?? 2_000;
  /** The in-place reveal the page announced last; a mount follows only that image. */
  let announced: AnnouncedReveal | undefined;
  const rebindTimeoutMs = options.rebindTimeoutMs ?? REBIND_TIMEOUT_MS;
  const records = new Set<MountRecord>();
  let image: ProgramClientImagePort | undefined;
  let runtime: Promise<ProgramRuntimeModule> | undefined;
  const dirty = new Set<string>();
  let reading = false;
  /** Programs whose last status read failed, retried on one capped-backoff timer. */
  const unread = new Set<string>();
  let statusRetry: ReturnType<typeof setTimeout> | undefined;
  let statusFailures = 0;
  /** Counts `releaseInstalled` calls: a reopen whose release was installed meanwhile runs at once. */
  let releaseEpoch = 0;
  /**
   * Change and generation notices per program, and (re)connects for all: a reservation read that
   * raced a notice of its program reopens at once.
   */
  const notices = new Map<string, number>();
  let reconnects = 0;
  const noticeEpoch = (programId: string): string =>
    `${String(reconnects)}:${String(notices.get(programId) ?? 0)}`;

  const loadRuntime = (): Promise<ProgramRuntimeModule> => {
    runtime ??= options
      .loadRuntime()
      .then((module) => {
        if (
          typeof (module as Partial<ProgramRuntimeModule> | null)?.mountProgramClient !== "function"
        ) {
          throw new TypeError("the program runtime module does not export mountProgramClient");
        }
        return module;
      })
      .catch((error: unknown) => {
        // A later mount may try again; this one reports the failure.
        runtime = undefined;
        throw error;
      });
    return runtime;
  };

  const update = (record: MountRecord, patch: Partial<ProgramMountStatus>): void => {
    const next = Object.freeze({ ...record.status, ...patch });
    if (sameStatus(next, record.status)) return;
    record.status = next;
    for (const listener of [...record.listeners]) {
      try {
        listener(next);
      } catch {
        /* a listener cannot affect the mount */
      }
    }
  };

  /** Read through a call: an `onFailure` stop can land while `start` awaits the mount. */
  const stopped = (record: MountRecord): boolean => record.status.phase === "stopped";

  const release = (record: MountRecord): void => {
    const activationId = record.activationId;
    if (activationId === undefined || record.released) return;
    record.released = true;
    options.styles?.release(record);
    void gateway.release([activationId]).catch(() => undefined);
  };

  const clearRetry = (record: MountRecord): void => {
    if (record.retry === undefined) return;
    if (record.retry.timer !== undefined) clearTimeout(record.retry.timer);
    record.retry = undefined;
  };

  const clearFollowRetry = (record: MountRecord): void => {
    if (record.followRetry !== undefined) clearTimeout(record.followRetry);
    record.followRetry = undefined;
  };

  const clearStreamRetry = (record: MountRecord): void => {
    if (record.streamRetry !== undefined) clearTimeout(record.streamRetry);
    record.streamRetry = undefined;
  };

  const openRebindGate = (record: MountRecord, ok: boolean): void => {
    const gate = record.rebindGate;
    record.rebindGate = undefined;
    gate?.open(ok);
  };

  /** The one stop path: startup refusals, later stops and host faults. Nothing retries a stop. */
  const stopMount = (
    record: MountRecord,
    diagnostics: readonly ProgramHostDiagnostic[],
    compatibility?: ProgramMountStatus["compatibility"],
  ): void => {
    clearRetry(record);
    clearFollowRetry(record);
    clearStreamRetry(record);
    openRebindGate(record, false);
    // An ended program (KST_PROGRAM_ENDED) is terminal: nothing reopens it.
    record.stoppedOn = ended(diagnostics)
      ? undefined
      : diagnostics.some(
            (row) =>
              row.code === "KST_PROGRAM_HEAD_CONFLICT" && row.repair.params?.reason === "missing",
          )
        ? NO_HEAD
        : diagnostics.some((row) => REOPEN_ON_NEW_HEAD_CODES.has(row.code))
          ? stopRevision(record, diagnostics)
          : undefined;
    const mounted = record.mounted;
    record.mounted = undefined;
    try {
      mounted?.dispose();
    } finally {
      release(record);
      update(record, {
        phase: "stopped",
        error: Object.freeze([...diagnostics]),
        ...(compatibility === undefined ? {} : { compatibility }),
      });
    }
  };

  /**
   * A stopped mount whose stop a new revision can clear opens again on a saved head other than the
   * one it stopped on, once per head. Nothing here starts a generation run.
   */
  const reopenOnNewHead = (record: MountRecord, head: string | null): boolean => {
    const stoppedOn = record.stoppedOn;
    if (
      record.disposed ||
      !stopped(record) ||
      stoppedOn === undefined ||
      head === null ||
      head === stoppedOn ||
      record.reopenedHeads.has(head)
    ) {
      return false;
    }
    record.reopenedHeads.add(head);
    record.stoppedOn = undefined;
    record.activationId = undefined;
    record.released = false;
    record.reveal = undefined;
    record.followed = undefined;
    record.streamedRevision = undefined;
    record.streamedCursor = undefined;
    record.attempts = 0;
    update(record, {
      phase: "starting",
      runningRevision: null,
      streaming: false,
      resetSignals: Object.freeze([]),
      error: null,
    });
    queueMicrotask(() => {
      void start(record);
    });
    return true;
  };

  const hostFault = (
    record: MountRecord,
    error: unknown,
    fallback: "gateway-unavailable" | "runtime-unavailable",
  ) =>
    error instanceof ProgramStyleError ||
    error instanceof ProgramStyleEpochError ||
    error instanceof ProgramStyleRefusal
      ? hostDiagnostic(error)
      : hostDiagnostic(
          programHostFaultV1(
            error instanceof ProgramGatewayError ? error.reason : fallback,
            record.request.programId,
            detail(error),
          ),
        );

  /**
   * A committed release cannot style this mount's classes: it stops with
   * the server's coded refusal, the page's KST_STYLE_TRANSFER_INVARIANT_BROKEN, or KST_PROGRAM_MOUNT_HOST_FAILED for a `/styles` transport failure,
   * as an open in that epoch would.
   */
  const styleStop =
    (record: MountRecord) =>
    (error: unknown): void => {
      if (record.disposed || stopped(record)) return;
      stopMount(
        record,
        error instanceof ProgramStyleRefusal && error.diagnostics.length > 0
          ? error.diagnostics.map(hostDiagnostic)
          : [hostFault(record, error, "gateway-unavailable")],
      );
    };

  const dispatchFor = (record: MountRecord): ProgramClientCrossHostDispatchPort =>
    Object.freeze({
      async dispatch(call: ProgramClientCrossHostCall): Promise<unknown> {
        const target =
          call.querySourceId === undefined
            ? { entryId: call.entryId }
            : { querySourceId: call.querySourceId };
        const encoded = encodeTransportTuple(call.args);
        if (!encoded.ok) {
          const path =
            "$" + (encoded.failure.path ?? []).map((part) => `[${JSON.stringify(part)}]`).join("");
          throw callFailureOf(programArgumentsNotJsonV1(call.activationId, target, path));
        }
        // The gateway caps a request body; refuse here with a coded diagnostic instead of its 413.
        const bytes = new TextEncoder().encode(
          JSON.stringify({
            revision: 1,
            activationId: call.activationId,
            ...target,
            encodedArgs: encoded.encoded,
          }),
        ).byteLength;
        if (bytes > PROGRAM_REQUEST_MAX_BYTES) {
          throw callFailureOf(
            programArgumentsTooLargeV1(call.activationId, target, bytes, PROGRAM_REQUEST_MAX_BYTES),
          );
        }
        // An in-place update between its message and its report: the call waits until the owner
        // routes the revision the instance runs.
        if (record.holding !== undefined) await record.holding;
        if (stopped(record)) throw stoppedCallFailure(record);
        // A rebind in flight: the call waits for the route to move, and fails with the stop's
        // cause if the rebind stopped the mount instead.
        const rebinding = record.rebinding;
        if (rebinding !== undefined && !(await rebinding)) throw stoppedCallFailure(record);
        let answer;
        try {
          answer = await gateway.call({
            activationId: call.activationId,
            ...target,
            encodedArgs: encoded.encoded,
          });
        } catch (error) {
          throw callFailureOf(
            programHostFaultV1(
              error instanceof ProgramGatewayError ? error.reason : "gateway-unavailable",
              record.request.programId,
              detail(error),
            ),
          );
        }
        if (answer.kind === "failed") {
          const error = answer.error;
          // The owner could not re-establish this mount's server route: no later call can succeed.
          if (
            error.origin === "refusal" &&
            error.code === "KST_PROGRAM_DISPATCH_REFUSED" &&
            error.fault !== undefined &&
            error.repair !== undefined &&
            ROUTE_GONE.has(error.reason ?? "") &&
            error.repair.params?.activationId === call.activationId &&
            !record.disposed &&
            !stopped(record)
          ) {
            stopMount(record, [
              hostDiagnostic({
                code: error.code,
                fault: error.fault,
                message: error.message,
                repair: error.repair,
              }),
            ]);
          }
          throw new ProgramCallFailure(error);
        }
        const decoded = decodeOperationResult(answer.encodedResult);
        if (!decoded.ok) {
          throw callFailureOf(
            programHostFaultV1(
              "gateway-unavailable",
              record.request.programId,
              `invalid operation result: ${decoded.failure.reason}`,
            ),
          );
        }
        return decoded.value;
      },
    });

  /**
   * A mount raced a release install: it opened for the page's installed release while the served
   * library already ran another client image (an island successor's Frames create it), or it was
   * still opening at a reveal and so did not follow it. Nothing it ran is wrong, only early:
   * release the activation and open again once the page installed its release, once per installed
   * image. Answers false when this image was already retried, and the caller stops the mount.
   */
  const reopenAtRelease = (
    record: MountRecord,
    installedImageId: string,
    diagnostics: readonly ProgramHostDiagnostic[],
  ): boolean => {
    if (record.disposed || record.reopenedFor.has(installedImageId)) return false;
    record.reopenedFor.add(installedImageId);
    clearFollowRetry(record);
    clearStreamRetry(record);
    openRebindGate(record, false);
    const mounted = record.mounted;
    record.mounted = undefined;
    try {
      mounted?.dispose();
    } catch {
      /* already disposed by its stop */
    }
    release(record);
    record.activationId = undefined;
    record.released = false;
    record.reveal = undefined;
    record.followed = undefined;
    record.streamedRevision = undefined;
    record.streamedCursor = undefined;
    update(record, {
      phase: "starting",
      runningRevision: null,
      streaming: false,
      resetSignals: Object.freeze([]),
      error: Object.freeze([...diagnostics]),
    });
    if (record.openEpoch !== releaseEpoch) {
      // The page already installed another release since this open started.
      record.openEpoch = releaseEpoch;
      queueMicrotask(() => {
        void start(record);
      });
    } else {
      scheduleRetry(record, "release");
    }
    return true;
  };

  /** The image the served library runs now; undefined when it names none or cannot answer. */
  const currentImageId = (port: ProgramClientImagePort): string | undefined => {
    try {
      const id = (port.current() as { readonly releaseImageId?: unknown } | undefined)
        ?.releaseImageId;
      return typeof id === "string" ? id : undefined;
    } catch {
      return undefined;
    }
  };

  /** The KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT image ids a bind or stop diagnostic names. */
  const imageIdsOf = (diagnostic: {
    readonly code: string;
    readonly repair: { readonly params?: unknown };
  }) => {
    const params = (diagnostic.repair.params ?? {}) as {
      readonly reason?: unknown;
      readonly boundReleaseImageId?: unknown;
      readonly installedReleaseImageId?: unknown;
    };
    return diagnostic.code !== "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT"
      ? undefined
      : {
          reason: params.reason,
          bound:
            typeof params.boundReleaseImageId === "string" ? params.boundReleaseImageId : undefined,
          installed:
            typeof params.installedReleaseImageId === "string"
              ? params.installedReleaseImageId
              : undefined,
        };
  };

  const onStopped = (record: MountRecord, failure: ClientInterpreterFailure): void => {
    // Reported, never retried or repaired. Except a mount that did
    // not follow a reveal because it was still opening: nothing it ran is wrong, so it reopens
    // once for the installed release.
    const stop = imageIdsOf(failure.diagnostic);
    if (stop?.reason === "rebind-unqualified" && record.reveal === undefined) {
      const installed = stop.installed ?? (image === undefined ? undefined : currentImageId(image));
      if (
        installed !== undefined &&
        reopenAtRelease(record, installed, [hostDiagnostic(failure.diagnostic)])
      )
        return;
    }
    stopMount(record, [hostDiagnostic(failure.diagnostic)]);
  };

  /**
   * The mount reads it synchronously at the start of each successor reveal: a running mount of the
   * announced image follows it, and its rebind judges it afterwards.
   */
  const qualifiedFor = (
    record: MountRecord,
    successorImageId: string,
    programRevisionId: string,
  ): boolean => {
    const reveal = announced;
    if (
      record.disposed ||
      stopped(record) ||
      reveal?.imageId !== successorImageId ||
      record.status.phase !== "running" ||
      record.mounted?.programRevisionId !== programRevisionId ||
      record.activationId === undefined ||
      record.released
    ) {
      return false;
    }
    record.reveal = reveal;
    return true;
  };

  /**
   * The mount follows a reveal: from here on its cross-host calls belong to the successor's route,
   * so they wait until `onRebound`'s route move answered (or the mount stopped).
   */
  const onRebinding = (record: MountRecord): void => {
    if (record.disposed || stopped(record) || record.rebindGate !== undefined) return;
    const earlier = record.rebinding;
    const gate = new Promise<boolean>((resolve) => {
      record.rebindGate = { open: resolve, earlier };
    });
    const chained = earlier === undefined ? gate : earlier.then((ok) => (ok ? gate : false));
    record.rebinding = chained;
    void chained.then(() => {
      if (record.rebinding === chained) record.rebinding = undefined;
    });
  };

  /** The binding advanced to `successorImageId`: move the activation's server route after it. */
  const onRebound = (record: MountRecord, successorImageId: string): void => {
    const reveal = record.reveal;
    const activationId = record.activationId;
    if (record.disposed || stopped(record) || activationId === undefined) return;
    if (reveal === undefined || reveal.imageId !== successorImageId) {
      stopMount(record, [
        hostDiagnostic(
          programNotReboundV1("verdict-missing", record.request.programId, activationId),
        ),
      ]);
      return;
    }
    // One reveal, one rebind: a later reveal is followed again.
    record.reveal = undefined;
    // The gate `onRebinding` set holds calls until this route move answers; the move itself waits
    // only for an in-place update's report, so the owner judges the revision the instance runs.
    const gate = record.rebindGate;
    record.rebindGate = undefined;
    const earlier = (gate === undefined ? record.rebinding : gate.earlier) ?? Promise.resolve(true);
    const holding = record.holding ?? Promise.resolve();
    const previous = holding.then(() => earlier);
    const run = previous.then(async (ok): Promise<boolean> => {
      if (!ok || record.disposed || stopped(record)) return false;
      let answer;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        answer = await Promise.race([
          gateway.rebind(activationId, reveal.successor),
          new Promise<"timeout">((resolve) => {
            timer = setTimeout(() => resolve("timeout"), rebindTimeoutMs);
          }),
        ]);
      } catch (error) {
        if (!record.disposed && !stopped(record))
          stopMount(record, [hostFault(record, error, "gateway-unavailable")]);
        return false;
      } finally {
        clearTimeout(timer);
      }
      if (answer === "timeout") {
        // Queued calls never wait unbounded: the mount stops (and releases its activation).
        if (!record.disposed && !stopped(record)) {
          stopMount(record, [
            hostDiagnostic(
              programNotReboundV1("rebind-timeout", record.request.programId, activationId),
            ),
          ]);
        }
        return false;
      }
      if (answer.kind === "refused") {
        if (!record.disposed && !stopped(record))
          stopMount(record, answer.diagnostics.map(hostDiagnostic));
        return false;
      }
      return !record.disposed && !stopped(record);
    });
    if (gate === undefined) {
      record.rebinding = run;
      void run.then(() => {
        if (record.rebinding === run) record.rebinding = undefined;
      });
    } else {
      void run.then(gate.open);
    }
  };

  const withStyles = async <T>(
    record: MountRecord,
    styles: ProgramStylesV1 | undefined,
    revisionId: string,
    run: () => Promise<T>,
    installed?: (value: T) => boolean,
    provisional = false,
  ): Promise<T> => {
    if (options.styles === undefined) return run();
    if (styles === undefined) throw new ProgramStyleError("Program answer carries no styles");
    const transaction = await options.styles.beginRevision(record, styles, styleStop(record));
    try {
      if (record.disposed || stopped(record))
        throw new ProgramStyleError("Program mount ended during style preparation");
      const value = await run();
      if (
        !record.disposed &&
        !stopped(record) &&
        (installed?.(value) ?? record.mounted?.programRevisionId === revisionId)
      ) {
        transaction.commit();
        record.styleRevisions.set(revisionId, styles);
        if (!provisional) record.settledStyles = styles;
        for (const [id, payload] of record.styleRevisions) {
          if (id !== revisionId && payload !== record.settledStyles)
            record.styleRevisions.delete(id);
        }
      } else {
        transaction.rollback();
        const actual =
          record.mounted === undefined
            ? undefined
            : record.styleRevisions.get(record.mounted.programRevisionId);
        if (!record.disposed && !stopped(record) && actual !== undefined) {
          const restored = await options.styles.beginRevision(record, actual, styleStop(record));
          // Disposed or stopped while that waited (behind a release): its release already ran,
          // so committing would count the classes again with nothing left to release them.
          if (record.disposed || stopped(record)) restored.rollback();
          else restored.commit();
        }
      }
      return value;
    } catch (error) {
      transaction.rollback();
      throw error;
    }
  };

  /** Mount one issued successor message at the record's position, wired to this controller. */
  const mountMessage = (
    record: MountRecord,
    module: ProgramRuntimeModule,
    port: ProgramClientImagePort,
    message: ProgramSuccessorWireV1,
    retained?: ProgramClientMount["units"],
  ): Promise<ProgramClientMountResult> => {
    const { entryId, props, container, owner } = record.request;
    return module.mountProgramClient(message, {
      ...(retained === undefined ? {} : { retained }),
      image: port,
      dispatch: dispatchFor(record),
      container,
      owner,
      programId: record.request.programId,
      ...(entryId === undefined ? {} : { entryId }),
      ...(props === undefined ? {} : { props }),
      onFailure: (failure) => onStopped(record, failure),
      qualifiedFor: (successorImageId, programRevisionId) =>
        qualifiedFor(record, successorImageId, programRevisionId),
      onRebinding: () => onRebinding(record),
      onRebound: (successorImageId) => onRebound(record, successorImageId),
    });
  };

  /** `work` settles within the page's bound, or answers `timeout`. */
  const bounded = async <T>(work: Promise<T>): Promise<T | "timeout"> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<"timeout">((resolve) => {
          timer = setTimeout(() => resolve("timeout"), rebindTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  /** A head update that did not settle in time: the calls it holds would wait unbounded. */
  const updateTimedOut = (record: MountRecord, activationId: string, revisionId: string): void => {
    if (record.disposed || stopped(record)) return;
    stopMount(record, [
      hostDiagnostic(
        programNotUpdatedV1("update-timeout", record.request.programId, activationId, revisionId),
      ),
    ]);
  };

  /** A committed update whose revision the owner did not record: its server route is unknown. */
  const reportFailed = (
    record: MountRecord,
    activationId: string,
    revisionId: string,
    causes: readonly ProgramHostDiagnostic[],
  ): void => {
    if (record.disposed || stopped(record)) return;
    stopMount(record, [
      hostDiagnostic(
        programNotUpdatedV1("report-failed", record.request.programId, activationId, revisionId),
      ),
      ...causes,
    ]);
  };

  /** Report the revision the instance runs after an update; resolves null when recorded, else the causes. */
  const report = async (
    record: MountRecord,
    activationId: string,
    revisionId: string,
  ): Promise<readonly ProgramHostDiagnostic[] | null> => {
    try {
      const answer = await bounded(gateway.updated(activationId, revisionId));
      if (answer === "timeout") return [];
      return answer.kind === "recorded" ? null : answer.diagnostics.map(hostDiagnostic);
    } catch (error) {
      return [hostFault(record, error, "gateway-unavailable")];
    }
  };

  /**
   * A saved head the instance cannot take in place (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE: another execution profile, module
   * set, roster, ...) mounts fresh from the message the owner issued for the same activation.
   * No runtime state is carried; status keeps the KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE refusal as
   * the reason everything reset. The owner already moved the server side, so the report of the
   * target follows as for an in-place update. A fresh mount that fails stops the mount: the
   * previous revision is gone. The caller holds cross-host calls until this settles.
   */
  const remount = async (
    record: MountRecord,
    mounted: NonNullable<MountRecord["mounted"]>,
    activationId: string,
    revisionId: string,
    message: ProgramSuccessorWireV1,
    reasons: readonly ProgramHostDiagnostic[],
  ): Promise<void> => {
    const live = (): boolean => !record.disposed && !stopped(record);
    let module: ProgramRuntimeModule;
    try {
      module = await loadRuntime();
    } catch (error) {
      if (live() && record.mounted === mounted)
        stopMount(record, [...reasons, hostFault(record, error, "runtime-unavailable")]);
      return;
    }
    if (!live() || record.mounted !== mounted) return;
    const port = image;
    record.mounted = undefined;
    try {
      mounted.dispose();
    } catch {
      /* disposal is exception-safe: nothing of it stays mounted */
    }
    update(record, { runningRevision: null, resetSignals: Object.freeze([]) });
    if (port === undefined) {
      stopMount(record, [
        ...reasons,
        hostDiagnostic(
          programHostFaultV1(
            "runtime-unavailable",
            record.request.programId,
            "no served client library is bound to this page",
          ),
        ),
      ]);
      return;
    }
    // The message was issued against the record the previous instance ran: the fresh mount takes
    // the units that record shares with the head from it.
    const mounting = mountMessage(record, module, port, message, mounted.units);
    let result: ProgramClientMountResult | "timeout";
    try {
      result = await bounded(mounting);
    } catch (error) {
      if (live()) stopMount(record, [...reasons, hostFault(record, error, "runtime-unavailable")]);
      return;
    }
    if (result === "timeout") {
      void mounting.then(
        (late) => {
          if (late.ok) late.mount.dispose();
        },
        () => undefined,
      );
      if (live()) {
        stopMount(record, [
          hostDiagnostic(
            programNotUpdatedV1(
              "update-timeout",
              record.request.programId,
              activationId,
              revisionId,
            ),
          ),
          ...reasons,
        ]);
      }
      return;
    }
    if (!live()) {
      if (result.ok) result.mount.dispose();
      return;
    }
    if (!result.ok) {
      stopMount(record, [...reasons, ...result.diagnostics.map(hostDiagnostic)]);
      return;
    }
    const fresh = result.mount;
    record.mounted = fresh;
    const now = fresh.programRevisionId;
    const causes = await report(record, activationId, now);
    if (!live() || record.mounted !== fresh) return;
    if (causes !== null) {
      reportFailed(record, activationId, now, causes);
      return;
    }
    record.shownSettledHead = now;
    update(record, {
      runningRevision: now,
      error: Object.freeze([...reasons]),
      resetSignals: Object.freeze([]),
    });
  };

  /** A refusal that may clear by itself: retried on the pending backoff or the next status read. */
  const temporary = (diagnostics: readonly ProgramWireDiagnosticV1[]): boolean => {
    const first = diagnostics[0];
    return (
      first === undefined ||
      first.code === "KST_PROGRAM_ACTIVATION_NOT_READY" ||
      first.code === "KST_PROGRAM_IMAGE_NOT_CURRENT" ||
      first.repair.id === "retry-after"
    );
  };

  /**
   * One head-following run: owner update, in-place mount update, report. Answers
   * `final` when the (running, head) pair is settled, and `retry` for a temporary refusal or a
   * gateway failure. The mount's cross-host calls wait from the request until the report.
   */
  const followNow = async (record: MountRecord): Promise<"final" | "retry" | "release"> => {
    if (record.rebinding !== undefined && !(await record.rebinding)) return "final";
    const mounted = record.mounted;
    const activationId = record.activationId;
    const live = (): boolean => !record.disposed && !stopped(record) && record.mounted === mounted;
    if (mounted === undefined || activationId === undefined || !live()) return "final";
    let release!: () => void;
    const holding = new Promise<void>((resolve) => {
      release = resolve;
    });
    record.holding = holding;
    try {
      const running = mounted.programRevisionId;
      let answer;
      try {
        answer = await bounded(gateway.update(activationId, mounted.recordId));
      } catch (error) {
        if (live())
          update(record, {
            error: Object.freeze([hostFault(record, error, "gateway-unavailable")]),
          });
        return "retry";
      }
      if (!live()) return "final";
      if (answer === "timeout") {
        updateTimedOut(record, activationId, running);
        return "final";
      }
      if (answer.kind === "refused") {
        const first = answer.diagnostics[0];
        // The owner's head is the running revision (a race with the status read): re-read it.
        if (
          first?.code === "KST_PROGRAM_MOUNT_ALREADY_AT_HEAD" &&
          first.repair.params?.reason === "head-running"
        ) {
          refresh([record.request.programId]);
          return "retry";
        }
        // The program ended: the mount stops for good instead of running on with an error.
        if (ended(answer.diagnostics)) {
          stopMount(record, answer.diagnostics.map(hostDiagnostic));
          return "final";
        }
        update(record, { error: Object.freeze(answer.diagnostics.map(hostDiagnostic)) });
        // Retrying the page's release never succeeds: follow again once it installs another.
        if (
          first?.code === "KST_PROGRAM_IMAGE_NOT_CURRENT" &&
          first.repair.id === "reload-current-release"
        )
          return "release";
        return temporary(answer.diagnostics) ? "retry" : "final";
      }
      let result: ProgramClientMountUpdateResult | "timeout";
      try {
        result = await withStyles(record, answer.styles, answer.revisionId, async () => {
          const changed = await bounded(mounted.update(answer.successor));
          if (
            changed !== "timeout" &&
            !changed.ok &&
            changed.diagnostics.some((row) => row.code === "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE")
          ) {
            await remount(
              record,
              mounted,
              activationId,
              answer.revisionId,
              answer.successor,
              changed.diagnostics.map(hostDiagnostic),
            );
          }
          return changed;
        });
      } catch (error) {
        if (error instanceof ProgramStyleEpochError) {
          if (live()) update(record, { error: Object.freeze([hostDiagnostic(error)]) });
          return "retry";
        }
        result = Object.freeze({
          ok: false as const,
          revisionId: mounted.programRevisionId,
          diagnostics: Object.freeze([]),
          cause: error,
        });
        if (live())
          update(record, {
            error: Object.freeze([hostFault(record, error, "runtime-unavailable")]),
          });
      }
      if (!live()) return "final";
      if (result === "timeout") {
        updateTimedOut(record, activationId, answer.revisionId);
        return "final";
      }
      if (
        !result.ok &&
        result.diagnostics.some((row) => row.code === "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE")
      ) {
        return "final";
      }
      // The instance's own answer is the revision it runs: the target when it committed, the
      // previous one when it refused, failed or reverted.
      const now = mounted.programRevisionId;
      const causes = await report(record, activationId, now);
      if (!live()) return "final";
      if (now === answer.revisionId && causes !== null) {
        reportFailed(record, activationId, now, causes);
        return "final";
      }
      if (result.ok) {
        record.shownSettledHead = now;
        workMark("browser.program-revision-applied", {
          programId: record.request.programId,
          revision: now ?? undefined,
        });
        update(record, {
          runningRevision: now,
          error: null,
          resetSignals: Object.freeze(result.resets.map(resetName)),
        });
      } else if (result.diagnostics.length > 0) {
        update(record, {
          runningRevision: now,
          error: Object.freeze(result.diagnostics.map(hostDiagnostic)),
        });
      }
      return "final";
    } finally {
      if (record.holding === holding) record.holding = undefined;
      release();
    }
  };

  /**
   * Apply one issued successor message in place and report the revision the instance then runs
   * for a stream directive. The message was issued against the saved record the mount
   * named: a candidate applies against it, and so does an `ended` directive after the candidate
   * reverted, so the issuer's evidence is the saved-to-target transition either way. Answers that
   * revision, or undefined when the mount stopped or left.
   */
  const applyInPlace = async (
    record: MountRecord,
    mounted: NonNullable<MountRecord["mounted"]>,
    activationId: string,
    revisionId: string,
    message: ProgramSuccessorWireV1,
    provisional: boolean,
  ): Promise<string | undefined> => {
    const live = (): boolean => !record.disposed && !stopped(record) && record.mounted === mounted;
    let result: ProgramClientMountUpdateResult | "timeout" | undefined;
    // An instance already on the target only reports it, so the owner's record follows.
    if (
      provisional ||
      record.streamedRevision !== undefined ||
      mounted.programRevisionId !== revisionId
    ) {
      try {
        if (!provisional) {
          const basis =
            record.settledStyles === undefined || options.styles === undefined
              ? undefined
              : await options.styles.beginRevision({}, record.settledStyles);
          try {
            result = await bounded(mounted.revertPreview());
          } finally {
            basis?.rollback();
          }
        }
        if (result !== "timeout" && (result === undefined || result.ok)) {
          result = await bounded(provisional ? mounted.preview(message) : mounted.update(message));
        }
      } catch (error) {
        result = Object.freeze({
          ok: false as const,
          revisionId: mounted.programRevisionId,
          diagnostics: Object.freeze([]),
          cause: error,
        });
        if (live())
          update(record, {
            error: Object.freeze([hostFault(record, error, "runtime-unavailable")]),
          });
      }
    }
    if (!live()) return undefined;
    if (result === "timeout") {
      updateTimedOut(record, activationId, revisionId);
      return undefined;
    }
    const now = mounted.programRevisionId;
    const causes = await report(record, activationId, now);
    if (!live()) return undefined;
    if (now === revisionId && causes !== null) {
      reportFailed(record, activationId, now, causes);
      return undefined;
    }
    if (result === undefined || result.ok) {
      if (!provisional) record.shownSettledHead = now;
      update(record, {
        runningRevision: now,
        error: null,
        ...(result === undefined
          ? {}
          : { resetSignals: Object.freeze(result.resets.map(resetName)) }),
      });
    } else {
      update(record, {
        runningRevision: now,
        ...(result.diagnostics.length > 0
          ? { error: Object.freeze(result.diagnostics.map(hostDiagnostic)) }
          : {}),
      });
    }
    if (provisional && result !== undefined && !result.ok) return undefined;
    return now;
  };

  /**
   * One stream directive: ask, apply in place, report. `next` when settled, `stop`
   * when nothing more should be asked (the mount stopped or left), `retry` for a gateway failure
   * or a temporary refusal, asked again on the pending backoff.
   */
  const streamOnce = async (record: MountRecord): Promise<"next" | "stop" | "retry"> => {
    const mounted = record.mounted;
    const activationId = record.activationId;
    const live = (): boolean => !record.disposed && !stopped(record) && record.mounted === mounted;
    if (mounted === undefined || activationId === undefined || !live()) return "stop";
    let release!: () => void;
    const holding = new Promise<void>((resolve) => {
      release = resolve;
    });
    record.holding = holding;
    try {
      let answer;
      try {
        answer = await bounded(gateway.stream(activationId, mounted.recordId));
      } catch (error) {
        if (live())
          update(record, {
            error: Object.freeze([hostFault(record, error, "gateway-unavailable")]),
          });
        return live() ? "retry" : "stop";
      }
      if (!live()) return "stop";
      if (answer === "timeout") {
        updateTimedOut(record, activationId, mounted.programRevisionId);
        return "stop";
      }
      const programId = record.request.programId;
      const onStreamedCode =
        record.streamedRevision !== undefined &&
        mounted.programRevisionId === record.streamedRevision;
      if (answer.kind === "refused") {
        if (temporary(answer.diagnostics)) {
          update(record, { error: Object.freeze(answer.diagnostics.map(hostDiagnostic)) });
          return "retry";
        }
        // A final refusal leaves streamed code nobody can revert, and an ended program is
        // terminal: the mount stops.
        if (onStreamedCode || ended(answer.diagnostics)) {
          stopMount(record, answer.diagnostics.map(hostDiagnostic));
          return "stop";
        }
        update(record, { error: Object.freeze(answer.diagnostics.map(hostDiagnostic)) });
        return "next";
      }
      if (answer.kind === "idle") {
        // The owner records no streamed code for this activation: an instance that runs some
        // anyway would call unsaved code nobody reverts.
        if (onStreamedCode) {
          stopMount(record, [
            hostDiagnostic(programStreamRevertFailedV1(programId, null, activationId)),
          ]);
          return "stop";
        }
        record.streamedRevision = undefined;
        record.streamedCursor = undefined;
        update(record, { streaming: false });
        return "next";
      }
      if (answer.kind === "streamed") {
        // Already running this candidate (and reported): nothing to apply.
        if (
          onStreamedCode &&
          mounted.programRevisionId === answer.revisionId &&
          record.streamedCursor?.streamId === answer.streamId &&
          record.streamedCursor.seq === answer.seq
        )
          return "next";
        const now = await withStyles(
          record,
          answer.styles,
          answer.revisionId,
          () =>
            applyInPlace(record, mounted, activationId, answer.revisionId, answer.successor, true),
          undefined,
          true,
        );
        if (now === undefined) return "stop";
        // Streaming only once the candidate runs; a failed apply keeps the error and the saved code.
        if (now === answer.revisionId) {
          record.streamedRevision = now;
          record.streamedCursor = Object.freeze({ streamId: answer.streamId, seq: answer.seq });
          update(record, { streaming: true });
        } else if (now !== record.streamedRevision) {
          update(record, { streaming: false });
        }
        return "next";
      }
      const now = await withStyles(record, answer.styles, answer.revisionId, () =>
        applyInPlace(record, mounted, activationId, answer.revisionId, answer.successor, false),
      );
      if (now === undefined) return "stop";
      if (now !== answer.revisionId && now === record.streamedRevision) {
        // Still on streamed code. After an admitted end whose head did not apply, the owner
        // answers a revert next; a second failure stops the mount.
        if (answer.outcome === "admitted" && record.streamEndFailed !== answer.streamId) {
          record.streamEndFailed = answer.streamId;
          record.streamAgain = true;
          return "next";
        }
        stopMount(record, [
          hostDiagnostic(programStreamRevertFailedV1(programId, answer.streamId, activationId)),
        ]);
        return "stop";
      }
      record.streamedRevision = undefined;
      record.streamedCursor = undefined;
      record.streamEndFailed = undefined;
      record.followed = undefined;
      update(record, { streaming: false });
      refresh([programId]);
      return "next";
    } catch (error) {
      // Only a style refusal around the apply step, or a failed `/styles` request it made, is
      // answered here; anything else propagates.
      if (
        !(
          error instanceof ProgramStyleError ||
          error instanceof ProgramStyleEpochError ||
          error instanceof ProgramStyleRefusal ||
          error instanceof ProgramGatewayError
        )
      )
        throw error;
      if (live())
        update(record, { error: Object.freeze([hostFault(record, error, "gateway-unavailable")]) });
      return error instanceof ProgramStyleEpochError || error instanceof ProgramGatewayError
        ? "retry"
        : "next";
    } finally {
      if (record.holding === holding) record.holding = undefined;
      release();
    }
  };

  /** Run the mount's stream directives until none is outstanding; one run per mount. */
  const pullStream = (record: MountRecord): void => {
    if (
      record.disposed ||
      stopped(record) ||
      record.mounted === undefined ||
      record.activationId === undefined
    )
      return;
    if (record.streamPull !== undefined) {
      record.streamAgain = true;
      return;
    }
    clearStreamRetry(record);
    const run = (async () => {
      do {
        record.streamAgain = false;
        // One in-place change at a time: a head update in flight settles first.
        while (record.following !== undefined) await record.following;
        if (record.rebinding !== undefined && !(await record.rebinding)) return;
        const outcome = await streamOnce(record);
        if (outcome === "retry") {
          // Not settled: asked again on the pending backoff, or at once on the next notice.
          record.streamAttempts += 1;
          record.streamRetry = setTimeout(() => {
            record.streamRetry = undefined;
            pullStream(record);
          }, pendingDelay(record.streamAttempts));
          record.streamAgain = false;
          return;
        }
        record.streamAttempts = 0;
        if (outcome === "stop") return;
      } while (record.streamAgain && !record.disposed && !stopped(record));
    })().catch(() => undefined);
    record.streamPull = run;
    void run.then(() => {
      record.streamPull = undefined;
      if (record.streamAgain && !record.disposed && !stopped(record)) {
        pullStream(record);
        return;
      }
      considerFollow(record);
    });
  };

  /** Follow the last read head when it is eligible, not running, and not settled for this pair yet. */
  const considerFollow = (record: MountRecord): void => {
    const read = record.read;
    const running = record.status.runningRevision;
    // A declaration stream holds head following until it ends.
    if (record.status.streaming || record.streamPull !== undefined) return;
    if (
      record.disposed ||
      record.status.phase !== "running" ||
      record.following !== undefined ||
      record.activationId === undefined ||
      record.mounted === undefined ||
      running === null ||
      read === null ||
      read === undefined ||
      read.eligibility !== "eligible" ||
      read.head === running
    ) {
      return;
    }
    const pair = `${running}\n${read.head}`;
    if (record.followed === pair) return;
    record.followed = pair;
    clearFollowRetry(record);
    // A release installed while the update runs answers its `image-not-current` refusal already.
    const epoch = releaseEpoch;
    const run = followNow(record).catch((): "retry" => "retry");
    record.following = run.then(() => undefined);
    void run.then((outcome) => {
      record.following = undefined;
      if (record.disposed || stopped(record)) return;
      if (outcome === "release") {
        if (epoch !== releaseEpoch) {
          if (record.followed === pair) record.followed = undefined;
          considerFollow(record);
          return;
        }
        record.followOnRelease = pair;
        return;
      }
      if (outcome === "retry") {
        // Not settled: the pair is tried again on the pending backoff; a newer head read sooner is
        // a new pair and is followed at once.
        record.followAttempts += 1;
        record.followRetry = setTimeout(() => {
          record.followRetry = undefined;
          if (record.followed === pair) record.followed = undefined;
          considerFollow(record);
        }, pendingDelay(record.followAttempts));
        return;
      }
      record.followAttempts = 0;
      // A newer head read while this ran is followed now.
      considerFollow(record);
    });
  };

  const scheduleRetry = (record: MountRecord, kind: PendingRetry): void => {
    clearRetry(record);
    const now = (): void => {
      if (record.retry?.now !== now) return;
      clearRetry(record);
      void start(record);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (kind !== "release") {
      record.attempts += 1;
      timer = setTimeout(now, pendingDelay(record.attempts));
    }
    record.retry = { kind, refusedAt: record.read, timer, now };
  };

  /**
   * The program does not exist yet. While its reservation is pending (the first
   * generation run is running) the mount stays starting and opens again on the program's next
   * notice; otherwise it stops with the open refusal.
   */
  const awaitReservation = async (
    record: MountRecord,
    port: Pick<ProgramGenerationGatewayPort, "generation">,
    diagnostics: readonly ProgramHostDiagnostic[],
  ): Promise<void> => {
    const { programId } = record.request;
    const epoch = noticeEpoch(programId);
    let read: Awaited<ReturnType<typeof port.generation>>;
    try {
      read = await port.generation(programId);
    } catch (error) {
      if (record.disposed || record.status.phase !== "starting") return;
      stopMount(
        record,
        [...diagnostics, hostFault(record, error, "gateway-unavailable")],
        "missing",
      );
      return;
    }
    if (record.disposed || record.status.phase !== "starting") return;
    if (read.generationUnavailable !== undefined) {
      // The reservation is unknown, not absent: the refusal and the record's fault are reported.
      stopMount(record, [...diagnostics, hostDiagnostic(read.generationUnavailable)], "missing");
      return;
    }
    const reservation = read.reservation;
    if (reservation === "pending") {
      update(record, { compatibility: "missing", error: Object.freeze([...diagnostics]) });
      // A notice of this program that arrived during the read may be the run's end: open again now.
      if (noticeEpoch(programId) !== epoch)
        queueMicrotask(() => {
          void start(record);
        });
      else scheduleRetry(record, "generation");
      return;
    }
    // The run saved between the refusal and the read: open once more.
    if (reservation === "fulfilled" && !record.reservationReopened) {
      record.reservationReopened = true;
      queueMicrotask(() => {
        void start(record);
      });
      return;
    }
    stopMount(record, diagnostics, "missing");
  };

  /** Open again every mount of `programIds` (all when undefined) that waits for a generation run. */
  const wakeReservations = (programIds?: ReadonlySet<string>): void => {
    if (programIds === undefined) reconnects += 1;
    else
      for (const programId of programIds) notices.set(programId, (notices.get(programId) ?? 0) + 1);
    for (const record of [...records]) {
      if (
        !record.disposed &&
        record.retry?.kind === "generation" &&
        (programIds === undefined || programIds.has(record.request.programId))
      ) {
        record.retry.now();
      }
    }
  };

  const start = async (record: MountRecord): Promise<void> => {
    if (record.disposed || record.status.phase !== "starting") return;
    const { programId } = record.request;
    record.openEpoch = releaseEpoch;
    let opened;
    try {
      opened = await gateway.open(programId, openWaitMs);
    } catch (error) {
      if (record.disposed) return;
      // Rendered during the page's cold boot, before its release is installed: open once it is
      // (at once when it was installed while this open ran), as for `image-not-current`.
      if (error instanceof ProgramGatewayError && error.reason === "no-installed-release") {
        if (record.openEpoch !== releaseEpoch) {
          queueMicrotask(() => {
            void start(record);
          });
        } else {
          scheduleRetry(record, "release");
        }
        return;
      }
      stopMount(record, [hostFault(record, error, "gateway-unavailable")]);
      return;
    }
    if (opened.kind === "refused") {
      if (record.disposed) return;
      const diagnostics = opened.diagnostics.map(hostDiagnostic);
      const compatibility = refusedCompatibility(opened.diagnostics);
      refresh([programId]);
      if (compatibility === "pending") {
        // Not yet openable for this page: retry while mounted, as the refusal's repair says.
        update(record, { compatibility, error: Object.freeze(diagnostics) });
        const kind = pendingRetryOf(opened.diagnostics[0]!);
        // A mount created inside a reveal opens for the predecessor release; the page installs the
        // successor while that open is in flight. That install's wake already ran: open again now.
        if (kind === "release" && record.openEpoch !== releaseEpoch) {
          queueMicrotask(() => {
            void start(record);
          });
        } else {
          scheduleRetry(record, kind);
        }
        return;
      }
      if (compatibility === "missing" && options.generation !== undefined) {
        await awaitReservation(record, options.generation, diagnostics);
        return;
      }
      stopMount(record, diagnostics, compatibility);
      return;
    }
    record.activationId = opened.activationId;
    if (record.disposed) {
      release(record);
      return;
    }
    let module: ProgramRuntimeModule;
    try {
      module = await loadRuntime();
    } catch (error) {
      if (!record.disposed) stopMount(record, [hostFault(record, error, "runtime-unavailable")]);
      else release(record);
      return;
    }
    if (record.disposed) {
      release(record);
      return;
    }
    const port = image;
    if (port === undefined) {
      stopMount(record, [
        hostDiagnostic(
          programHostFaultV1(
            "runtime-unavailable",
            programId,
            "no served client library is bound to this page",
          ),
        ),
      ]);
      return;
    }
    let result: ProgramClientMountResult;
    try {
      result = await withStyles(
        record,
        opened.styles,
        opened.revisionId,
        () => mountMessage(record, module, port, opened.successor),
        (value) => value.ok,
      );
    } catch (error) {
      if (error instanceof ProgramStyleEpochError && !record.disposed) {
        release(record);
        record.activationId = undefined;
        record.released = false;
        update(record, { error: Object.freeze([hostDiagnostic(error)]) });
        scheduleRetry(record, "settling");
      } else if (!record.disposed)
        stopMount(record, [hostFault(record, error, "runtime-unavailable")]);
      else release(record);
      return;
    }
    if (!result.ok) {
      // First-load failure: nothing is mounted; the activation is spent.
      if (record.disposed) {
        release(record);
        return;
      }
      // Bound for the page's installed release while the library already runs another image.
      const refused =
        result.diagnostics[0] === undefined ? undefined : imageIdsOf(result.diagnostics[0]);
      const current = currentImageId(port);
      if (
        refused?.reason === "image-mismatch" &&
        current !== undefined &&
        current !== refused.bound &&
        reopenAtRelease(record, current, result.diagnostics.map(hostDiagnostic))
      ) {
        return;
      }
      stopMount(record, result.diagnostics.map(hostDiagnostic));
      return;
    }
    if (record.disposed || stopped(record)) {
      // Disposed while mounting, or the instance already stopped: nothing may stay mounted.
      try {
        result.mount.dispose();
      } finally {
        release(record);
      }
      return;
    }
    record.mounted = result.mount;
    record.shownSettledHead = opened.revisionId;
    update(record, {
      phase: "running",
      runningRevision: result.mount.programRevisionId,
      error: null,
    });
    refresh([programId]);
    // Reconstruct saved execution first, then ask for a current compatible preview. A joining
    // page may have missed the event that started it.
    pullStream(record);
  };

  const apply = (programIds: readonly string[], statuses: readonly ProgramWireStatusV1[]): void => {
    for (const programId of programIds) {
      const row = statuses.find((candidate) => candidate.programId === programId);
      for (const record of records) {
        if (record.disposed || record.request.programId !== programId) continue;
        if (row?.eligibility === "ended") {
          // The program ended: a running or starting mount stops for good on
          // the change event's status read; a stopped one now shows the terminal KST_PROGRAM_ENDED.
          record.read = null;
          if (!stopped(record) || !ended(record.status.error ?? [])) {
            stopMount(record, row.diagnostics.map(hostDiagnostic), "missing");
          }
          continue;
        }
        record.read =
          row === undefined
            ? null
            : Object.freeze({ head: row.head, eligibility: row.eligibility });
        update(record, {
          settledHead: row?.head ?? null,
          compatibility: row?.eligibility ?? "missing",
        });
        if (row !== undefined && reopenOnNewHead(record, row.head)) continue;
        const retry = record.retry;
        // A program waiting for its first run now has a head: open it.
        if (row !== undefined && retry?.kind === "generation") {
          retry.now();
          continue;
        }
        if (row?.eligibility !== "eligible") continue;
        if (retry !== undefined) {
          // A settling open skips its backoff only when the eligible head is news since the
          // refusal; an unchanged read would reopen into the same refusal.
          const before = retry.refusedAt;
          if (
            retry.kind === "settling" &&
            before !== undefined &&
            (before === null || before.head !== row.head || before.eligibility !== row.eligibility)
          ) {
            retry.now();
          }
          continue;
        }
        considerFollow(record);
      }
    }
  };

  const scheduleStatusRetry = (): void => {
    if (statusRetry !== undefined || unread.size === 0) return;
    statusFailures += 1;
    statusRetry = setTimeout(() => {
      statusRetry = undefined;
      const live = liveProgramIds();
      const programIds = [...unread].filter((programId) => live.has(programId));
      unread.clear();
      refresh(programIds);
    }, pendingDelay(statusFailures));
  };

  const pump = async (): Promise<void> => {
    if (reading) return;
    reading = true;
    try {
      while (dirty.size > 0) {
        const programIds = [...dirty].slice(0, STATUS_BATCH);
        for (const programId of programIds) dirty.delete(programId);
        let statuses: readonly ProgramWireStatusV1[];
        try {
          statuses = await gateway.status(programIds);
        } catch {
          // Status stays as last read; the read is retried with capped backoff while a mount of
          // the program lives, and a (re)connect or change event reads again sooner.
          for (const programId of programIds) unread.add(programId);
          continue;
        }
        for (const programId of programIds) unread.delete(programId);
        apply(programIds, statuses);
      }
    } finally {
      reading = false;
    }
    if (unread.size === 0) statusFailures = 0;
    else scheduleStatusRetry();
  };

  const refresh = (programIds: Iterable<string>): void => {
    for (const programId of programIds) dirty.add(programId);
    void pump();
  };

  const liveProgramIds = (): Set<string> => {
    const ids = new Set<string>();
    for (const record of records) if (!record.disposed) ids.add(record.request.programId);
    return ids;
  };

  /**
   * Explicit Repair from a stopped mount's notice: one `application`-origin repair
   * run through the gateway's `repair` route, against the saved head the mount displayed. The
   * runner's refusal (KST_PROGRAM_HEAD_CONFLICT stale head, KST_PROGRAM_GENERATION_REFUSED busy or capped) is the answer; a gateway failure
   * is KST_PROGRAM_MOUNT_HOST_FAILED. Present only when the page has a generation gateway with `repair`.
   */
  const generationPort = options.generation;
  const repair =
    generationPort?.repair === undefined
      ? undefined
      : async (request: ProgramRepairRequest): Promise<ProgramRepairResult> => {
          try {
            const answer = await generationPort.repair!({
              programId: request.programId,
              origin: "application",
              expectedHead: request.expectedHead,
              ...(request.problem === undefined ? {} : { problem: request.problem }),
            });
            return answer.kind === "started"
              ? Object.freeze({ ok: true as const, runId: answer.runId })
              : Object.freeze({
                  ok: false as const,
                  diagnostic: hostDiagnostic(answer.diagnostic),
                });
          } catch (error) {
            return Object.freeze({
              ok: false as const,
              diagnostic: hostDiagnostic(
                programHostFaultV1(
                  error instanceof ProgramGatewayError ? error.reason : "gateway-unavailable",
                  request.programId,
                  detail(error),
                ),
              ),
            });
          }
        };

  const named = new Set<{ name: string; resolve(): void; dispose(): void }>();
  const mountNamed = (request: ProgramMountRequest): ProgramMountHandle => {
    let inner: ProgramMountHandle | undefined;
    let unsubscribe: (() => void) | undefined;
    // Undefined until the first `resolveName` answer (also after a failed first one): the mount does
    // not yet know whether its name has a program. A later re-resolution keeps the last answer.
    let bound: string | null | undefined = undefined;
    let writable = true;
    let boundHead: string | null = null;
    let displayedKey: string | null = null;
    let asking = false;
    let disposed = false;
    let epoch = 0;
    let status = INITIAL_STATUS;
    const listeners = new Set<(status: ProgramMountStatus) => void>();
    const publish = (next: ProgramMountStatus) => {
      // A named slot whose program no longer exports a mount entry returns to fallback.
      status =
        !asking &&
        next.error?.some(
          (row) =>
            row.code === "KST_PROGRAM_CLIENT_ENTRY_INVALID" ||
            row.code === "KST_PROGRAM_ENDED" ||
            (row.code === "KST_PROGRAM_HEAD_CONFLICT" && row.repair.params?.reason === "missing"),
        )
          ? Object.freeze({ ...INITIAL_STATUS, compatibility: "missing" })
          : next;
      for (const listener of [...listeners]) listener(status);
    };
    const close = () => {
      unsubscribe?.();
      unsubscribe = undefined;
      inner?.dispose();
      inner = undefined;
    };
    const row = {
      name: request.name!,
      resolve: () => {
        const ownEpoch = ++epoch;
        const resolveName = options.generation?.resolveName;
        if (resolveName === undefined) {
          publish(
            Object.freeze({
              ...INITIAL_STATUS,
              phase: "stopped",
              error: [
                hostDiagnostic(
                  programHostFaultV1("gateway-unavailable", "", "name resolution unavailable"),
                ),
              ],
            }),
          );
          return;
        }
        void resolveName(request.name!).then(
          (answer) => {
            if (disposed || epoch !== ownEpoch) return;
            bound = answer.programId;
            writable = answer.writable !== false;
            boundHead = answer.settledHead ?? null;
            // A named placement holds only a program question; `choices` is always in chat.
            const question = answer.question?.kind === "program" ? answer.question : undefined;
            const key = question === undefined ? bound : `question:${question.questionId}`;
            if (key === displayedKey) {
              publish(inner?.status() ?? INITIAL_STATUS);
              return;
            }
            close();
            displayedKey = key;
            asking = question !== undefined;
            publish(INITIAL_STATUS);
            if (key === null) return;
            const form =
              question === undefined
                ? undefined
                : createQuestionMount(question, options.questions ?? questionPageChannel(), {
                    closed: () => row.resolve(),
                    failed: (message) =>
                      publish(
                        Object.freeze({
                          ...status,
                          error: [
                            hostDiagnostic(
                              programHostFaultV1(
                                "gateway-unavailable",
                                question.programId,
                                message,
                              ),
                            ),
                          ],
                        }),
                      ),
                  });
            inner = controller.mount({
              ...request,
              name: undefined,
              programId: question?.programId ?? bound!,
              ...(form === undefined ? {} : { entryId: undefined, props: form.props }),
            });
            const observe = (next: ProgramMountStatus) => {
              publish(next);
              form?.status(next);
            };
            observe(inner.status());
            unsubscribe = inner.subscribe(observe);
          },
          (error) => {
            if (!disposed && epoch === ownEpoch)
              publish(
                Object.freeze({
                  ...INITIAL_STATUS,
                  phase: "stopped",
                  error: [
                    hostDiagnostic(programHostFaultV1("gateway-unavailable", "", detail(error))),
                  ],
                }),
              );
          },
        );
      },
      dispose: () => {
        disposed = true;
        epoch += 1;
        close();
        named.delete(row);
        listeners.clear();
      },
    };
    named.add(row);
    row.resolve();
    return Object.freeze({
      status: () => status,
      programId: () => bound,
      writable: () => writable,
      shownSettledHead: () => (asking ? boundHead : (inner?.shownSettledHead?.() ?? null)),
      subscribe: (listener: (status: ProgramMountStatus) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      dispose: row.dispose,
    });
  };

  const controller: ProgramController = Object.freeze({
    ...(repair === undefined ? {} : { repair }),
    mount(request: ProgramMountRequest): ProgramMountHandle {
      if ((request.name === undefined) === (request.programId === undefined))
        throw new TypeError("mount needs exactly name or programId");
      if (request.name !== undefined) {
        ownProgramNameV1(request.name);
        return mountNamed(Object.freeze({ ...request }));
      }
      if (
        typeof request?.programId !== "string" ||
        request.programId.length === 0 ||
        request.container === null ||
        typeof request.container !== "object"
      ) {
        throw new TypeError("a program mount needs a program id and a container");
      }
      const record: MountRecord = {
        request: Object.freeze({ ...request, programId: request.programId! }),
        styleRevisions: new Map(),
        settledStyles: undefined,
        shownSettledHead: null,
        status: INITIAL_STATUS,
        listeners: new Set(),
        disposed: false,
        activationId: undefined,
        released: false,
        mounted: undefined,
        retry: undefined,
        attempts: 0,
        read: undefined,
        followed: undefined,
        following: undefined,
        holding: undefined,
        followRetry: undefined,
        followAttempts: 0,
        followOnRelease: undefined,
        rebindGate: undefined,
        reveal: undefined,
        rebinding: undefined,
        streamPull: undefined,
        streamAgain: false,
        streamedRevision: undefined,
        streamedCursor: undefined,
        streamEndFailed: undefined,
        streamRetry: undefined,
        streamAttempts: 0,
        openEpoch: 0,
        reopenedFor: new Set(),
        reservationReopened: false,
        stoppedOn: undefined,
        reopenedHeads: new Set(),
      };
      records.add(record);
      void start(record);
      return Object.freeze({
        status: () => record.status,
        programId: () => record.request.programId,
        shownSettledHead: () => record.shownSettledHead,
        subscribe(listener: (status: ProgramMountStatus) => void): () => void {
          record.listeners.add(listener);
          return () => {
            record.listeners.delete(listener);
          };
        },
        dispose(): void {
          if (record.disposed) return;
          record.disposed = true;
          records.delete(record);
          clearRetry(record);
          clearFollowRetry(record);
          clearStreamRetry(record);
          openRebindGate(record, false);
          const mounted = record.mounted;
          record.mounted = undefined;
          try {
            mounted?.dispose();
          } finally {
            release(record);
            record.listeners.clear();
          }
        },
      });
    },
    bindLibrary(namespace: Readonly<Record<string, unknown>>): () => void {
      const nothing = (): void => undefined;
      if (namespace === null || typeof namespace !== "object") return nothing;
      const port = namespace.installedClientImagePort as ProgramClientImagePort | undefined;
      const install = namespace.installProgramHost;
      if (port === undefined || typeof install !== "function") return nothing;
      // The library accepts the same host again and refuses any other one.
      install(controller);
      const previous = image;
      image = port;
      // A rolled-back boot: mounts go on binding to the library the page still runs.
      return () => {
        if (image === port) image = previous;
      };
    },
    nameChanged(name: string): void {
      for (const row of named) if (row.name === name) row.resolve();
    },
    programChanged(programId: string): void {
      if (!liveProgramIds().has(programId)) return;
      wakeReservations(new Set([programId]));
      refresh([programId]);
      // A save may end the stream a mount runs; its end event may have been missed.
      for (const record of [...records]) {
        if (record.request.programId === programId && record.status.streaming) pullStream(record);
      }
    },
    generationChanged(programId: string): void {
      wakeReservations(new Set([programId]));
      // A run that saved may have cleared a stop: read the head for a mount that waits on one.
      if (
        [...records].some(
          (record) =>
            !record.disposed &&
            record.request.programId === programId &&
            record.stoppedOn !== undefined,
        )
      ) {
        refresh([programId]);
      }
    },
    programStreamed(programId: string): void {
      for (const record of [...records]) {
        if (record.request.programId === programId && record.status.phase === "running")
          pullStream(record);
      }
    },
    feedOpened(): void {
      for (const row of named) row.resolve();
      // A run's end missed while disconnected: every mount waiting for one opens again.
      wakeReservations();
      refresh(liveProgramIds());
      // A stream end missed while disconnected is asked for again, never assumed.
      for (const record of [...records]) if (record.status.streaming) pullStream(record);
    },
    releaseInstalled(): void {
      releaseEpoch += 1;
      for (const record of [...records]) {
        if (!record.disposed && record.retry?.kind === "release") record.retry.now();
        const pair = record.followOnRelease;
        if (!record.disposed && pair !== undefined) {
          record.followOnRelease = undefined;
          if (record.followed === pair) record.followed = undefined;
          considerFollow(record);
        }
      }
    },
    announceReveal(successor: ProjectBrowserReleaseV1, successorClientImageId: string): void {
      announced = Object.freeze({ imageId: successorClientImageId, successor });
    },
    releaseAll(): void {
      const ids: string[] = [];
      for (const record of records) {
        if (record.activationId === undefined || record.released) continue;
        record.released = true;
        options.styles?.release(record);
        ids.push(record.activationId);
      }
      for (let index = 0; index < ids.length; index += RELEASE_BATCH) {
        void gateway.release(ids.slice(index, index + RELEASE_BATCH), true).catch(() => undefined);
      }
    },
  });
  return controller;
}
