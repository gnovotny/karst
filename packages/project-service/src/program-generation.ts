/**
 * Generation drives one fixed conversation turn; each confirmed settlement remains while editing
 * continues. Heads are read through the service, so an ephemeral program's settled head comes from
 * its memory store; the run records its own settlements either way (`settledRevisionId`), and the
 * store holding the program says whether they are saved.
 */
import { randomToken } from "@karst/crypto";
import type { SourceTargetResultV1 } from "@karst/authoring-surface/source-target-contract";

import type { HelmCommandRequestV1, HelmCommandResponseV1 } from "@karst/chat/protocol";
import type { ProgramDiagnosticV1 } from "@karst/authoring-surface/program-contract";

import {
  ProgramGenerationStoreError,
  programReservationState,
  type FsProgramGenerationStore,
  type ProgramGenerationDiagnostic,
  type ProgramGenerationRecord,
  type ProgramMarker,
  type ProgramReservationState,
  type ProgramRun,
  type ProgramRunOrigin,
  type ProgramSettleRequest,
} from "./program-generation-store.js";
import {
  generationUnavailable,
  programGenerationRefusalDiagnostic,
  type ProgramGenerationRefusalReason,
} from "./program-ingress.js";
import type { ProgramStatus } from "./program-reconciler.js";
import { programNameKey, type ProgramIds } from "./program-ids.js";
import { ownProgramId, type ProgramId } from "@karst/authoring-surface/program-id";
import {
  ownProgramName,
  ownProgramOwnerUserId,
  ownProgramRevisionId,
  type ProgramRevisionId,
} from "./program-records.js";
import type { ProgramService } from "./program-service.js";
import {
  systemProjectBootstrapClock,
  type ProjectBootstrapClock,
} from "./project-bootstrap-lifetime.js";
import { ProgramStoreError } from "./program-store.js";
import {
  PROGRAM_GENERATION_CANNOT_ASK,
  PROGRAM_GENERATION_MAY_ASK,
  type ClassifierGenerationRun,
  type ClassifierRunReply,
  type ClassifierTurnStep,
} from "@karst/classifier/turn";
import { programMountContextMessage, type ProgramMountContextV1 } from "./program-mount-context.js";

/** Concurrent application-origin runs per project; a run waiting on a question is not counted. */
export const PROGRAM_GENERATION_APP_RUN_CAP = 5 as const;
/** Concurrent helm-repair runs per project, counted apart from application runs. */
const PROGRAM_GENERATION_REPAIR_RUN_CAP = 2 as const;
/**
 * How long one run's turn may take before the runner aborts it and the run fails. Time while the
 * run has an open question does not count.
 */
const PROGRAM_GENERATION_TURN_DEADLINE_MS = 10 * 60_000;
/** KST_PROGRAM_GENERATION_UNSAVED: a generation run ended without a saved revision. */
const PROGRAM_GENERATION_ENDED = "KST_PROGRAM_GENERATION_UNSAVED" as const;
type ProgramGenerationEndedReason =
  | "interrupted"
  | "turn-ended"
  | "turn-timeout"
  | "prompt-refused"
  | "conversation-unavailable"
  /** A classifier route's turn in a non-interactive run asked a question no user can answer. */
  | "classifier-pending"
  /** A classifier route refused the request (uncovered under `classifier-only`, classifier unavailable, controller fault). */
  | "classifier-refused";

const PROMPT_MAX = 32 * 1024;
const PROBLEM_MAX = 8 * 1024;
const DETAIL_MAX = 1024;
/** How long `cancelStartedBy` holds its caller for the aborts it started. */
const CANCEL_STARTED_BY_WAIT_MS = 2_000;
const RETRYABLE: ReadonlySet<string> = new Set(["exhausted", "failed", "interrupted", "cancelled"]);

/** The program conversation child's state, with every answer but `release`'s. */
export interface ProgramChildStateV1 {
  readonly contextToken: string | null;
  readonly connection: string;
}

type ProgramChildAnswerV1<T = unknown> = Promise<T & { readonly state: ProgramChildStateV1 }>;

/** A run's classifier turn on the project route (`HelmSession.classifierTurn` without its signal). */
export interface ProgramClassifierTurnV1 {
  readonly mode: "generation";
  readonly generation: ClassifierGenerationRun;
  readonly prompt?: string;
  /** A `handoff` step has already sent its prompt under this id. */
  readonly requestId: string;
  /** The run, recorded on the turn's record. */
  readonly runId?: string;
  /** The answer or reply the run's question received (`awaitClassifierReply`); the turn resumes it. */
  readonly reply?: ClassifierRunReply;
}

/**
 * The runner's requests to Helm's program conversation children, by program id (`HelmSessionSet`):
 * data in and data out, the child's state with each answer. `hold` holds the program's child for
 * a run (launching one) until `release`; the other members reach that held child. A signal is the
 * run's cancel and deadline (an `abort {id}` across threads).
 */
export type ProgramChildMembersV1 = {
  readonly hold: (programId: string) => ProgramChildAnswerV1;
  /**
   * The run ended, whether or not it held the child: Helm's record of the hold ends, and a send
   * queued behind the run runs then (`HelmSessionSet.releaseProgramChild`).
   */
  readonly release: (programId: string) => Promise<void>;
  /**
   * Hold the agent writer for the whole run when the conversation's grant includes project source;
   * `refusal` when it cannot be held.
   */
  readonly holdWriter: (programId: string) => ProgramChildAnswerV1<{
    readonly refusal: { readonly code: string; readonly message: string } | null;
  }>;
  /** End the run's writer hold; it ends after in-flight tool work drained. */
  readonly releaseWriter: (programId: string) => ProgramChildAnswerV1;
  /** The run's request on the project route; `pi` when the route is `agent`. */
  readonly classifierTurn: (
    programId: string,
    turn: ProgramClassifierTurnV1,
    signal: AbortSignal,
  ) => ProgramChildAnswerV1<{ readonly step: ClassifierTurnStep }>;
  /**
   * Wait for the user's answer or reply to the run's classifier question `waiting.turnId`; the
   * child publishes the question as waiting meanwhile. Null when `signal` aborted, Pi exited or
   * the child closed.
   */
  readonly awaitClassifierReply: (
    programId: string,
    waiting: { readonly runId: string; readonly turnId: string },
    signal: AbortSignal,
  ) => ProgramChildAnswerV1<{ readonly reply: ClassifierRunReply | null }>;
  /** A command past route resolution: the runner resolved the route through `classifierTurn` first. */
  readonly routedCommand: (
    programId: string,
    request: HelmCommandRequestV1,
  ) => ProgramChildAnswerV1<{ readonly response: HelmCommandResponseV1 }>;
  /** Abort the running turn and answer once it is over. */
  readonly abortTurn: (programId: string) => ProgramChildAnswerV1;
  /**
   * The turn's settlement: every turn of the child settled or Pi exited. `piError` is the last
   * error Pi reported since `hold` (an assistant message that stopped on an error, or a failed
   * auto-retry), else null.
   */
  readonly turnsIdle: (
    programId: string,
  ) => ProgramChildAnswerV1<{ readonly piError: string | null }>;
};

/** One request to a program's conversation child (`ProgramChildMembersV1`). */
export type ProgramChildRequestV1 = <M extends keyof ProgramChildMembersV1>(
  member: M,
  ...args: Parameters<ProgramChildMembersV1[M]>
) => ReturnType<ProgramChildMembersV1[M]>;

export interface ProgramGenerationPorts {
  /** Heads through the program's own store, and the persistence that store gives it. */
  readonly service: Pick<ProgramService, "open" | "persistence" | "ended">;
  readonly generation: Pick<
    FsProgramGenerationStore,
    | "open"
    | "list"
    | "reserve"
    | "startRun"
    | "settle"
    | "recordSave"
    | "interruptRunning"
    | "exclusive"
  >;
  /** Undefined until Helm started: the runtime starts Helm after the program service. */
  readonly sessions: () => ProgramChildRequestV1 | undefined;
  /** Reconciliation status; its suspension diagnostics go into a repair request. */
  readonly status?: (programId: ProgramId) => Promise<ProgramStatus | null>;
  readonly appRunCap?: number;
  readonly repairRunCap?: number;
  readonly turnDeadlineMs?: number;
  /** The clock the turn deadline counts on; defaults to the system clock. */
  readonly clock?: ProjectBootstrapClock;
  readonly mintRunId?: () => string;
  /**
   * How many questions tagged with this run are open (the questions owner). The run's deadline
   * clock stops while any is, and `status` reports `asking`; the owner calls
   * `runQuestionsChanged` when one opens or resolves. Absent: runs never ask.
   */
  readonly runQuestions?: (runId: string) => number;
  /**
   * The ID registry: mints Program IDs, indexes create invocations and refuses
   * runs on ended IDs. `recover` rebuilds it from every generation record.
   */
  readonly ids: ProgramIds;
  /**
   * Take a reference to the program (`ProgramLifetimes.reference`); the answer releases it. A
   * running run holds one for its requesting client until the run ends or the client does
   * (`releaseClient`).
   */
  readonly reference?: (programId: ProgramId) => () => void;
}

type ProgramGenerationOrigin = ProgramRunOrigin;

type ProgramPersistence = ProgramMarker["persistence"];

interface ProgramGenerationRequest {
  readonly prompt: string;
  /** Resolved by the gateway against the page's accepted image; never accepted from request JSON. */
  readonly mountContext?: ProgramMountContextV1;
  /**
   * Continue this program, or create it durably when it does not exist. Absent, the host mints an
   * ID and creates the program with `persistence`.
   */
  readonly programId?: string;
  /**
   * Without `programId`: the new program's persistence, ephemeral when absent. With `programId`:
   * omitted or the named program's own persistence (KST_PROGRAM_PERSISTENCE_REFUSED otherwise); an ephemeral program is
   * never caller-named.
   */
  readonly persistence?: ProgramPersistence;
  /**
   * Address the current program under this mount name, in the set of `ownerUserId` (absent: the
   * project's). It never joins or continues another owner's program, so `expectedHead` is checked
   * only against a program of that set, and a create has no head to check.
   */
  readonly name?: string;
  /**
   * The settled head the caller expects (with `programId` only). Another head refuses KST_PROGRAM_HEAD_CONFLICT
   * (`stale-head`, or `missing` when the program has none); absent, the current head is used.
   */
  readonly expectedHead?: string;
  readonly requestingBrowserClientId?: string | null;
  readonly origin: "application";
  /** The run may ask the user through `await_program` (`onAsk` or `interactive`). */
  readonly interactive?: true;
  /**
   * The user a program this request mints belongs to; absent, it is the project's. Refused with a
   * `programId`, and a named program that exists keeps its owner whatever this says.
   */
  readonly ownerUserId?: string;
  /** The signed-in caller; absent with auth disabled. */
  readonly startedByUserId?: string;
}

interface ProgramGenerationRepairRequest {
  readonly programId: string;
  /** As for `generate`. */
  readonly expectedHead?: string;
  readonly requestingBrowserClientId?: string | null;
  readonly origin: ProgramGenerationOrigin;
  /** What to repair, for example an instance's runtime error; reconciliation diagnostics are added. */
  readonly problem?: string;
  /** As for `generate`. */
  readonly startedByUserId?: string;
}

interface ProgramGenerationRetryRequest {
  readonly programId: string;
  /** As for `generate`; null expects a program that has no head yet. */
  readonly expectedHead?: string | null;
  readonly requestingBrowserClientId?: string | null;
  /** As for `generate`: the retry's own caller, not the failed run's. */
  readonly startedByUserId?: string;
}

/**
 * A started run. `joined`: a named create joined another caller's concurrent create of the same
 * name; the result is that create's program and run, and this caller's prompt was not run.
 */
export type ProgramGenerationStartResult =
  | {
      readonly ok: true;
      readonly programId: ProgramId;
      readonly runId: string;
      readonly joined?: true;
    }
  | ProgramGenerationRefusal;

export interface ProgramGenerationRefusal {
  readonly ok: false;
  readonly programId: ProgramId | null;
  readonly diagnostic: ProgramDiagnosticV1;
  /** The program's current or latest run, when one exists (a `busy` refusal carries the running one). */
  readonly run: ProgramRun | null;
}

/**
 * An accepted cancel. `run` is the run when the cancel was accepted, usually still `running`;
 * it settles `cancelled` (or `saved`, when a save won the race) later, reported by `status` and
 * `subscribe`.
 */
type ProgramGenerationCancelResult =
  | {
      readonly ok: true;
      readonly programId: ProgramId;
      readonly runId: string;
      readonly run: ProgramRun | null;
    }
  | ProgramGenerationRefusal;

/** Settled head and run status, reported separately. Nothing here claims a browser rendered anything. */
interface ProgramGenerationStatus {
  readonly programId: ProgramId;
  /** The settled head: saved, or in memory for a live ephemeral program. */
  readonly head: ProgramRevisionId | null;
  /** `ephemeral` for a live or ended unsaved program, else `durable`. */
  readonly persistence: ProgramPersistence;
  /** Equal to `head`. */
  readonly settledHead: ProgramRevisionId | null;
  /** The saved head: `head` for a durable program, null while ephemeral. */
  readonly savedHead: ProgramRevisionId | null;
  readonly reservation: ProgramReservationState | null;
  readonly run: ProgramRun | null;
  /**
   * The running run has an open question tagged with its id; derived from the open
   * questions, never stored, so false after a restart.
   */
  readonly asking: boolean;
  /**
   * KST_PROGRAM_GENERATION_RECORD_UNREADABLE: the generation record could not be read or a settlement could not be written; the
   * program store's own diagnostic when the saved head could not be read (`head` and
   * `reservation` are then null); or KST_PROGRAM_ENDED when the program was ephemeral and ended.
   */
  readonly generationUnavailable?: ProgramDiagnosticV1;
}

/** One run change, for observers (Helm surfaces; the `program-generation-changed` event). */
export interface ProgramGenerationChange {
  readonly programId: ProgramId;
  readonly run: ProgramRun;
}

/**
 * A run startup recovery found running: settled `saved` when its recorded own save proves it
 * and the program has a durable head, else `interrupted` (an ephemeral program's settlements ended
 * with the process).
 */
interface ProgramGenerationInterruption {
  readonly programId: ProgramId;
  readonly run: ProgramRun;
  /** The durable head after reopening the program. */
  readonly head: ProgramRevisionId | null;
  readonly reservation: ProgramReservationState | null;
  /** The program store fault met while reopening the program, if any. */
  readonly headUnavailable?: ProgramDiagnosticV1;
}

export interface ProgramGeneration {
  /** Startup recovery; once, before any other request. Generation refuses until it has run. */
  recover(): Promise<readonly ProgramGenerationInterruption[]>;
  generate(request: ProgramGenerationRequest): Promise<ProgramGenerationStartResult>;
  repair(request: ProgramGenerationRepairRequest): Promise<ProgramGenerationStartResult>;
  retry(request: ProgramGenerationRetryRequest): Promise<ProgramGenerationStartResult>;
  cancel(request: {
    readonly programId: string;
    readonly runId?: string;
  }): Promise<ProgramGenerationCancelResult>;
  /**
   * The person lost author rights: cancel the runs they started on `project` programs, which belong
   * to the whole app; a run on their own private program goes on. Waits at most 2 s for the aborts,
   * which still run, and throws naming any that failed.
   */
  cancelStartedBy(userId: string): Promise<void>;
  /**
   * The browser client is gone: the running runs it requested stop referencing their programs.
   * The runs go on.
   */
  releaseClient(browserClientId: string): void;
  status(request: { readonly programId: string }): Promise<ProgramGenerationStatus>;
  subscribe(listener: (change: ProgramGenerationChange) => void): () => void;
  /** The running run's id of a program driven by this runner, or null. */
  runningRunId(programId: string): string | null;
  /** The running run of a program driven by this runner and whether it may ask, or null. */
  activeRun(programId: string): { readonly runId: string; readonly interactive: boolean } | null;
  /** A question tagged with `runId` opened or resolved: the run's deadline clock stops or resumes. */
  runQuestionsChanged(runId: string): void;
  sourceSettled(programId: string, result: SourceTargetResultV1): Promise<void>;
  /**
   * Program end: cancel the program's running run and record the ended target
   * on it (`cancelled` with the KST_PROGRAM_ENDED code and end reason). It holds the generation store's
   * program lock, so a run whose `reserve` or `startRun` passed its check before the end and wrote
   * after it is cancelled too; later ones refuse KST_PROGRAM_ENDED at that check.
   */
  programEnded(programId: string, ended: ProgramDiagnosticV1): Promise<void>;
  /**
   * A viewer's command or turn in the program's conversation claims the program (Helm's
   * `programTurns.begin`): null when granted, else the claimed run's id. Decided in one step with
   * run claims, so a run and a viewer's turn never both hold a program.
   */
  beginTurn(programId: string, claimId: string): string | null;
  /** The viewer's claim ended; an unknown one is ignored. */
  endTurn(programId: string, claimId: string): void;
  /** The programs whose runs are claimed now. */
  claimedRuns(): readonly ProgramId[];
  /**
   * Restart and reset: new run claims wait until every freeze thawed (a busy answer), or until
   * `endClaims` or the runner's close, when they refuse `generation-unavailable`. Returns the thaw.
   */
  freezeClaims(): () => void;
  /**
   * A restart or reset was taken: every start waiting on a freeze, and every later one, refuses
   * `generation-unavailable` at once, as after `close`.
   */
  endClaims(): void;
  /** Resolves when every run this runner drives has settled and its Pi child is released. */
  idle(): Promise<void>;
  /** Stop accepting requests; running runs stay unsettled for the next start's recovery. */
  close(): void;
}

interface ActiveRun {
  readonly programId: ProgramId;
  readonly runId: string;
  readonly origin: ProgramGenerationOrigin;
  readonly requestingBrowserClientId: string | null;
  /**
   * By browser client, the release of the program reference each client that requested or joined
   * this run holds until the run ends or the client does (`releaseClient`).
   */
  readonly references: Map<string, () => void>;
  readonly startedByUserId: string | undefined;
  /** In memory only: a restart interrupts the run, and its questions with it. */
  readonly interactive: boolean;
  /** The run waits on its classifier question: asking, with the clock paused. */
  classifierAsking: boolean;
  expectedHead: ProgramRevisionId | null;
  /**
   * The child's state from its latest answer: set once the run holds its program's child (`hold`
   * answered), until `release`.
   */
  childState: ProgramChildStateV1 | undefined;
  /** The turn's deadline clock, from the turn's start. */
  clock: RunClock | undefined;
  cancelRequested: boolean;
  /** Aborted by cancel and the turn deadline; reaches a running classifier turn. */
  readonly classifierAbort: AbortController;
  aborting: Promise<void> | undefined;
  /** Why the child refused the turn's abort. */
  abortFault: string | undefined;
  saved: ProgramRevisionId | undefined;
  /** Program end: the run's ended target, which its conclusion settles even after a failed write. */
  ended: ProgramSettleRequest | undefined;
  readonly done: Promise<void>;
}

type RunMessage = (head: ProgramRevisionId | null) => Promise<string>;

/** One run's turn budget: it counts only while the run has no open question. */
interface RunClock {
  /** Resolves once the budget is spent. */
  readonly expired: Promise<"timeout">;
  pause(): void;
  resume(): void;
  stop(): void;
}

function runClock(budgetMs: number, paused: boolean, time: ProjectBootstrapClock): RunClock {
  let spent = 0;
  let since: number | null = null;
  let stopped = false;
  let cancel: (() => void) | undefined;
  let expire!: () => void;
  const expired = new Promise<"timeout">((resolve) => {
    expire = () => resolve("timeout");
  });
  const clock: RunClock = {
    expired,
    pause() {
      if (since === null) return;
      spent += time.now() - since;
      since = null;
      cancel?.();
      cancel = undefined;
    },
    resume() {
      if (since !== null || stopped) return;
      since = time.now();
      cancel = time.schedule(Math.max(0, budgetMs - spent), expire);
    },
    stop() {
      clock.pause();
      stopped = true;
    },
  };
  if (!paused) clock.resume();
  return clock;
}

/** What a classifier turn learns about the run besides the Pi-facing message (`ClassifierGenerationRun`). */
/** A named generate under the name lock: a create joiners share, or a continue they repeat. */
type NamedAttempt =
  | { readonly kind: "created"; readonly result: ProgramGenerationStartResult }
  | {
      readonly kind: "continued";
      readonly programId: ProgramId;
      readonly result: ProgramGenerationStartResult;
    };

interface RunRequest {
  readonly kind: ClassifierGenerationRun["kind"];
  /** `generate`: the user's prompt, which is the turn's message. */
  readonly prompt?: string;
  readonly problem?: string;
  readonly mountContext?: ProgramMountContextV1;
}

/** `answer`, its child state kept as the run's latest. */
function seen<T extends { readonly state: ProgramChildStateV1 }>(entry: ActiveRun, answer: T): T {
  entry.childState = answer.state;
  return answer;
}

function bounded(text: string, max = DETAIL_MAX): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function ownText(value: unknown, at: string, max: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max) {
    throw new TypeError(`${at} must be a non-empty string of at most ${String(max)} characters`);
  }
  return value;
}

function ownPersistence(value: unknown): ProgramPersistence {
  if (value !== "ephemeral" && value !== "durable")
    throw new TypeError("persistence must be ephemeral or durable");
  return value;
}

function ownClientId(value: string | null | undefined): string | null {
  return value === undefined || value === null
    ? null
    : ownText(value, "requestingBrowserClientId", 256);
}

function endedDiagnostic(
  reason: ProgramGenerationEndedReason,
  detail?: string,
): ProgramGenerationDiagnostic {
  return Object.freeze({
    code: PROGRAM_GENERATION_ENDED,
    reason,
    ...(detail === undefined || detail.length === 0 ? {} : { detail: bounded(detail) }),
  });
}

function failureDetail(response: HelmCommandResponseV1): string {
  if (response.ok) return "";
  const failure = response.failure as {
    readonly kind: string;
    readonly error?: string;
    readonly diagnostic?: { readonly code: string; readonly message: string };
  };
  return failure.kind === "diagnostic" && failure.diagnostic !== undefined
    ? `${failure.diagnostic.code}: ${failure.diagnostic.message}`
    : (failure.error ?? "Pi refused the request");
}

function headMissing(programId: ProgramId): ProgramDiagnosticV1 {
  return Object.freeze({
    code: "KST_PROGRAM_HEAD_CONFLICT",
    fault: "user" as const,
    message: `Program ${programId} does not exist`,
    repair: Object.freeze({
      id: "refresh-program-head",
      params: Object.freeze({ reason: "missing", programId, currentHead: null }),
    }),
  });
}

/** The request's expected head is not the program's current head (KST_PROGRAM_HEAD_CONFLICT `stale-head`, or `missing`). */
function headMoved(programId: ProgramId, currentHead: string | null): ProgramDiagnosticV1 {
  if (currentHead === null) return headMissing(programId);
  return Object.freeze({
    code: "KST_PROGRAM_HEAD_CONFLICT",
    fault: "user" as const,
    message: `Program ${programId} is at head ${currentHead}, not the expected head`,
    repair: Object.freeze({
      id: "refresh-program-head",
      params: Object.freeze({ reason: "stale-head", programId, currentHead }),
    }),
  });
}

function headExists(programId: ProgramId, currentHead: string | null): ProgramDiagnosticV1 {
  return Object.freeze({
    code: "KST_PROGRAM_HEAD_CONFLICT",
    fault: "user" as const,
    message: `Program ${programId} already exists`,
    repair: Object.freeze({
      id: "refresh-program-head",
      params: Object.freeze({ reason: "exists", programId, currentHead }),
    }),
  });
}

/** KST_PROGRAM_PERSISTENCE_REFUSED: `generate` asked for a persistence the named program does not have, or named an ephemeral create. */
function persistenceRefused(
  programId: ProgramId,
  requested: ProgramPersistence,
  actual: ProgramPersistence | null,
): ProgramDiagnosticV1 {
  return Object.freeze({
    code: "KST_PROGRAM_PERSISTENCE_REFUSED",
    fault: "user" as const,
    message:
      actual === null
        ? `An ephemeral program's ID is minted by the host; omit id ${programId}, or create the program durably`
        : `Program ${programId} is ${actual}, not ${requested}; omit persistence to continue it`,
    repair: Object.freeze({
      id: "choose-program-persistence",
      params: Object.freeze({
        reason: actual === null ? "caller-named-id" : "persistence-mismatch",
        programId,
        requested,
        actual,
      }),
    }),
  });
}

/**
 * Helm's ports onto the runner (`HelmAuthoringPortsV1.programRuns`), each decided from the
 * runner's own table and answered without awaiting serving, so each handler may be ordered.
 * `cancel` is Stop: true when a run was claimed. The runner marks the run cancelled before its
 * first await, and the answer does not wait for the cancel's record reads, so Helm's child cancel
 * clears the host queue before the run's end could drain it; a cancel that fails later reaches
 * `cancelFailed`. `turns` are viewers' claims (`beginTurn`, `endTurn`).
 */
export function helmProgramRunPorts(
  runner: Pick<ProgramGeneration, "runningRunId" | "cancel" | "beginTurn" | "endTurn">,
  cancelFailed: (programId: string, error: unknown) => void,
) {
  return {
    cancel(programId: string): Promise<boolean> {
      if (runner.runningRunId(programId) === null) return Promise.resolve(false);
      runner.cancel({ programId }).catch((error: unknown) => cancelFailed(programId, error));
      return Promise.resolve(true);
    },
    turns: {
      begin: async (programId: string, claimId: string) => runner.beginTurn(programId, claimId),
      end: (programId: string, claimId: string) => runner.endTurn(programId, claimId),
    },
  };
}

export function createProgramGeneration(ports: ProgramGenerationPorts): ProgramGeneration {
  const appRunCap = ports.appRunCap ?? PROGRAM_GENERATION_APP_RUN_CAP;
  const repairRunCap = ports.repairRunCap ?? PROGRAM_GENERATION_REPAIR_RUN_CAP;
  const turnDeadlineMs = ports.turnDeadlineMs ?? PROGRAM_GENERATION_TURN_DEADLINE_MS;
  const time = ports.clock ?? systemProjectBootstrapClock;
  const mintRunId = ports.mintRunId ?? (() => `mgr1_${randomToken(12, "hex")}`);
  const active = new Map<ProgramId, ActiveRun>();
  /** Child stops after a run settled; the next run of the program waits for its stop. */
  const releases = new Map<ProgramId, Promise<void>>();
  /** KST_PROGRAM_GENERATION_RECORD_UNREADABLE settlement faults per program, reported by `status` until a settlement lands. */
  const faults = new Map<ProgramId, ProgramDiagnosticV1>();
  /** Settlements whose write failed; retried on the program's next status, start or cancel. */
  const pending = new Map<
    ProgramId,
    { readonly runId: string; readonly request: ProgramSettleRequest }
  >();
  const listeners = new Set<(change: ProgramGenerationChange) => void>();
  /** Creates in flight by mount name: a concurrent repeat waits for the first. */
  const creating = new Map<string, Promise<NamedAttempt>>();
  /** Requests in flight per requesting browser client; `releaseClient` marks them gone. */
  const requesting = new Map<string, Set<{ gone: boolean }>>();
  /** Viewers' claims on each program's conversation, by claim id (`beginTurn`). */
  const viewerTurns = new Map<ProgramId, Set<string>>();
  /** While a restart or reset decides, new run claims wait (`freezeClaims`). */
  let freezes = 0;
  let frozen: { readonly thawed: Promise<void>; readonly thaw: () => void } | undefined;
  /** A restart or reset was taken: no run is claimed again (`endClaims`). */
  let claimsEnded = false;
  let recovery: "pending" | "done" | "failed" = "pending";
  let recoveryFault: string | undefined;
  let closed = false;

  function emit(record: Pick<ProgramGenerationRecord, "programId" | "run"> | undefined): void {
    if (record?.run == null) return;
    const change: ProgramGenerationChange = Object.freeze({
      programId: record.programId,
      run: record.run,
    });
    for (const listener of [...listeners]) {
      try {
        listener(change);
      } catch {
        /* An observer cannot affect a run or another observer. */
      }
    }
  }

  /**
   * Ends `entry`'s claim on its program, unless a later run claimed it, and tells Helm the run
   * ended (`release`) whether or not it reached the child: a send Helm queued behind the claim
   * runs then.
   */
  function releaseRun(entry: ActiveRun): void {
    if (active.get(entry.programId) === entry) active.delete(entry.programId);
    const held = [...entry.references.values()];
    entry.references.clear();
    for (const release of held) release();
    if (closed) return;
    const request = ports.sessions();
    if (request === undefined) return;
    const release = request("release", entry.programId).then(
      () => undefined,
      () => undefined,
    );
    releases.set(entry.programId, release);
    void release.then(() => {
      if (releases.get(entry.programId) === release) releases.delete(entry.programId);
    });
  }

  /**
   * Run `request` for `clientId`; when it starts or joins a run that still runs, and the client
   * did not end meanwhile (`releaseClient`), the client references the run's program.
   */
  function requested(
    clientId: string | null,
    request: () => Promise<ProgramGenerationStartResult>,
  ): Promise<ProgramGenerationStartResult> {
    if (clientId === null) return request();
    const token = { gone: false };
    let tokens = requesting.get(clientId);
    if (tokens === undefined) requesting.set(clientId, (tokens = new Set()));
    tokens.add(token);
    const done = () => {
      tokens.delete(token);
      if (tokens.size === 0 && requesting.get(clientId) === tokens) requesting.delete(clientId);
    };
    let pending: Promise<ProgramGenerationStartResult>;
    try {
      pending = request();
    } catch (error) {
      done();
      throw error;
    }
    return pending
      .then((result) => {
        const entry = result.ok ? active.get(result.programId) : undefined;
        if (
          result.ok &&
          !token.gone &&
          entry?.runId === result.runId &&
          !entry.references.has(clientId)
        ) {
          const release = ports.reference?.(result.programId);
          if (release !== undefined) entry.references.set(clientId, release);
        }
        return result;
      })
      .finally(done);
  }

  async function readRun(programId: ProgramId): Promise<ProgramRun | null> {
    try {
      return (await ports.generation.open(programId))?.run ?? null;
    } catch (error) {
      if (error instanceof ProgramGenerationStoreError) return null;
      throw error;
    }
  }

  function refusal(
    reason: ProgramGenerationRefusalReason,
    programId: ProgramId | null,
    runId: string | null,
    run: ProgramRun | null,
  ): ProgramGenerationRefusal {
    // A null Program ID (a create before minting) refuses only as `generation-unavailable`.
    const diagnostic =
      programId === null
        ? programGenerationRefusalDiagnostic("generation-unavailable", null, runId)
        : programGenerationRefusalDiagnostic(reason, programId, runId);
    if (reason !== "generation-unavailable" || (recoveryFault === undefined && !closed)) {
      return Object.freeze({ ok: false as const, programId, diagnostic, run });
    }
    const detail = closed
      ? "the project service is closing"
      : `startup recovery failed: ${recoveryFault!}`;
    return Object.freeze({
      ok: false as const,
      programId,
      diagnostic: Object.freeze({ ...diagnostic, message: `${diagnostic.message} (${detail})` }),
      run,
    });
  }

  function refused(
    programId: ProgramId | null,
    diagnostic: ProgramDiagnosticV1,
    run: ProgramRun | null = null,
  ) {
    return Object.freeze({ ok: false as const, programId, diagnostic, run });
  }

  function unavailable(): boolean {
    return closed || recovery !== "done" || ports.sessions() === undefined;
  }

  function storeFault(
    programId: ProgramId,
    error: unknown,
    reason: "write-failed" | "read-failed",
  ): ProgramDiagnosticV1 {
    return generationUnavailable(
      programId,
      error instanceof ProgramGenerationStoreError
        ? error
        : new ProgramGenerationStoreError(reason, errorText(error), { programId }),
    );
  }

  /**
   * Settle under the store. A failed write is kept as this program's KST_PROGRAM_GENERATION_RECORD_UNREADABLE fault and as a
   * pending settlement, retried later; it is never thrown and never forgotten.
   */
  async function settle(
    programId: ProgramId,
    runId: string,
    request: ProgramSettleRequest,
  ): Promise<ProgramGenerationRecord | undefined> {
    try {
      const record = await ports.generation.settle(programId, runId, request);
      faults.delete(programId);
      if (pending.get(programId)?.runId === runId) pending.delete(programId);
      return record;
    } catch (error) {
      if (error instanceof ProgramGenerationStoreError && error.reason === "run-not-running") {
        // Another settlement won (another terminal writer); its record stands.
        if (pending.get(programId)?.runId === runId) pending.delete(programId);
        return undefined;
      }
      faults.set(programId, storeFault(programId, error, "write-failed"));
      pending.set(programId, { runId, request });
      return undefined;
    }
  }

  /** Retry a failed settlement of a run this runner no longer drives. */
  async function flushPending(programId: ProgramId): Promise<void> {
    const held = pending.get(programId);
    if (held === undefined || active.get(programId)?.runId === held.runId) return;
    emit(await settle(programId, held.runId, held.request));
  }

  function abortTurn(entry: ActiveRun): Promise<void> {
    entry.classifierAbort.abort();
    // Only a run that holds its child aborts it: Helm has started then.
    const child = entry.childState === undefined ? undefined : ports.sessions();
    entry.aborting ??= (
      child === undefined
        ? Promise.resolve()
        : child("abortTurn", entry.programId).then((answer) => {
            seen(entry, answer);
          })
    ).catch((error: unknown) => {
      entry.abortFault = errorText(error);
    });
    return entry.aborting;
  }

  /**
   * Settle a run whose turn is over, under the program's lock, so an in-flight submission lands
   * (and settles `settled`) first. A run already settled is left as it is.
   */
  async function conclude(
    entry: ActiveRun,
    ended: ProgramGenerationDiagnostic | undefined,
  ): Promise<void> {
    if (closed) return;
    const record = await ports.generation.exclusive(entry.programId, async () => {
      // An unreadable record throws to the drive, which reports it as this program's fault.
      const run = (await ports.generation.open(entry.programId))?.run ?? null;
      if (run === null || run.runId !== entry.runId || run.status !== "running") return undefined;
      const saved = entry.saved ?? run.settledRevisionId ?? undefined;
      entry.saved = saved;
      const request: ProgramSettleRequest =
        entry.ended ??
        (saved !== undefined
          ? { status: "settled", settledRevisionId: saved }
          : entry.cancelRequested
            ? { status: "cancelled" }
            : { status: "failed", diagnostics: [ended ?? endedDiagnostic("turn-ended")] });
      return settle(entry.programId, entry.runId, request);
    });
    emit(record);
  }

  /**
   * Wait for the turn to be over; its settlement carries Pi's error, if any. False when the run's
   * turn deadline passed first.
   */
  async function turnOver(
    entry: ActiveRun,
    child: ProgramChildRequestV1,
    clock: RunClock,
  ): Promise<{ readonly piError: string | null } | false> {
    return await Promise.race([
      child("turnsIdle", entry.programId).then((answer) => seen(entry, answer)),
      clock.expired.then(() => false as const),
    ]);
  }

  function asking(entry: ActiveRun): boolean {
    return entry.classifierAsking || (ports.runQuestions?.(entry.runId) ?? 0) > 0;
  }

  /** The run's deadline clock counts only while it asks nothing, a classifier question included. */
  function clockFollows(entry: ActiveRun): void {
    if (entry.clock === undefined) return;
    if (asking(entry)) entry.clock.pause();
    else entry.clock.resume();
  }

  /** `message` is the run's request to Pi without its last line, which the drive adds. */
  async function drive(entry: ActiveRun, message: string, request: RunRequest): Promise<void> {
    const runLine = entry.interactive ? PROGRAM_GENERATION_MAY_ASK : PROGRAM_GENERATION_CANNOT_ASK;
    let ended: ProgramGenerationDiagnostic | undefined;
    /** Pi's error, from the turn's settlement. */
    let piError: string | undefined;
    let writer: ProgramChildRequestV1 | undefined;
    const { programId } = entry;
    try {
      await releases.get(programId);
      const child = ports.sessions();
      if (child === undefined) throw new Error("helm sessions are unavailable");
      try {
        seen(entry, await child("hold", programId));
      } catch (error) {
        ended = endedDiagnostic("conversation-unavailable", errorText(error));
        throw error;
      }
      // The run holds the agent writer from before its classifier turn or prompt.
      const { refusal } = seen(entry, await child("holdWriter", programId));
      if (refusal !== null) {
        ended = endedDiagnostic("prompt-refused", `${refusal.code}: ${refusal.message}`);
        throw new Error(refusal.message);
      }
      writer = child;
      // The project route decides first. A classifier turn keeps the run's lifecycle: the
      // deadline and cancel abort it, and anything but a save or a handoff ends the run unsaved.
      // Pi gets the line on every path: here, or at the end of a classifier handoff packet.
      let prompt: string | undefined = `${message}\n\n${runLine}`;
      let response: HelmCommandResponseV1 | undefined;
      /** Pi's turn on a draft-only classifier handoff: only its accept_draft saves the run. */
      let handedOff = false;
      const requestId = `program-generation-${entry.runId}`.slice(0, 128);
      // One budget for the classifier step and the Pi turn; it stops while the run asks.
      const clock = runClock(turnDeadlineMs, asking(entry), time);
      entry.clock = clock;
      if (!entry.cancelRequested) {
        // An interactive run's question waits for the user's answer or reply, which resumes the classifier in
        // the same run; the deadline is paused meanwhile and nothing
        // else bounds the wait. The first turn carries the run's request.
        let reply: ClassifierRunReply | undefined;
        for (;;) {
          const step: ClassifierTurnStep | "timeout" = await Promise.race([
            child(
              "classifierTurn",
              programId,
              {
                mode: "generation",
                requestId,
                runId: entry.runId,
                ...(reply !== undefined
                  ? { reply }
                  : request.prompt === undefined
                    ? {}
                    : { prompt: request.prompt }),
                generation: {
                  kind: request.kind,
                  origin: entry.origin,
                  instructions: message,
                  runLine,
                  ...(entry.interactive ? { interactive: true as const } : {}),
                  ...(request.mountContext === undefined
                    ? {}
                    : { mountContext: request.mountContext }),
                  ...(request.problem === undefined ? {} : { problem: request.problem }),
                },
              },
              entry.classifierAbort.signal,
            ).then((answer) => seen(entry, answer).step),
            clock.expired,
          ]);
          if (step === "timeout") {
            ended = endedDiagnostic(
              "turn-timeout",
              `the classifier turn did not end within ${String(turnDeadlineMs)} ms without an open question`,
            );
            await abortTurn(entry);
            prompt = undefined;
            break;
          }
          if (step.kind === "pi") {
            // The route is `agent`: Pi gets the run's message. A route changed while the run asked
            // cannot resume the question; the child queued a typed reply as a chat turn.
            if (reply !== undefined) {
              prompt = undefined;
              ended = endedDiagnostic(
                "classifier-refused",
                "the conversation no longer runs on a classifier route; the question was not resumed, and a typed reply runs as a chat turn after the run",
              );
            }
            break;
          }
          prompt = undefined;
          if (step.kind === "handoff") {
            // Sent by the child right after the record, even if a cancel arrived meanwhile.
            response = step.response;
            handedOff = step.draftOnly;
            break;
          }
          if (step.kind === "pending" && entry.interactive) {
            entry.classifierAsking = true;
            clockFollows(entry);
            const { reply: next } = seen(
              entry,
              await child(
                "awaitClassifierReply",
                programId,
                { runId: entry.runId, turnId: step.turnId },
                entry.classifierAbort.signal,
              ),
            );
            entry.classifierAsking = false;
            clockFollows(entry);
            // Cancel, program end or Pi's exit while waiting: the conclusion settles which.
            if (next === null) break;
            reply = next;
            continue;
          }
          // `done`: saved through the wrapped source target, which reported it by
          // `sourceSettled`; a `done` without that save (a draft write, a Reject) settles failed
          // `turn-ended`. `pending` in a run without a user: a save needing approval is a pending
          // question too, and it ends like a Pi-driven run's confirmation-required save: no `saved`
          // result reaches `sourceSettled`, so the run settles failed and the draft stays pending.
          // A stale answer refuses KST_CLASSIFIER_QUESTION_STALE, carried by `classifier-refused`.
          if (step.kind === "pending") ended = endedDiagnostic("classifier-pending", step.question);
          else if (step.kind === "refused")
            ended = endedDiagnostic(
              "classifier-refused",
              `${step.diagnostic.code}: ${step.diagnostic.message}`,
            );
          // The user dropped the question, or a reply superseded it (the child queued the message
          // as a chat turn after the run): the run is cancelled.
          else if ((step.kind === "done" && step.dropped === true) || step.kind === "superseded")
            entry.cancelRequested = true;
          break;
        }
      }
      if (!entry.cancelRequested && prompt !== undefined) {
        const contextToken = entry.childState?.contextToken ?? null;
        ({ response } = seen(
          entry,
          await child("routedCommand", programId, {
            id: requestId,
            command: { type: "prompt", message: prompt },
            ...(contextToken === null ? {} : { expectedContextToken: contextToken }),
          }),
        ));
      }
      if (response !== undefined) {
        if (!response.ok) {
          ended = endedDiagnostic("prompt-refused", failureDetail(response));
        } else {
          // A cancel whose abort reached Pi before this prompt did aborted nothing: abort again.
          if (entry.cancelRequested) {
            entry.aborting = undefined;
            void abortTurn(entry);
          }
          const settled = await turnOver(entry, child, clock);
          if (settled === false) {
            ended = endedDiagnostic(
              "turn-timeout",
              `the turn did not settle within ${String(turnDeadlineMs)} ms without an open question`,
            );
            await abortTurn(entry);
          } else piError = settled.piError ?? undefined;
        }
      }
      if (entry.aborting !== undefined) await entry.aborting;
      ended ??= endedDiagnostic(
        "turn-ended",
        piError ??
          (entry.childState?.connection === "ended"
            ? "Pi exited before the turn settled"
            : handedOff
              ? "Pi ended the classifier handoff turn without a saved accept_draft; the working draft keeps its edits"
              : undefined),
      );
    } catch (error) {
      ended ??= endedDiagnostic("conversation-unavailable", errorText(error));
    } finally {
      entry.clock?.stop();
      // After the turn settled or was aborted; the hold itself ends once tool work drained. Helm
      // answers it for every held child: only a failed port refuses it, and that ends every hold.
      await writer?.("releaseWriter", programId).catch(() => undefined);
    }
    try {
      await conclude(entry, ended);
    } catch (error) {
      faults.set(entry.programId, storeFault(entry.programId, error, "write-failed"));
    }
    releaseRun(entry);
  }

  /**
   * Claim the program synchronously (busy and cap checks have no await between them and the
   * claim), then reserve or start the run in the store, then drive it in the background.
   */
  async function start(spec: {
    readonly programId: ProgramId;
    readonly origin: ProgramGenerationOrigin;
    readonly requestingBrowserClientId: string | null;
    readonly startedByUserId?: string;
    /** `generate`: the owner a program it mints gets. */
    readonly ownerUserId?: string;
    readonly mode: "generate" | "repair" | "retry";
    /** `generate` only: the run may ask the user; repair and retry runs never ask. */
    readonly interactive?: boolean;
    /** `generate` naming the program: the persistence it asked for. */
    readonly persistence?: ProgramPersistence;
    /** A host-minted create: the marker its reservation writes before anything can settle. */
    readonly marker?: ProgramMarker;
    readonly name?: string;
    /** Undefined: the current head. Null: no head (a create). */
    readonly expectedHead: ProgramRevisionId | null | undefined;
    readonly message: RunMessage;
    /** The user-facing parts of the request a classifier turn receives. */
    readonly prompt?: string;
    readonly problem?: string;
    readonly mountContext?: ProgramMountContextV1;
  }): Promise<ProgramGenerationStartResult> {
    const { programId, origin, requestingBrowserClientId, startedByUserId } = spec;
    const startedBy = startedByUserId === undefined ? {} : { startedByUserId };
    const minted = spec.marker;
    if (unavailable()) return refusal("generation-unavailable", programId, null, null);
    await flushPending(programId);
    // Ending an ephemeral target is terminal even while its cancelled child is draining.
    // A durable head overrides an old ephemeral marker, including after restart.
    if (ports.ids.ended(programId) !== null) {
      try {
        const ended = await ports.service.ended(programId);
        if (ended !== null) return refused(programId, ended, await readRun(programId));
      } catch (error) {
        if (error instanceof ProgramStoreError) return refused(programId, error.diagnostic);
        throw error;
      }
    }
    // A restart or reset is deciding whether runs are claimed: the claim waits for its answer, and
    // once one was taken (`endClaims`) refuses.
    while (frozen !== undefined && !claimsEnded) {
      await frozen.thawed;
      if (unavailable()) return refusal("generation-unavailable", programId, null, null);
    }
    if (claimsEnded) return refusal("generation-unavailable", programId, null, null);
    const running = active.get(programId);
    if (running !== undefined)
      return refusal("busy", programId, running.runId, await readRun(programId));
    if (viewerTurns.has(programId)) {
      // A viewer's command or turn holds the program's conversation; no run owns it.
      return refusal("busy", programId, null, await readRun(programId));
    }
    // A run waiting on a question computes nothing, so it holds no slot; its answer resumes it
    // even when the cap is full.
    const cap = origin === "application" ? appRunCap : repairRunCap;
    if (
      [...active.values()].filter((entry) => entry.origin === origin && !asking(entry)).length >=
      cap
    ) {
      return refusal("project-run-cap", programId, null, null);
    }
    let finished!: () => void;
    const entry: ActiveRun = {
      programId,
      runId: mintRunId(),
      origin,
      requestingBrowserClientId,
      references: new Map(),
      startedByUserId,
      interactive: spec.interactive === true,
      classifierAsking: false,
      expectedHead: null,
      childState: undefined,
      clock: undefined,
      cancelRequested: false,
      classifierAbort: new AbortController(),
      aborting: undefined,
      abortFault: undefined,
      saved: undefined,
      ended: undefined,
      // `idle` during the start below waits for the run's end, not for its start.
      done: new Promise<void>((resolve) => {
        finished = resolve;
      }),
    };
    active.set(programId, entry);
    const unclaim = () => {
      releaseRun(entry);
      finished();
    };
    let record: ProgramGenerationRecord;
    let message: string;
    try {
      const head = (await ports.service.open(programId))?.head.revisionId ?? null;
      const current = await ports.generation.open(programId);
      if (head === null) {
        // A minted create's marker never landed, and the read settling it failed: nothing on disk
        // would keep the owner of a run here. Landed, its reservation answers busy until a restart.
        if (current?.marker === undefined && ports.ids.ownerOf(programId) !== null) {
          unclaim();
          return refused(programId, headMissing(programId), current?.run ?? null);
        }
        // Without a settled head the ID registry decides whether the ID may run: an ended
        // ephemeral program reports KST_PROGRAM_ENDED for generate, repair and retry alike.
        const refusal = ports.ids.runRefusal(programId);
        if (refusal !== null) {
          unclaim();
          return refused(programId, refusal, current?.run ?? null);
        }
      }
      if (spec.persistence !== undefined) {
        // The store holding a settled head decides; before one, the marker. A durable head always
        // overrides the marker.
        const actual =
          head !== null
            ? ports.service.persistence(programId)
            : ports.ids.ephemeral(programId)
              ? "ephemeral"
              : null;
        if (actual === null ? spec.persistence === "ephemeral" : actual !== spec.persistence) {
          unclaim();
          return refused(
            programId,
            persistenceRefused(programId, spec.persistence, actual),
            current?.run ?? null,
          );
        }
      }
      if (spec.expectedHead !== undefined && spec.expectedHead !== head) {
        unclaim();
        return refused(programId, headMoved(programId, head), current?.run ?? null);
      }
      if (spec.mode === "repair" && head === null) {
        unclaim();
        return refused(programId, headMissing(programId), current?.run ?? null);
      }
      if (spec.mode === "retry" && (current?.run == null || !RETRYABLE.has(current.run.status))) {
        unclaim();
        return current?.run?.status === "running"
          ? refusal("busy", programId, current.run.runId, current.run)
          : refusal("not-retryable", programId, current?.run?.runId ?? null, current?.run ?? null);
      }
      message = await spec.message(head);
      entry.expectedHead = head;
      // Both re-read the head under the program's lock: `program-exists` / `stale-head` when it moved.
      // A minted create's reservation is the ID's first record and carries its marker; a failed
      // write refuses the create, and only a written marker enters the registry.
      if (head === null) {
        // The store keeps the program's conversation link, including one minted while `message` ran.
        record = await ports.generation.reserve({
          programId,
          runId: entry.runId,
          origin,
          requestingBrowserClientId,
          ...startedBy,
          expectedHead: null,
          ...(minted === undefined ? {} : { marker: minted }),
          ...(spec.marker === undefined ? {} : { expectedVersion: null }),
        });
        if (minted !== undefined) ports.ids.marked(programId, minted, origin);
      } else {
        record = await ports.generation.startRun({
          programId,
          runId: entry.runId,
          origin,
          requestingBrowserClientId,
          ...startedBy,
          expectedHead: head,
        });
      }
    } catch (error) {
      unclaim();
      // A reservation that landed unconfirmed still counts: its named mount resolves this
      // program, with the run nothing drives interrupted so the retry can start it again.
      if (
        minted !== undefined &&
        error instanceof ProgramGenerationStoreError &&
        error.reason === "write-failed" &&
        (await ports.ids.settleMarker(programId, minted, origin))
      ) {
        if (spec.name !== undefined) ports.ids.bindName(spec.name, programId);
        await ports.generation
          .settle(programId, entry.runId, {
            status: "interrupted",
            diagnostics: [endedDiagnostic("interrupted")],
          })
          .catch(() => undefined);
      }
      if (error instanceof ProgramGenerationStoreError) {
        if (error.reason === "busy") {
          const run = await readRun(programId);
          return refusal("busy", programId, run?.runId ?? null, run);
        }
        if (error.reason === "id-refused") return refused(programId, error.diagnostic!);
        if (error.reason === "program-exists" || error.reason === "stale-head") {
          const head = await ports.service.open(programId).then(
            (program) => program?.head.revisionId ?? null,
            () => null,
          );
          return refused(
            programId,
            error.reason === "program-exists"
              ? headExists(programId, head)
              : headMoved(programId, head),
          );
        }
        return refused(programId, generationUnavailable(programId, error));
      }
      if (error instanceof ProgramStoreError) return refused(programId, error.diagnostic);
      throw error;
    }
    if (spec.name !== undefined) ports.ids.bindName(spec.name, programId);
    faults.delete(programId);
    emit(record);
    void drive(entry, message, {
      kind: spec.mode,
      ...(spec.prompt === undefined ? {} : { prompt: spec.prompt }),
      ...(spec.mountContext === undefined ? {} : { mountContext: spec.mountContext }),
      ...(spec.problem === undefined ? {} : { problem: spec.problem }),
    }).finally(finished);
    return Object.freeze({ ok: true as const, programId, runId: entry.runId });
  }

  async function repairMessage(programId: ProgramId, problem: string | undefined): Promise<string> {
    const status =
      ports.status === undefined ? null : await ports.status(programId).catch(() => null);
    // A suspension's diagnostics usually repeat in the eligibility diagnostics; list each once.
    const diagnostics = [
      ...new Set(
        [...(status?.suspension?.diagnostics ?? []), ...(status?.diagnostics ?? [])].map(
          (diagnostic) => `- ${diagnostic.code}: ${bounded(diagnostic.message, 512)}`,
        ),
      ),
    ];
    const lines = [
      `Repair request for program ${programId}.`,
      ...(problem === undefined ? [] : [`Reported problem: ${problem}`]),
      ...(diagnostics.length === 0 ? [] : ["Current diagnostics:", ...diagnostics]),
      "Read the saved head with read_programs, fix the reported problems, and save using the selected standard source tool.",
    ];
    return lines.join("\n");
  }

  /** Mint a first program; a named create binds only after its marker writes. */
  async function create(
    spec: Omit<Parameters<typeof start>[0], "programId" | "expectedHead">,
    requested: ProgramPersistence | undefined,
  ): Promise<ProgramGenerationStartResult> {
    if (unavailable()) return refusal("generation-unavailable", null, null, null);
    const persistence = requested ?? "ephemeral";
    const marker: ProgramMarker = Object.freeze({
      persistence,
      invocation: null,
      ...(spec.ownerUserId === undefined ? {} : { ownerUserId: spec.ownerUserId }),
    });
    let programId: ProgramId;
    try {
      programId = await ports.ids.mint(spec.prompt!);
    } catch (error) {
      if (error instanceof ProgramStoreError) return refused(null, error.diagnostic);
      throw error;
    }
    return ports.ids.exclusive(programId, () =>
      start({ ...spec, programId, expectedHead: null, marker }),
    );
  }

  /** The fields a run records for its caller, owned. */
  function ownStartedBy(value: string | undefined): { readonly startedByUserId?: string } {
    return value === undefined
      ? {}
      : { startedByUserId: ownProgramOwnerUserId(value, "startedByUserId") };
  }

  function ownExpectedHead(value: string | null | undefined): ProgramRevisionId | null | undefined {
    return value === undefined || value === null
      ? value
      : ownProgramRevisionId(value, "expectedHead");
  }

  /**
   * Startup recovery settles recorded own saves of programs with a durable head; every other
   * running run becomes interrupted, including one whose recorded settlement was unsaved.
   */
  async function recoverRuns(): Promise<readonly ProgramGenerationInterruption[]> {
    const running = (await ports.generation.list()).flatMap((entry) =>
      entry.kind === "record" && entry.record.run?.status === "running" ? [entry.record] : [],
    );
    const heads = new Map<
      ProgramId,
      { head: ProgramRevisionId | null; headUnavailable?: ProgramDiagnosticV1 }
    >();
    const saved = new Map<ProgramId, ProgramGenerationRecord>();
    for (const record of running) {
      const run = record.run!;
      try {
        // Reopening reads the durable head, which settles a write left unconfirmed (KST_PROGRAM_SAVE_UNSETTLED).
        const head = (await ports.service.open(record.programId))?.head;
        heads.set(record.programId, { head: head?.revisionId ?? null });
        if (run.settledRevisionId !== null) {
          // No program is live after a restart: without a durable head the recorded settlement
          // was an ephemeral program's and ended with it, so it proves nothing.
          saved.set(
            record.programId,
            await ports.generation.settle(
              record.programId,
              run.runId,
              head === undefined
                ? { status: "interrupted", diagnostics: [endedDiagnostic("interrupted")] }
                : { status: "settled", settledRevisionId: run.settledRevisionId },
            ),
          );
        }
      } catch (error) {
        if (error instanceof ProgramStoreError) {
          heads.set(record.programId, { head: null, headUnavailable: error.diagnostic });
        } else if (error instanceof ProgramGenerationStoreError) {
          // The saved settlement did not write: the run is interrupted below, its head still reported.
          faults.set(record.programId, storeFault(record.programId, error, "write-failed"));
        } else {
          throw error;
        }
      }
    }
    const interrupted = await ports.generation.interruptRunning(endedDiagnostic("interrupted"));
    return Object.freeze(
      [...saved.values(), ...interrupted]
        .sort((left, right) =>
          left.programId < right.programId ? -1 : left.programId > right.programId ? 1 : 0,
        )
        .map((record) => {
          const known = heads.get(record.programId);
          const head = known?.head ?? null;
          return Object.freeze({
            programId: record.programId,
            run: record.run!,
            head,
            reservation: programReservationState(record, head),
            ...(known?.headUnavailable === undefined
              ? {}
              : { headUnavailable: known.headUnavailable }),
          });
        }),
    );
  }

  const generation: ProgramGeneration = {
    async recover() {
      if (recovery !== "pending") throw new TypeError("Program generation recovery runs once");
      let recovered: readonly ProgramGenerationInterruption[];
      try {
        // Every record, decoded or not, before any run: until then every create refuses.
        ports.ids.recover(await ports.generation.list());
        await ports.ids.recoverNames();
        recovered = await recoverRuns();
      } catch (error) {
        // Generation stays refused (KST_PROGRAM_GENERATION_REFUSED generation-unavailable); source serving continues.
        recovery = "failed";
        recoveryFault = errorText(error);
        return Object.freeze([]);
      }
      recovery = "done";
      for (const entry of recovered) emit(entry);
      return recovered;
    },

    generate(request) {
      const prompt = ownText(request.prompt, "prompt", PROMPT_MAX);
      if (request.origin !== "application")
        throw new TypeError("generate is an application request");
      if (
        request.expectedHead !== undefined &&
        request.programId === undefined &&
        request.name === undefined
      ) {
        throw new TypeError("generate names an expectedHead only with a programId or name");
      }
      const persistence =
        request.persistence === undefined ? undefined : ownPersistence(request.persistence);
      if (request.name !== undefined && request.programId !== undefined)
        throw new TypeError("generate accepts name or programId, never both");
      // A program's owner is decided at its mint, and a named ID is not minted here.
      if (request.ownerUserId !== undefined && request.programId !== undefined)
        throw new TypeError("generate names an owner only for a program it may mint");
      const name = request.name === undefined ? undefined : ownProgramName(request.name);
      if (request.interactive !== undefined && request.interactive !== true)
        throw new TypeError("interactive must be true when present");
      const spec = {
        origin: "application" as const,
        mode: "generate" as const,
        prompt,
        ...(request.interactive === true ? { interactive: true } : {}),
        ...(request.mountContext === undefined ? {} : { mountContext: request.mountContext }),
        message: async () =>
          request.mountContext === undefined
            ? prompt
            : `${prompt}\n\n${programMountContextMessage(request.mountContext)}`,
        requestingBrowserClientId: ownClientId(request.requestingBrowserClientId),
        ...ownStartedBy(request.startedByUserId),
        ...(request.ownerUserId === undefined
          ? {}
          : { ownerUserId: ownProgramOwnerUserId(request.ownerUserId, "ownerUserId") }),
      };
      return requested(spec.requestingBrowserClientId, () => {
        if (request.programId !== undefined) {
          return start({
            ...spec,
            programId: ownProgramId(request.programId),
            expectedHead: ownExpectedHead(request.expectedHead),
            ...(persistence === undefined ? {} : { persistence }),
          });
        }
        if (name === undefined) return create(spec, persistence);
        const owner = spec.ownerUserId ?? null;
        const key = programNameKey(owner, name);
        // Only a create joins: a continue starts unjoined, so a concurrent one refuses `busy` and no
        // prompt is dropped.
        const proceed = (programId: ProgramId) =>
          start({
            ...spec,
            programId,
            expectedHead: ownExpectedHead(request.expectedHead),
            ...(persistence === undefined ? {} : { persistence }),
          });
        const inFlight = creating.get(key);
        if (inFlight !== undefined) {
          // A joined create answers the first creator's program and run; this prompt is not run, and
          // the answer says so (`joined`), so the caller can deliver it another way. Its
          // interactivity is ignored too: the run is the first creator's.
          return inFlight.then((outcome) =>
            outcome.kind !== "created"
              ? proceed(outcome.programId)
              : outcome.result.ok
                ? Object.freeze({ ...outcome.result, joined: true as const })
                : outcome.result,
          );
        }
        const bound = ports.ids.resolveName(owner, name);
        if (bound !== null) return proceed(bound);
        const attempt = ports.ids
          .exclusiveName(owner, name, async (): Promise<NamedAttempt> => {
            // Another caller may have bound the name while this one waited for the lock.
            const existing = ports.ids.resolveName(owner, name);
            return existing === null
              ? { kind: "created", result: await create({ ...spec, name }, persistence) }
              : { kind: "continued", programId: existing, result: await proceed(existing) };
          })
          .finally(() => creating.delete(key));
        creating.set(key, attempt);
        return attempt.then((outcome) => outcome.result);
      });
    },

    repair(request) {
      const programId = ownProgramId(request.programId);
      if (request.origin !== "application" && request.origin !== "helm-repair") {
        throw new TypeError("repair origin must be application or helm-repair");
      }
      const problem =
        request.problem === undefined
          ? undefined
          : ownText(request.problem, "problem", PROBLEM_MAX);
      const requestingBrowserClientId = ownClientId(request.requestingBrowserClientId);
      return requested(requestingBrowserClientId, () =>
        start({
          programId,
          origin: request.origin,
          mode: "repair",
          expectedHead: ownExpectedHead(request.expectedHead),
          requestingBrowserClientId,
          ...ownStartedBy(request.startedByUserId),
          message: () => repairMessage(programId, problem),
          ...(problem === undefined ? {} : { problem }),
        }),
      );
    },

    retry(request) {
      const programId = ownProgramId(request.programId);
      const expectedHead = ownExpectedHead(request.expectedHead);
      const requestingBrowserClientId = ownClientId(request.requestingBrowserClientId);
      return requested(requestingBrowserClientId, async () => {
        const previous = await readRun(programId);
        return start({
          programId,
          origin: previous?.origin ?? "application",
          mode: "retry",
          expectedHead,
          requestingBrowserClientId,
          ...ownStartedBy(request.startedByUserId),
          message: async () =>
            [
              `Retry request for program ${programId}: the previous generation run ended ` +
                `${previous?.status ?? "unsaved"} without a saved revision.`,
              "Continue the request above in this conversation: read the program's current state with " +
                "read_programs, fix the earlier diagnostics, and save using the selected standard source tool.",
            ].join("\n"),
        });
      });
    },

    async cancel(request) {
      const programId = ownProgramId(request.programId);
      if (closed)
        return refusal(
          "generation-unavailable",
          programId,
          active.get(programId)?.runId ?? null,
          null,
        );
      const entry = active.get(programId);
      if (entry === undefined || (request.runId !== undefined && request.runId !== entry.runId)) {
        await flushPending(programId);
        const run = await readRun(programId);
        return refusal("run-not-running", programId, run?.runId ?? null, run);
      }
      // Marked before the first await: Stop sends the child's cancel right after calling this, and
      // a turn that ends meanwhile must settle `cancelled`, not `turn-ended`. Without a child yet,
      // the drive sees the request before it prompts. Accepted and pending: the abort and the
      // settlement continue after this answer (`status`, `subscribe`).
      entry.cancelRequested = true;
      void abortTurn(entry);
      // An earlier run's failed settlement is retried as on every cancel.
      await flushPending(programId);
      return Object.freeze({
        ok: true as const,
        programId,
        runId: entry.runId,
        run: await readRun(programId),
      });
    },

    releaseClient(browserClientId) {
      for (const token of requesting.get(browserClientId) ?? []) token.gone = true;
      for (const entry of active.values()) {
        const release = entry.references.get(browserClientId);
        entry.references.delete(browserClientId);
        release?.();
      }
    },

    async cancelStartedBy(userId) {
      const entries = [...active.values()].filter(
        (entry) => entry.startedByUserId === userId && ports.ids.ownerOf(entry.programId) === null,
      );
      if (entries.length === 0) return;
      for (const entry of entries) entry.cancelRequested = true;
      let stopWaiting!: () => void;
      const waited = new Promise<void>((resolve) => {
        stopWaiting = time.schedule(CANCEL_STARTED_BY_WAIT_MS, resolve);
      });
      await Promise.race([Promise.all(entries.map(abortTurn)), waited]);
      stopWaiting();
      const failed = entries.filter((entry) => entry.abortFault !== undefined);
      if (failed.length > 0) {
        throw new Error(
          `generations did not cancel: ${failed.map((entry) => entry.programId).join(", ")}`,
        );
      }
    },

    async status(request) {
      const programId = ownProgramId(request.programId);
      await flushPending(programId);
      let head: ProgramRevisionId | null = null;
      let headUnavailable: ProgramDiagnosticV1 | undefined;
      try {
        head = (await ports.service.open(programId))?.head.revisionId ?? null;
      } catch (error) {
        // The program store's coded fault: head and reservation are unknown, not absent.
        if (!(error instanceof ProgramStoreError)) throw error;
        headUnavailable = error.diagnostic;
      }
      let record: ProgramGenerationRecord | undefined;
      let unavailableRecord: ProgramDiagnosticV1 | undefined;
      try {
        record = await ports.generation.open(programId);
      } catch (error) {
        if (!(error instanceof ProgramGenerationStoreError)) throw error;
        unavailableRecord = generationUnavailable(programId, error);
      }
      const ended =
        headUnavailable === undefined && head === null
          ? (ports.ids.ended(programId) ?? undefined)
          : undefined;
      const running = active.get(programId);
      const fault = headUnavailable ?? ended ?? unavailableRecord ?? faults.get(programId);
      const persistence =
        ended === undefined ? ports.service.persistence(programId) : ("ephemeral" as const);
      return Object.freeze({
        programId,
        head,
        persistence,
        settledHead: head,
        savedHead: persistence === "durable" ? head : null,
        reservation: headUnavailable === undefined ? programReservationState(record, head) : null,
        run: record?.run ?? null,
        asking: running !== undefined && asking(running),
        ...(fault === undefined ? {} : { generationUnavailable: fault }),
      });
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    runningRunId(programId) {
      return active.get(programId)?.runId ?? null;
    },

    activeRun(programId) {
      const entry = active.get(programId);
      return entry === undefined
        ? null
        : Object.freeze({ runId: entry.runId, interactive: entry.interactive });
    },

    runQuestionsChanged(runId) {
      const entry = [...active.values()].find((candidate) => candidate.runId === runId);
      if (entry !== undefined) clockFollows(entry);
    },

    async sourceSettled(programId, result) {
      const entry = active.get(ownProgramId(programId));
      if (entry === undefined) return;
      if (
        result.status === "saved" &&
        result.savedBasis?.kind === "program" &&
        result.savedBasis.intent === "update"
      ) {
        entry.saved = result.savedBasis.head;
        try {
          emit(await ports.generation.recordSave(entry.programId, entry.runId, entry.saved));
        } catch (error) {
          faults.set(entry.programId, storeFault(entry.programId, error, "write-failed"));
        }
      }
    },
    async programEnded(programId, ended) {
      const owned = ownProgramId(programId);
      if (closed) return;
      const stop = (runId: string | null): ActiveRun | undefined => {
        const entry = active.get(owned);
        if (entry === undefined || (runId !== null && entry.runId !== runId)) return undefined;
        entry.cancelRequested = true;
        void abortTurn(entry);
        return entry;
      };
      // The turn stops at once; the record is settled under the lock below.
      stop(null);
      faults.delete(owned);
      const reason = (ended.repair.params as { readonly reason?: unknown } | undefined)?.reason;
      const record = await ports.generation.exclusive(owned, async () => {
        const run = (await ports.generation.open(owned))?.run ?? null;
        if (run?.status !== "running") return undefined;
        const request: ProgramSettleRequest = {
          status: "cancelled",
          diagnostics: [
            Object.freeze({ code: ended.code, ...(typeof reason === "string" ? { reason } : {}) }),
          ],
        };
        // A run started in the window between its check and the end is claimed by now. Its
        // conclusion settles the ended target too, should the write below fail.
        const entry = stop(run.runId);
        if (entry !== undefined) entry.ended = request;
        const settled = await settle(owned, run.runId, request);
        // A settlement that did not write stays pending (retried later) and is this step's failure.
        const fault = pending.get(owned)?.runId === run.runId ? faults.get(owned) : undefined;
        if (fault !== undefined) throw fault;
        return settled;
      });
      emit(record);
    },
    beginTurn(programId, claimId) {
      const owned = ownProgramId(programId);
      const run = active.get(owned);
      if (run !== undefined) return run.runId;
      const claims = viewerTurns.get(owned) ?? new Set<string>();
      claims.add(claimId);
      viewerTurns.set(owned, claims);
      return null;
    },

    endTurn(programId, claimId) {
      const owned = ownProgramId(programId);
      const claims = viewerTurns.get(owned);
      if (claims?.delete(claimId) === true && claims.size === 0) viewerTurns.delete(owned);
    },

    claimedRuns() {
      return [...active.keys()];
    },

    freezeClaims() {
      // Once a request was taken no start claims again: a later freeze (a joining request's) has
      // nothing to hold.
      if (claimsEnded) return () => undefined;
      freezes += 1;
      if (frozen === undefined) {
        let thaw!: () => void;
        const thawed = new Promise<void>((resolve) => {
          thaw = resolve;
        });
        frozen = { thawed, thaw };
      }
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        freezes -= 1;
        if (freezes > 0) return;
        frozen?.thaw();
        frozen = undefined;
      };
    },

    endClaims() {
      claimsEnded = true;
      frozen?.thaw();
      frozen = undefined;
    },

    async idle() {
      await Promise.all([...active.values()].map((entry) => entry.done));
      await Promise.all([...releases.values()]);
    },

    close() {
      closed = true;
      frozen?.thaw();
      frozen = undefined;
    },
  };
  return Object.freeze(generation);
}
