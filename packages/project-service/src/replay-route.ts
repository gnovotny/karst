/**
 * A project's replay as a host serves it: the replay file (`.karst/state/replay.json`, read at the
 * start into the replay slot, which a load replaces at run time), the answers to Pi's `karst-replay` requests (`POST /p/replay/responses`: the model
 * bridge in karstbox, the service's own loopback listener natively), the control Helm drives it
 * with (`PROJECT_REPLAY_PATH`), and the replay log (`.karst/logs/replay.ndjson`, one JSON row per
 * answered request). The core (`replay-responses.ts`) places and answers each request; this module
 * holds the control state the core's hooks wait on.
 *
 * - Pause holds the stream between deltas; the speed divides every wait from the next delta on.
 * - Ordered stop (`onDivergence: stop`, the default): a request carrying a recorded call's result
 *   after `checkedThrough` waits until Helm posts a `checkedThrough` at or past it, or `stop`; after
 *   a stop it gets the stop line. Example: turn 1 calls `t1.s1`, `t1.s2`; the request carrying both
 *   results waits while `checkedThrough` is unset or `t1.s1`. `checkedThrough: "t1.s2"` lets it go;
 *   `stop: true` answers it with `STOPPED_TEXT`, so no message after a differing result is served.
 *   Under `continue` no request waits.
 * - `until`: the core serves that call's message only up to it; the request after it (past its
 *   place in its turn, a continuation of that turn, or any later turn) gets the stop line.
 * - `holdBefore`: each listed call waits before its first event until a `release` names it, once,
 *   or a `stop`, after which the answer ends with the stop line and the call never goes out.
 * - Answers (D25): a streamed save with a recorded `answer.preview` waits after its last argument
 *   delta, before `function_call_arguments.done` (so before Pi runs the save). Helm posts each
 *   preview question of the call as it opens (`asked`) and as its answer is taken (`answered`,
 *   with the ids it answered). The save goes on once no posted question is unanswered and the
 *   answers given cover the recorded `answer.preview`, on a `stop`, or after
 *   `ANSWERS_DEADLINE_MS` of play (paused time not counted); a deadline is logged, and the save
 *   then likely asks again and differs from its record (D4). Example: `t1.s2` `source_edit` with
 *   `answer: {preview: {choices: {m1}}}` streams its arguments; its preview opens question `q1`;
 *   Helm posts `asked: {call: "t1.s2", question: "q1"}`, answers `m1`, and posts `answered: {call:
 *   "t1.s2", question: "q1", choices: ["m1"]}`; the save then runs with the answer recorded.
 * - Stop: the request placed past the end of a `stopped` turn (kind `stop`) waits, its hold
 *   `{kind: "stop", turn}` in the view, until its client goes (Helm cancels the turn on seeing the
 *   hold, so Pi records the aborted message the person's Stop left), a `stop` or the close.
 * - Continuations: the service asks `continuation` at each settle of the replay's conversation and
 *   sends the scripted continuation turn with its recorded note and details; it decides none of
 *   its own (`helm-session.ts`, `settleContinuation`).
 * - The person's writes (`app`): each runs once its place is reached, in order: Helm's
 *   `checkedThrough` reaches its call or a later one, or a request past its results hold reaches
 *   past the place (turn N's prompt for `t<N>`, a later result for a call: so a write after a call
 *   the replay never serves still runs). A request whose place follows a write that has not run
 *   waits (`app` hold). Example:
 *   `{after: "t4.s16"}`; Helm posts `checkedThrough: "t4.s16"`, the route runs the write through
 *   `appInvoke`, and the request carrying `t4.s16`'s result goes once it ran. A refusal, or a
 *   terminal kind other than the recorded one, is a divergence `app <meaning>`: logged, and under
 *   `onDivergence: stop` the replay stops. Each write's outcome is a `ReplayLogAppRow`.
 * - Each hold appends a `ReplayLogHoldRow` to the log as it starts, so a held replay shows there.
 */
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  KARST_REPLAY_MODEL_ID,
  REPLAY_LOAD_MAX_BYTES,
  type ReplayCallViewV1,
  type ReplayLoadReplyV1,
  type ReplayHoldV1,
  type ReplayTurnViewV1,
  type ReplayPreviewQuestionV1,
  type ReplayViewV1,
  withRetiredCodes,
} from "@karst/chat/replay";
import { registeredDiagnosticGuide } from "@karst/authoring-surface/final-authoring-surface";

import {
  ACT_TOOL,
  appAnchors,
  checkScenario,
  ROWS_TOOL,
  replayResponder,
  scriptedCallIds,
  servePlan,
  unservable,
  type ReplayControl,
  type ReplayFile,
  type ReplayRequestRow,
  type ScenarioActResult,
  type ScenarioAppWrite,
  type ScenarioCall,
  type ScenarioPhotoResult,
  type ScenarioRowsResult,
  type ServePlan,
} from "./replay-responses.js";

/** The replay file, project-relative. Natively its presence at the start offers `karst-replay` (D18). */
export const REPLAY_FILE_PATH = ".karst/state/replay.json";
/** The replay log, project-relative: one row (`ReplayLogRow`) per answered request, appended. */
export const REPLAY_LOG_PATH = ".karst/logs/replay.ndjson";
/** The replay route's base path; `karst-replay`'s base URL names it, and Pi posts to `/responses`. */
export const REPLAY_ROUTE_PATH = "/p/replay";
export const REPLAY_RESPONSES_PATH = `${REPLAY_ROUTE_PATH}/responses`;
/** Answers a scripted photo, row or act call with its recorded result (`replay-tools.ts`). */
export const REPLAY_RESULT_PATH = `${REPLAY_ROUTE_PATH}/result`;

/** The most a control or `REPLAY_RESULT_PATH` `POST` body may hold; a `load` has its own cap. */
export const COMMAND_MAX_BYTES = 4_096;
/** The most a `load` body may hold: a curated replay file is 12-15 KB. */
export const LOAD_MAX_BYTES = REPLAY_LOAD_MAX_BYTES;
/** The fastest speed a control command sets; the file's `speed` takes any (the replay tool's `--speed`). */
const MAX_SPEED = 16;
/**
 * How long a held answer (pause, an ordered-stop wait, `holdBefore`) goes without a byte before it
 * gets an SSE comment, so the client's body timeout (Pi's 300 s, `pi-worker.ts`) never fires.
 */
export const REPLAY_KEEPALIVE_MS = 15_000;
/** How long, in play (paused time not counted), a save waits for its preview answers (D25). */
export const ANSWERS_DEADLINE_MS = 10_000;

type Json = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTextList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every(isText);

/** A hold as the log records it: what held the request, from `at` to `releasedAt` (epoch ms). */
export type ReplayLoggedHold = ReplayHoldV1 & {
  readonly at: number;
  releasedAt?: number;
  /** An `answers` hold its deadline ended, before its preview questions were answered. */
  expired?: true;
};

/** A request's log row, written once it is answered: the core's row and the holds it waited on. */
export type ReplayLogRow = ReplayRequestRow & { holds?: ReplayLoggedHold[] };

/**
 * Written as a hold starts, before the request's own row: request `number` (placed as `kind`,
 * `turn`, `position`) waits on `held`. A hold row with no later row of its number is a replay still
 * held, for example on a result Helm has not acknowledged.
 */
export interface ReplayLogHoldRow {
  readonly number: number;
  readonly kind?: ReplayRequestRow["kind"];
  readonly turn?: number;
  readonly position?: number;
  readonly held: ReplayHoldV1 & { readonly at: number };
}

/**
 * One app write as it ran (`app`), with its recorded terminal kind and what the host answered:
 * `outcome` the terminal kind and code, or `refused` and its code; `divergence` when they differ.
 */
export interface ReplayLogAppRow {
  readonly app: string;
  readonly after: string;
  readonly invocationId: string;
  readonly at: number;
  readonly recorded: ScenarioAppWrite["recorded"];
  readonly outcome: ReplayAppOutcome;
  readonly divergence?: true;
}

/** What the host answered an app write: its terminal kind (and code), or a refusal's code. */
export type ReplayAppOutcome =
  | { readonly terminalKind: string; readonly code?: string }
  | { readonly refused: string };

/**
 * Runs one recorded app write on the served application with its recorded invocation id
 * (`REPLAY_INVOKE_PATH_V1`); never rejects.
 */
export type ReplayAppInvoke = (write: ScenarioAppWrite) => Promise<ReplayAppOutcome>;

const OPTION_CHECKS: Readonly<Record<string, (value: unknown) => boolean>> = Object.freeze({
  dropped: isTextList,
  until: isText,
  holdBefore: isTextList,
  chunkBytes: (value) => Number.isSafeInteger(value) && Number(value) > 0,
  intervalMs: (value) => typeof value === "number" && Number.isFinite(value) && value >= 0,
  speed: (value) => typeof value === "number" && Number.isFinite(value) && value > 0,
  onDivergence: (value) => value === "stop" || value === "continue",
});

/**
 * The replay file's value, checked: `{scenario, options?}` with a scenario `checkScenario` admits,
 * options of their types naming only the scenario's calls, and no call `unservable` refuses.
 * Returns it, or throws naming its first fault.
 */
export function checkReplayFile(value: unknown): ReplayFile {
  if (!isRecord(value)) throw new Error("the replay file must be an object");
  for (const key of Object.keys(value))
    if (key !== "scenario" && key !== "options")
      throw new Error(`${key} is not a replay file field`);
  const scenario = checkScenario(value.scenario);
  const options = value.options ?? {};
  if (!isRecord(options)) throw new Error("options must be an object");
  for (const [key, option] of Object.entries(options)) {
    const check = OPTION_CHECKS[key];
    if (check === undefined) throw new Error(`options.${key} is not a replay option`);
    if (!check(option)) throw new Error(`options.${key} has the wrong type`);
  }
  const ids = new Set(
    scenario.turns.flatMap((turn) =>
      turn.messages.flatMap((message) => (message.calls ?? []).map((call) => call.id)),
    ),
  );
  const dropped = new Set((options.dropped as readonly string[] | undefined) ?? []);
  for (const id of dropped)
    if (!ids.has(id))
      throw new Error(`options name ${JSON.stringify(id)}, no call of the scenario`);
  const refused = unservable(scenario, dropped);
  if (refused.length > 0)
    throw new Error(`call ${refused[0]!.id} cannot be served: ${refused[0]!.reason}`);
  // `until` and `holdBefore` act on a call as it is served: a dropped or unreplayable one never is,
  // so naming it would serve the whole run unheld.
  const plan = servePlan(scenario, dropped);
  const served = new Set(
    plan.turns.flatMap((turn) =>
      turn.messages.flatMap((message) => message.calls.map(({ id }) => id)),
    ),
  );
  for (const id of [
    ...((options.holdBefore as readonly string[] | undefined) ?? []),
    ...(options.until === undefined ? [] : [options.until as string]),
  ])
    if (!served.has(id))
      throw new Error(
        `options name ${JSON.stringify(id)}, ${ids.has(id) ? "a call the replay does not serve" : "no call of the scenario"}`,
      );
  return value as unknown as ReplayFile;
}

/** The served place of call `id`: its turn and its index among the turn's served calls. */
function servedPlace(
  plan: ServePlan,
  id: string,
): { readonly turn: number; readonly index: number } | undefined {
  for (const [index, turn] of plan.turns.entries())
    for (const message of turn.messages) {
      const at = message.calls.findIndex((call) => call.id === id);
      if (at !== -1) return { turn: index + 1, index: message.start + at };
    }
  return undefined;
}

const PREVIEW_QUESTION_FIELDS = ["call", "question", "choices", "renames", "consent"];

/**
 * A save's preview answers so far: the questions Helm posted open, those it answered, and what of
 * the recorded pool no answer gave yet.
 */
interface PreviewProgress {
  readonly open: Set<string>;
  readonly answered: Set<string>;
  readonly choices: Set<string>;
  readonly renames: Set<string>;
  /** The recorded pool gives consent and no answer gave it yet. */
  consentOwed: boolean;
}
function previewProgress(pool: {
  readonly consent?: boolean;
  readonly choices?: Readonly<Record<string, unknown>>;
  readonly renames?: Readonly<Record<string, unknown>>;
}): PreviewProgress {
  return {
    open: new Set(),
    answered: new Set(),
    choices: new Set(Object.keys(pool.choices ?? {})),
    renames: new Set(Object.keys(pool.renames ?? {})),
    consentOwed: pool.consent !== undefined,
  };
}
/** No posted question is open and the answers gave every recorded id (and consent, if recorded). */
function previewAnswered(progress: PreviewProgress): boolean {
  return (
    progress.answered.size > 0 &&
    progress.open.size === 0 &&
    progress.choices.size === 0 &&
    progress.renames.size === 0 &&
    !progress.consentOwed
  );
}

/** A replay control `POST` the route refuses (HTTP 400). */
export class ReplayCommandError extends Error {
  override readonly name = "ReplayCommandError";
}

/**
 * A control command to a closed replay, one a load replaced, or naming another replay's `loadId`
 * (HTTP 409 `project-replay-closed`).
 */
export class ReplayClosedError extends Error {
  override readonly name = "ReplayClosedError";
}

/** One start's replay: its Responses route, its control and its log. */
export interface ProjectReplay {
  /** Answers `POST REPLAY_RESPONSES_PATH` with the core's events as SSE. */
  respond(request: Request): Promise<Response>;
  /** The control route's view. */
  view(): ReplayViewV1;
  /**
   * Applies a control command (`ReplayControlCommandV1`) and returns the view; after `close`, or
   * for a command whose `loadId` is not this replay's, throws `ReplayClosedError` and changes
   * nothing. Example: a `checkedThrough` derived from replay 1's view and retried after a load
   * reaches replay 2 and changes nothing there.
   */
  command(input: unknown): ReplayViewV1;
  /**
   * The recorded result (`ScenarioCall.result`) of the call a `POST REPLAY_RESULT_PATH` body names,
   * `{conversation, callId, tool}` with Pi's session id and tool call id, or why there is none: the
   * replay closed, plays in another conversation, or recorded none for that call. A `data_create`
   * that recorded no ids, and an `app_act` that recorded no step results, answer `null`. A stopped replay still answers a call it issued before the
   * stop.
   */
  result(
    input: unknown,
  ):
    | { readonly result: ScenarioPhotoResult | ScenarioRowsResult | ScenarioActResult | null }
    | { readonly fault: string };
  /**
   * A turn of `conversation` settled (`settled`: `finished`; `guarded` when an argument guard
   * aborted it; null when it was stopped or did not finish; `refused` the service's reason no
   * continuation can start now, such as "a message waits"): the continuation turn the scenario
   * holds next, to send with its recorded note and details, or undefined. The turn is the one of
   * the conversation's last request. Its continuation follows only when that request was the
   * turn's last message, served whole (or aborted by the guard, for `guarded`), the recorded
   * continuation is `stopped-call` exactly when the settle is `guarded`, and nothing refused it;
   * otherwise, when the next turn is a continuation, the replay stops, as at any divergence,
   * logging why (a divergence before a refusal). Each request hands one out at most once.
   * Example: turn 1's final message was served and turn 2 is a continuation: turn 2's note.
   */
  continuation(
    conversation: string,
    settled: ReplaySettled | null,
    refused?: string,
  ): ReplayContinuation | undefined;
  /** Settles once every row answered so far is in the log. */
  flushed(): Promise<void>;
  /**
   * Stops the replay for good: every request held or answered from now on gets the stop line (a
   * held save fails `replay_stopped`, a paused answer too), and no command applies. Example: a
   * load closes the replay it replaces, so a request it held before `t1.s3` ends with the stop
   * line, never with `t1.s3`.
   */
  close(): void;
}

/** How a replay turn settled: finished, or aborted by an argument guard. */
export type ReplaySettled = "finished" | "guarded";

/** A scripted continuation turn as the service sends it (`ProjectReplay.continuation`). */
export interface ReplayContinuation {
  readonly content: string;
  readonly details: Readonly<Record<string, unknown>>;
  /** Its place among the continuations after the person's message, from 1 (the turn record's). */
  readonly total: number;
  /**
   * The service could not start it (its details did not decode, a refused or failed round, Pi's
   * end): the replay stops, logging `why`, so Helm shows the replay ended instead of waiting.
   */
  notStarted(why: string): void;
}

/** Pi's session affinity header on every provider request: its session id, the conversation's. */
const CONVERSATION_HEADER = "x-client-request-id";

/**
 * Writes each answered request's row to `logPath`; a failed write goes to `log`. An answer silent
 * for `keepaliveMs` (default `REPLAY_KEEPALIVE_MS`, checked as often) gets a keepalive comment; a
 * save waits `answersDeadlineMs` of play for its preview answers.
 */
export function createProjectReplay(
  file: ReplayFile,
  logPath: string,
  log: (line: string) => void = (line) => process.stderr.write(`${line}\n`),
  keepaliveMs: number = REPLAY_KEEPALIVE_MS,
  answersDeadlineMs: number = ANSWERS_DEADLINE_MS,
  appInvoke?: ReplayAppInvoke,
): ProjectReplay {
  const { scenario } = file;
  const options = file.options ?? {};
  /** This open's id: every command names it. */
  const loadId = globalThis.crypto.randomUUID();
  const responder = replayResponder(file, KARST_REPLAY_MODEL_ID);
  const rows: ReplayRequestRow[] = [];

  const calls: ReplayCallViewV1[] = [];
  /** Each scenario call id's place in scenario order. */
  const order = new Map<string, number>();
  /** Each issued tool call id's scenario call id. */
  const byCallId = new Map<string, string>();
  /** Each issued tool call id's scenario call. */
  const scripted = new Map<string, ScenarioCall>();
  scenario.turns.forEach((turn, turnIndex) =>
    turn.messages.forEach((message, messageIndex) =>
      (message.calls ?? []).forEach((call, callIndex) => {
        const { callId } = scriptedCallIds(turnIndex + 1, messageIndex + 1, callIndex + 1);
        order.set(call.id, order.size);
        byCallId.set(callId, call.id);
        scripted.set(callId, call);
        calls.push({
          id: call.id,
          callId,
          turn: turnIndex + 1,
          tool: call.tool,
          // A recorded code Karst no longer defines is marked, so Helm's check does not stop on it.
          ...(call.recorded === undefined
            ? {}
            : {
                recorded: withRetiredCodes(
                  call.recorded,
                  (code) => registeredDiagnosticGuide(code) !== undefined,
                ),
              }),
          ...(call.answer === undefined ? {} : { answer: call.answer }),
        });
      }),
    ),
  );
  const recorded = new Set(calls.filter((call) => call.recorded !== undefined).map(({ id }) => id));
  /**
   * The streamed saves whose preview answers Helm gives, by call id: each waits until no question
   * Helm posted for it is open and the answers given cover its recorded pool.
   */
  const previewed = new Map(
    calls.flatMap((call) =>
      call.answer !== undefined && "preview" in call.answer
        ? [[call.id, previewProgress(call.answer.preview)] as const]
        : [],
    ),
  );
  /** Run on a pause or play: each `answers` hold's deadline stops or starts its clock. */
  const pauseWatchers = new Set<() => void>();
  /** A command's `asked` or `answered`, checked: a question of a call with preview answers. */
  const previewQuestion = (value: unknown, field: string): ReplayPreviewQuestionV1 => {
    const fields = field === "asked" ? ["call", "question"] : PREVIEW_QUESTION_FIELDS;
    if (
      !isRecord(value) ||
      !Object.keys(value).every((key) => fields.includes(key)) ||
      !(isText(value.call) && previewed.has(value.call)) ||
      !isText(value.question) ||
      !(value.choices === undefined || isTextList(value.choices)) ||
      !(value.renames === undefined || isTextList(value.renames)) ||
      !(value.consent === undefined || value.consent === true)
    )
      throw new ReplayCommandError(
        `${field} must name a question of a call with recorded preview answers`,
      );
    return value as unknown as ReplayPreviewQuestionV1;
  };
  const onDivergence = options.onDivergence ?? "stop";
  const holdBefore = new Set(options.holdBefore ?? []);
  const untilPlace =
    options.until === undefined ? undefined : servedPlace(responder.plan, options.until);

  const state = {
    // 2x starts (D10); a file's `speed` option sets another start.
    speed: options.speed ?? 2,
    paused: false,
    stopped: false,
    checkedThrough: undefined as string | undefined,
    /**
     * The conversation the replay plays in: the first request's. A request from any other gets the
     * stop line, so a second chat replaying turn 1 is never served past results only the first
     * chat's checks passed.
     */
    conversation: undefined as string | undefined,
  };
  /** The last request of the replay's conversation, as placed: the turn a settle ended. */
  let lastOwn: ReplayRequestRow | undefined;
  /** The request whose turn's continuation was handed out, so a repeated settle sends none. */
  let continuedFrom: ReplayRequestRow | undefined;
  const released = new Set<string>();
  const holds = new Set<ReplayHoldV1>();
  let closed = false;
  /** Each waiter's wake-up: every command and the close run them all. */
  const sleepers = new Set<() => void>();
  const wake = () => {
    for (const sleeper of [...sleepers]) sleeper();
  };
  /** Until `ready()`, the client goes (`signal`) or the replay closes. */
  const waitFor = async (ready: () => boolean, signal: AbortSignal): Promise<void> => {
    while (!ready() && !signal.aborted && !closed)
      await new Promise<void>((resolve) => {
        const done = () => {
          sleepers.delete(done);
          signal.removeEventListener("abort", done);
          resolve();
        };
        sleepers.add(done);
        signal.addEventListener("abort", done, { once: true });
      });
  };
  /** Waits on `ready` as `hold`, which the view shows and the request's row records. */
  const holding = async (
    hold: ReplayHoldV1,
    ready: () => boolean,
    signal: AbortSignal,
    row: ReplayLogRow,
  ): Promise<ReplayLoggedHold | undefined> => {
    if (ready()) return undefined;
    const logged: ReplayLoggedHold = { ...hold, at: Date.now() };
    (row.holds ??= []).push(logged);
    holds.add(hold);
    record({
      number: row.number,
      ...(row.kind === undefined ? {} : { kind: row.kind }),
      ...(row.turn === undefined ? {} : { turn: row.turn }),
      ...(row.position === undefined ? {} : { position: row.position }),
      held: { ...hold, at: logged.at },
    } satisfies ReplayLogHoldRow);
    try {
      await waitFor(ready, signal);
    } finally {
      holds.delete(hold);
      logged.releasedAt = Date.now();
    }
    return logged;
  };
  const checkedOrder = () =>
    state.checkedThrough === undefined ? -1 : order.get(state.checkedThrough)!;

  /** The person's appWrites, each with its place (`appAnchors`); `ran` counts those that ran. */
  const anchors = appAnchors(scenario);
  const appWrites = (scenario.app ?? []).map((write) => ({
    write,
    place: anchors.indexOf(write.after),
  }));
  /** `reach`: the furthest place a request reached past its results hold. */
  const app = { ran: 0, running: false, reach: -1 };
  /**
   * Whether write `index`'s place is reached: Helm checked its call or a later one, or a request
   * reached past it (its turn's prompt or a later result). So a write after a call the replay
   * never serves (dropped, unreplayable) runs once a later request comes.
   */
  const due = (index: number): boolean =>
    appWrites[index]!.place <=
    Math.max(
      app.reach,
      state.checkedThrough === undefined ? -1 : anchors.indexOf(state.checkedThrough),
    );
  /** Runs the next due write, one at a time and in order, until one is not due or the replay stops. */
  const pumpApp = (): void => {
    if (app.running || closed || state.stopped || app.ran >= appWrites.length || !due(app.ran))
      return;
    app.running = true;
    const { write } = appWrites[app.ran]!;
    const outcome: Promise<ReplayAppOutcome> =
      appInvoke === undefined
        ? Promise.resolve({ refused: "no-application" })
        : appInvoke(write).catch((error: unknown) => ({
            refused: error instanceof Error ? error.message.slice(0, 200) : String(error),
          }));
    void outcome.then((answered) => {
      const differs =
        "refused" in answered || answered.terminalKind !== write.recorded.terminalKind;
      record({
        app: write.meaning,
        after: write.after,
        invocationId: write.invocationId,
        at: Date.now(),
        recorded: write.recorded,
        outcome: answered,
        ...(differs ? { divergence: true as const } : {}),
      } satisfies ReplayLogAppRow);
      if (differs) {
        log(
          `replay: app ${write.meaning} (after ${write.after}) ${"refused" in answered ? `was refused: ${answered.refused}` : `ended ${answered.terminalKind} where the recording ended ${write.recorded.terminalKind}`}`,
        );
        if (onDivergence === "stop") state.stopped = true;
      }
      app.ran += 1;
      app.running = false;
      wake();
      pumpApp();
    });
  };
  /**
   * The first write a request placed at `row` (its newest carried result `carried`) must wait for:
   * one whose place is `start`, `t<N>` of the request's turn or earlier, or a call at or before
   * `carried`. Undefined when every such write ran.
   */
  const reachOf = (row: ReplayRequestRow, carried: string | undefined): number =>
    Math.max(
      anchors.indexOf(`t${String(row.turn ?? 0)}`),
      carried === undefined ? -1 : anchors.indexOf(carried),
    );
  const owedWrite = (row: ReplayRequestRow, carried: string | undefined): number | undefined =>
    app.ran < appWrites.length && appWrites[app.ran]!.place <= reachOf(row, carried)
      ? app.ran
      : undefined;
  /** Whether the request of `row` comes after the `until` call returned. */
  const pastUntil = (row: ReplayRequestRow): boolean => {
    if (untilPlace === undefined || row.turn === undefined || row.turn < untilPlace.turn)
      return false;
    if (row.turn > untilPlace.turn) return true;
    return row.position === undefined
      ? row.kind === "continuation"
      : row.position > untilPlace.index;
  };
  /** The newest recorded call whose result the request's input carries. */
  const newestCarried = (body: string): string | undefined => {
    let input: unknown;
    try {
      input = (JSON.parse(body) as Json | null)?.input;
    } catch {
      return undefined;
    }
    if (!Array.isArray(input)) return undefined;
    let newest: string | undefined;
    for (const item of input) {
      if (!isRecord(item) || item.type !== "function_call_output") continue;
      const id = byCallId.get(String(item.call_id));
      if (id === undefined || !recorded.has(id)) continue;
      if (newest === undefined || order.get(id)! > order.get(newest)!) newest = id;
    }
    return newest;
  };
  /**
   * One request's view of the control: the shared state, waited on under its client's signal; for
   * a request from another conversation than the replay's (`own` false), stopped.
   */
  const controlFor = (
    carried: string | undefined,
    signal: AbortSignal,
    own: boolean,
  ): ReplayControl => ({
    get speed() {
      return state.speed;
    },
    get stopped() {
      return !own || state.stopped;
    },
    async placed(row) {
      if (!own) return;
      lastOwn = row;
      if (row.kind === "stop") {
        if (pastUntil(row)) {
          state.stopped = true;
          return;
        }
        // The person stopped this turn here: Helm cancels the turn on seeing the hold, so Pi
        // aborts this request as it did in the recording. Its results are all in, so nothing
        // after them is served whether or not they differ.
        await holding({ kind: "stop", turn: row.turn ?? 0 }, () => state.stopped, signal, row);
        return;
      }
      if (onDivergence === "stop" && carried !== undefined) {
        const needed = order.get(carried)!;
        await holding(
          { kind: "results", turn: row.turn ?? 0, through: carried },
          () => state.stopped || checkedOrder() >= needed,
          signal,
          row,
        );
      }
      // The person's writes before this request's place run first (design 4.6).
      app.reach = Math.max(app.reach, reachOf(row, carried));
      pumpApp();
      const owed = owedWrite(row, carried);
      if (owed !== undefined)
        await holding(
          { kind: "app", after: appWrites[owed]!.write.after },
          () => state.stopped || owedWrite(row, carried) === undefined,
          signal,
          row,
        );
      if (pastUntil(row)) state.stopped = true;
    },
    async beforeDelta() {
      // After the close nothing waits: the stop line goes out unpaused.
      if (!state.paused || closed) return false;
      await waitFor(() => !state.paused, signal);
      // Closed while paused: the rest of this answer never goes out.
      return closed;
    },
    async callStart({ call, request }) {
      if (!holdBefore.has(call.id)) return;
      // A stop ends the hold too; the core then answers the stop line instead of the call.
      await holding(
        { kind: "call", id: call.id },
        () => state.stopped || released.has(call.id),
        signal,
        request,
      );
    },
    async argumentsDone({ call, request }) {
      const progress = previewed.get(call.id);
      if (!own || progress === undefined) return;
      // The deadline's clock runs only while playing.
      let left = answersDeadlineMs;
      let since: number | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let expired = false;
      const clock = () => {
        if (state.paused && since !== undefined) {
          clearTimeout(timer);
          left -= Date.now() - since;
          since = undefined;
        } else if (!state.paused && since === undefined) {
          since = Date.now();
          timer = setTimeout(
            () => {
              expired = true;
              wake();
            },
            Math.max(0, left),
          );
        }
      };
      clock();
      pauseWatchers.add(clock);
      let logged: ReplayLoggedHold | undefined;
      try {
        logged = await holding(
          { kind: "answers", id: call.id },
          () => state.stopped || previewAnswered(progress) || expired,
          signal,
          request,
        );
      } finally {
        pauseWatchers.delete(clock);
        clearTimeout(timer);
      }
      if (logged !== undefined && expired && !previewAnswered(progress) && !state.stopped) {
        logged.expired = true;
        log(
          `replay: ${call.id}'s preview questions were not answered within ${String(answersDeadlineMs)} ms of play; its save goes on`,
        );
      }
      // A stop before the hold or during it: the save never finishes, so Pi never runs it.
      return logged !== undefined || state.stopped;
    },
  });

  let writes: Promise<void> = mkdir(dirname(logPath), { recursive: true }).then(() => undefined);
  const record = (row: ReplayLogRow | ReplayLogHoldRow | ReplayLogAppRow) => {
    writes = writes
      .then(() => appendFile(logPath, `${JSON.stringify(row)}\n`))
      .catch((error: unknown) => {
        log(
          `replay: the replay log ${logPath} was not written: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  };

  const turnViews: readonly ReplayTurnViewV1[] = scenario.turns.map((turn) => ({
    kind: turn.kind ?? "prompt",
    ...(turn.stopped === true ? { stopped: true as const } : {}),
  }));
  const prompts = scenario.turns
    .filter((turn) => turn.kind !== "continuation")
    .map((turn) => turn.prompt);
  const view = (): ReplayViewV1 => ({
    revision: 4,
    loadId,
    prompts,
    turns: turnViews,
    calls,
    model: scenario.source?.model ?? null,
    name: scenario.replay?.title ?? scenario.source?.name ?? null,
    onDivergence,
    holdBefore: [...holdBefore],
    state: {
      speed: state.speed,
      paused: state.paused,
      stopped: state.stopped,
      checkedThrough: state.checkedThrough ?? null,
      held: [...holds],
      conversation: state.conversation ?? null,
    },
  });

  const encoder = new TextEncoder();
  return Object.freeze({
    async respond(request: Request): Promise<Response> {
      // A request naming no conversation is foreign and binds nothing.
      const conversation = request.headers.get(CONVERSATION_HEADER);
      if (conversation !== null) state.conversation ??= conversation;
      const own = conversation !== null && state.conversation === conversation;
      const body = await request.text();
      const gone = new AbortController();
      if (request.signal.aborted) gone.abort();
      else request.signal.addEventListener("abort", () => gone.abort(), { once: true });
      let stream!: ReadableStreamDefaultController<Uint8Array>;
      let open = true;
      let wroteAt = Date.now();
      const write = (text: string) => {
        if (!open) return;
        stream.enqueue(encoder.encode(text));
        wroteAt = Date.now();
      };
      // A held answer sends no event: a comment line keeps its body alive.
      const keepalive = setInterval(() => {
        if (Date.now() - wroteAt >= keepaliveMs) write(": keepalive\n\n");
      }, keepaliveMs);
      const end = () => {
        open = false;
        clearInterval(keepalive);
      };
      const readable = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller;
        },
        cancel() {
          end();
          gone.abort();
        },
      });
      let completed = false;
      void responder
        .answer(
          body,
          (event) => {
            completed = event.type === "response.completed";
            write(`data: ${JSON.stringify(event)}\n\n`);
          },
          controlFor(newestCarried(body), gone.signal, own),
          rows,
          gone.signal,
        )
        .then(
          (row) => {
            // A foreign request's stop line is not the replay's stop: its row names the
            // conversation instead of `stopped`.
            if (!own) {
              delete row.stopped;
              (row.mismatch ??= []).push(
                `conversation ${conversation === null ? "(none)" : JSON.stringify(conversation)} where the replay plays in ${JSON.stringify(state.conversation ?? null)}`,
              );
            }
            if (completed) write("data: [DONE]\n\n");
            if (open) stream.close();
            end();
            record(row);
          },
          (error: unknown) => {
            if (open) stream.error(error);
            end();
          },
        );
      return new Response(readable, {
        status: 200,
        headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
      });
    },
    view,
    result(input: unknown) {
      const { conversation, callId, tool } = isRecord(input) ? input : {};
      if (closed) return { fault: "the replay was closed" };
      if (state.conversation === undefined || conversation !== state.conversation)
        return { fault: "the replay plays in another conversation" };
      // Pi names a call `<callId>|<itemId>`.
      const issued = String(callId).split("|")[0]!;
      if (
        !rows.some((row) =>
          row.calls?.some(
            (served) => served.callId === issued && served.argumentsDoneAt !== undefined,
          ),
        )
      )
        return { fault: `the replay has not served ${String(callId)}` };
      const call = scripted.get(issued);
      // A row call that recorded no ids (a refused one, a hand-written scenario), or an act that
      // recorded no step results, runs as the tool runs.
      if ((tool === ROWS_TOOL || tool === ACT_TOOL) && call?.tool === tool)
        return { result: call.result ?? null };
      return call?.result === undefined || call.tool !== tool
        ? { fault: `the replay holds no recorded ${String(tool)} result for ${String(callId)}` }
        : { result: call.result };
    },
    command(input: unknown): ReplayViewV1 {
      if (closed) throw new ReplayClosedError("the replay was closed");
      if (!isRecord(input)) throw new ReplayCommandError("a replay command must be an object");
      if (!isText(input.loadId)) throw new ReplayCommandError("loadId must name the replay's load");
      if (input.loadId !== loadId) throw new ReplayClosedError("the command names another replay");
      const { speed, paused, stop, release, checkedThrough, uncheck, asked, answered } = input;
      for (const key of Object.keys(input))
        if (
          ![
            "loadId",
            "speed",
            "paused",
            "stop",
            "release",
            "checkedThrough",
            "uncheck",
            "asked",
            "answered",
          ].includes(key)
        )
          throw new ReplayCommandError(`${key} is not a replay command field`);
      if (speed !== undefined && !(OPTION_CHECKS.speed!(speed) && (speed as number) <= MAX_SPEED))
        throw new ReplayCommandError(`speed must be a number above 0, at most ${MAX_SPEED}`);
      if (paused !== undefined && typeof paused !== "boolean")
        throw new ReplayCommandError("paused must be true or false");
      if (stop !== undefined && stop !== true) throw new ReplayCommandError("stop must be true");
      if (release !== undefined && !(isText(release) && holdBefore.has(release)))
        throw new ReplayCommandError("release must name a holdBefore call");
      if (checkedThrough !== undefined && !(isText(checkedThrough) && order.has(checkedThrough)))
        throw new ReplayCommandError("checkedThrough must name a call of the scenario");
      if (uncheck !== undefined && !(isText(uncheck) && order.has(uncheck)))
        throw new ReplayCommandError("uncheck must name a call of the scenario");
      const askedQuestion = asked === undefined ? undefined : previewQuestion(asked, "asked");
      const answeredQuestion =
        answered === undefined ? undefined : previewQuestion(answered, "answered");
      if (speed !== undefined) state.speed = speed as number;
      if (paused !== undefined && paused !== state.paused) {
        state.paused = paused;
        for (const watcher of [...pauseWatchers]) watcher();
      }
      if (stop === true) state.stopped = true;
      if (release !== undefined) released.add(release);
      if (askedQuestion !== undefined) {
        const progress = previewed.get(askedQuestion.call)!;
        if (!progress.answered.has(askedQuestion.question))
          progress.open.add(askedQuestion.question);
      }
      if (answeredQuestion !== undefined) {
        const progress = previewed.get(answeredQuestion.call)!;
        progress.open.delete(answeredQuestion.question);
        progress.answered.add(answeredQuestion.question);
        for (const id of answeredQuestion.choices ?? []) progress.choices.delete(id);
        for (const id of answeredQuestion.renames ?? []) progress.renames.delete(id);
        if (answeredQuestion.consent === true) progress.consentOwed = false;
      }
      // Helm compares in order: an earlier id than the one acknowledged changes nothing.
      if (checkedThrough !== undefined && order.get(checkedThrough)! > checkedOrder())
        state.checkedThrough = checkedThrough;
      // A turn played again (D27, Helm's rewind of a cut-off turn): its calls are checked anew, so
      // the acknowledgement goes back to the call before `uncheck`. It releases nothing.
      if (uncheck !== undefined && checkedOrder() >= order.get(uncheck)!)
        state.checkedThrough = calls[order.get(uncheck)! - 1]?.id;
      wake();
      pumpApp();
      return view();
    },
    continuation(conversation: string, settled: ReplaySettled | null, refused?: string) {
      const row = lastOwn;
      if (
        closed ||
        state.stopped ||
        conversation !== state.conversation ||
        row?.turn === undefined ||
        row === continuedFrom
      )
        return undefined;
      const next = scenario.turns[row.turn];
      if (next?.kind !== "continuation") return undefined;
      continuedFrom = row;
      const last = responder.plan.turns[row.turn - 1]?.messages.at(-1);
      const turn = String(row.turn + 1);
      const stop = (why: string) => {
        if (closed || state.stopped) return;
        log(`replay: ${why}; the replay stops`);
        state.stopped = true;
        wake();
      };
      const ended =
        row.kind === "scripted" &&
        row.message === last?.index &&
        row.stopped !== true &&
        (row.aborted !== true || settled === "guarded") &&
        row.error === undefined;
      // A guard's stop is followed by its `stopped-call` continuation, and only that by one.
      const kindAgrees = (settled === "guarded") === (next.details?.kind === "stopped-call");
      if (settled !== null && ended && !kindAgrees) {
        stop(
          settled === "guarded"
            ? `an argument guard stopped turn ${String(row.turn)}, which the recording did not (its continuation, turn ${turn}, is ${String(next.details?.kind)})`
            : `turn ${String(row.turn)} ended without the argument guard's stop its recorded continuation (turn ${turn}, stopped-call) follows`,
        );
        return undefined;
      }
      if (settled !== null && ended && refused !== undefined) {
        stop(`turn ${String(row.turn)}'s continuation (turn ${turn}) cannot start: ${refused}`);
        return undefined;
      }
      if (settled !== null && ended) {
        // Its place in the chain after the person's message: the continuation turns up to it.
        let total = 1;
        while (scenario.turns[row.turn - total]?.kind === "continuation") total += 1;
        return {
          content: next.prompt,
          // `checkScenario` admits a continuation turn only with its details.
          details: next.details!,
          total,
          notStarted: (why: string) =>
            stop(
              `the continuation of turn ${String(row.turn)} (turn ${turn}) did not start: ${why}`,
            ),
        };
      }
      stop(
        `turn ${String(row.turn)} did not end as recorded, so its continuation (turn ${turn}) is not sent`,
      );
      return undefined;
    },
    flushed: () => writes,
    close() {
      closed = true;
      state.stopped = true;
      wake();
    },
  });
}

/** A replay file as read: its replay, or why it cannot be served. */
export type OpenedReplay = { readonly replay: ProjectReplay } | { readonly fault: string };

/** The replay file's text, opened: its replay, or the fault (not JSON, or not admitted). */
function openedReplay(
  root: string,
  text: string,
  log?: (line: string) => void,
  appInvoke?: ReplayAppInvoke,
): OpenedReplay {
  try {
    return {
      replay: createProjectReplay(
        checkReplayFile(JSON.parse(text)),
        join(root, REPLAY_LOG_PATH),
        log,
        undefined,
        undefined,
        appInvoke,
      ),
    };
  } catch (error) {
    return {
      fault: `${REPLAY_FILE_PATH}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * The project's replay file, read once: undefined when there is none, else its replay or the fault
 * that refuses it (unreadable, not JSON, or not a replay file `checkReplayFile` admits).
 */
export async function openProjectReplay(
  root: string,
  log?: (line: string) => void,
  appInvoke?: ReplayAppInvoke,
): Promise<OpenedReplay | undefined> {
  let text: string;
  try {
    text = await readFile(join(root, REPLAY_FILE_PATH), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    return { fault: `${REPLAY_FILE_PATH} could not be read: ${String(error)}` };
  }
  return openedReplay(root, text, log, appInvoke);
}

/**
 * The replay a service serves now. Every reader (the control route, the bridge's replay route,
 * the native listener, the model list) asks it per request. Example: a karstbox start without a
 * file serves none (the control route's read is 204, Pi's request `no-replay`); after
 * `load(file)` the next request is answered from that file's replay.
 */
export interface ProjectReplaySlot {
  /** The replay served, or undefined: no file, or its fault. */
  current(): ProjectReplay | undefined;
  /** The file as last opened or loaded, as `openProjectReplay` reports it; undefined, none. */
  opened(): OpenedReplay | undefined;
  /**
   * Writes `file` as the replay file (whole: a temporary file renamed over it) and serves it in
   * place of the replay before, which it closes (`ProjectReplay.close`): a new replay, unbound,
   * unchecked and not stopped. A file `checkReplayFile` refuses is served as that fault, as a
   * start would read it. A failed write rejects and changes nothing served. Loads apply one at a
   * time, in call order, so the file and the replay served end on the last.
   */
  load(file: ReplayFile): Promise<OpenedReplay>;
  /** Closes the served replay (`ProjectReplay.close`). */
  close(): void;
}

/** The slot of project `root`, holding what the start read (`openProjectReplay`). */
export function createProjectReplaySlot(
  root: string,
  opened: OpenedReplay | undefined,
  log?: (line: string) => void,
  appInvoke?: ReplayAppInvoke,
): ProjectReplaySlot {
  let held = opened;
  const current = () => (held !== undefined && "replay" in held ? held.replay : undefined);
  const path = join(root, REPLAY_FILE_PATH);
  const loadNow = async (file: ReplayFile): Promise<OpenedReplay> => {
    const text = JSON.stringify(file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(`${path}.tmp`, text);
    await rename(`${path}.tmp`, path);
    const before = current();
    held = openedReplay(root, text, log, appInvoke);
    before?.close();
    return held;
  };
  /** The loads so far, settled: each waits for the one before. */
  let loads: Promise<unknown> = Promise.resolve();
  return Object.freeze({
    current,
    opened: () => held,
    load(file: ReplayFile): Promise<OpenedReplay> {
      const loaded = loads.then(() => loadNow(file));
      loads = loaded.catch(() => undefined);
      return loaded;
    },
    close: () => current()?.close(),
  });
}

const NO_STORE = { "cache-control": "private, no-store" } as const;

/** A `load` command as the route checked it: a file `checkReplayFile` admits. */
export interface ReplayLoadRequest {
  readonly file: ReplayFile;
  readonly confirmed: boolean;
}

/** The in-place load behind a `load` command (`replay-load.ts`); it answers, never throws a step's fault. */
export type ProjectReplayLoad = (request: ReplayLoadRequest) => Promise<ReplayLoadReplyV1>;

/** `{load: {file, confirmed}}` and nothing else, checked; throws `ReplayCommandError` naming its fault. */
function loadRequest(value: Json): ReplayLoadRequest {
  if (Object.keys(value).length !== 1)
    throw new ReplayCommandError("a load carries no other field");
  const { load } = value;
  if (!isRecord(load)) throw new ReplayCommandError("load must be an object");
  for (const key of Object.keys(load))
    if (key !== "file" && key !== "confirmed")
      throw new ReplayCommandError(`load.${key} is not a load field`);
  if (typeof load.confirmed !== "boolean")
    throw new ReplayCommandError("load.confirmed must be true or false");
  try {
    return { file: checkReplayFile(load.file), confirmed: load.confirmed };
  } catch (error) {
    throw new ReplayCommandError(
      `load.file: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const LOAD_STATUS = { loaded: 200, refused: 409, failed: 500 } as const;

/**
 * `PROJECT_REPLAY_PATH` past the gate (with auth enabled, an author) for a registered client:
 * `GET` answers the view of `replay`; `POST` with a JSON control command (at most 4 KiB) applies
 * it to `replay` and answers the view, or 404 while none is served; `POST` `{load: {file,
 * confirmed}}` (at most `LOAD_MAX_BYTES`) runs `load` whether or not a replay is served and
 * answers its reply (200 `loaded`, 409 `refused`, 500 `failed`), or 404 where there is no load.
 */
export async function handleProjectReplay(
  request: Request,
  replay: ProjectReplay | undefined,
  load?: ProjectReplayLoad,
): Promise<Response> {
  const answer = (view: ReplayViewV1) =>
    new Response(JSON.stringify(view), {
      status: 200,
      headers: { "content-type": "application/json", ...NO_STORE },
    });
  const unavailable = () =>
    new Response("project-replay-unavailable", { status: 404, headers: NO_STORE });
  if (request.method === "GET")
    return replay === undefined
      ? new Response(null, { status: 204, headers: NO_STORE })
      : answer(replay.view());
  if (request.method !== "POST")
    return new Response("project-method-refused", { status: 405, headers: NO_STORE });
  if (request.headers.get("content-type")?.split(";", 1)[0] !== "application/json")
    return new Response("project-replay-refused", { status: 415, headers: NO_STORE });
  const bytes = new Uint8Array(await request.arrayBuffer());
  const tooLarge = () => new Response("project-replay-refused", { status: 413, headers: NO_STORE });
  if (bytes.byteLength > LOAD_MAX_BYTES) return tooLarge();
  try {
    const input: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (isRecord(input) && Object.hasOwn(input, "load")) {
      const checked = loadRequest(input);
      if (load === undefined) return unavailable();
      const reply = await load(checked);
      return new Response(JSON.stringify(reply), {
        status: LOAD_STATUS[reply.outcome],
        headers: { "content-type": "application/json", ...NO_STORE },
      });
    }
    if (bytes.byteLength > COMMAND_MAX_BYTES) return tooLarge();
    if (replay === undefined) return unavailable();
    return answer(replay.command(input));
  } catch (error) {
    // A load replaced the replay while the command was read, or the command names another one:
    // it applies to no replay.
    if (error instanceof ReplayClosedError)
      return new Response("project-replay-closed", { status: 409, headers: NO_STORE });
    if (!(error instanceof ReplayCommandError || error instanceof SyntaxError)) throw error;
    return new Response(`project-replay-invalid: ${error.message}`, {
      status: 400,
      headers: NO_STORE,
    });
  }
}
