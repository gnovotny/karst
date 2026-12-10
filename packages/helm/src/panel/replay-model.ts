// Replay mode's decisions, pure over the control route's view (`ReplayViewV1`, `@karst/chat/replay`)
// and the open conversation's state; `replay-mode.ts` runs them. A conversation is on the replay
// while its model is `karst-replay/replay`. Each prompt the composer sends is a prompt turn, so the
// next prompt is the one after the conversation's user messages; the service sends the scenario's
// continuation turns itself, as custom messages, and the composer offers the next prompt once the
// sent turn's continuations have settled (`continuationsLeft`). A turn the person stopped is
// stopped again: the view's `stop` hold names it, and Helm cancels the turn.
//
// Divergence (D4, D22): each finished result is compared with its call's `recorded`. Helm posts
// `checkedThrough`, the last call of the checked run, so the core lets the request that carries those
// results go; under `onDivergence: "stop"` the first difference posts `stop` instead. Example: turn
// 1's message calls `t1.s1` and `t1.s2`; `t1.s2` finishes first. Nothing is posted yet, since
// `checkedThrough: "t1.s2"` would also release `t1.s1`'s unread result. Once `t1.s1` finishes and
// agrees, Helm posts `checkedThrough: "t1.s2"`; had it differed, `stop`. An answered
// `ask_questions` result also differs when its answers are not the recorded ones (`answers`). A
// difference that only describes the person's tab or navigation (`rendered`, how a page run ended)
// agrees: its row notes it (`replayNote`).
import {
  callDifferences,
  KARST_REPLAY_MODEL_ID,
  KARST_REPLAY_PROVIDER_ID,
  outcomeOf,
  REPLAY_STOPPED_ERROR_CODE,
  REPLAY_STOPPED_TEXT,
  replayNote,
  type ReplayCallViewV1,
  type ReplayControlCommandV1,
  type ReplayDifference,
  type ReplayNotePart,
  type ReplayOutcome,
  type ReplayViewV1,
} from "@karst/chat/replay";
import type { HeldModel } from "@karst/chat/held-model";
import { thinkingLevel } from "@karst/chat/held-model";
import type { SettingsLaunchV1 } from "@karst/chat/settings-protocol";
import {
  HELM_CONTINUATION_CUSTOM_TYPE,
  HELM_KARST_RETRY_CUSTOM_TYPE,
  HELM_RETRY_CUSTOM_TYPE,
  HELM_TURN_END_CUSTOM_TYPE,
  type HelmQuestion,
  type HelmSessionRowV1,
} from "@karst/chat/protocol";
import type { HelmMessage, HelmModel, HelmState, HelmToolCall } from "@karst/chat/state";

/**
 * `state` without the first assistant message that holds only the stop line: the one that ended
 * the replay, which Helm's stop notice says instead. A later one (a message sent after the stop)
 * stays. The same object when there is none.
 */
export function withoutReplayStopLine(state: HelmState): HelmState {
  const index = state.messages.findIndex(
    (message) =>
      message.role === "assistant" &&
      message.parts.length > 0 &&
      message.parts.every((part) => part.kind === "text" && part.text === REPLAY_STOPPED_TEXT),
  );
  if (index === -1) return state;
  return { ...state, messages: state.messages.filter((_, at) => at !== index) };
}

/** The speeds the composer offers (D10); the route starts at 2. */
export const REPLAY_SPEEDS = [1, 2, 4] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

/** How long Autoplay waits after a turn settles before it sends the next prompt, at 1x. */
export const AUTOPLAY_PAUSE_MS = 1_200;
/**
 * How long a settled turn's final text still paints: the chat shows a final part's remainder
 * within 432 ms (`paced-text.ts`, `PACE_LAG_MS + PACE_STEP_MS`). The composer offers the next
 * prompt after it.
 */
export const PAINT_SETTLE_MS = 450;
export const autoplayWaitMs = (speed: number): number => AUTOPLAY_PAUSE_MS / speed;
/** How often the view is read while a turn the person stopped runs, until its stop hold shows. */
export const STOP_POLL_MS = 300;

/** A failed route call or chat start retries after this wait: 0.5 s, doubling, at most 8 s. */
export const replayRetryMs = (misses: number): number =>
  Math.min(500 * 2 ** Math.max(misses - 1, 0), 8_000);
/** Consecutive misses after which the notice shows; the retries go on. */
export const REPLAY_TROUBLE_AFTER = 3;
export const REPLAY_TROUBLE_NOTICE = "The replay is not answering; retrying.";

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** Whether `model` is the replay provider's one model. */
export function isReplayModel(
  model: { readonly provider: string; readonly id: string } | null | undefined,
): boolean {
  return model?.provider === KARST_REPLAY_PROVIDER_ID && model.id === KARST_REPLAY_MODEL_ID;
}

/**
 * The conversation's model: Pi's, else the last assistant message's (a stored chat shown before its
 * Pi started); null when neither is known.
 */
export function conversationModel(
  model: HelmModel | null,
  messages: readonly HelmMessage[],
): { readonly provider: string; readonly id: string } | null {
  if (model !== null) return model;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "assistant") return { provider: message.provider, id: message.model };
  }
  return null;
}

/**
 * The prompts sent so far: the conversation's user messages. Karst's automatic continuations are
 * custom messages, so they do not count.
 */
export function promptsSent(messages: readonly HelmMessage[]): number {
  return messages.filter((message) => message.role === "user").length;
}

/** The 0-based scenario turn of the `prompt`-th prompt turn (1-based), or -1. */
export function promptTurnIndex(view: Pick<ReplayViewV1, "turns">, prompt: number): number {
  let seen = 0;
  return view.turns.findIndex((turn) => turn.kind === "prompt" && ++seen === prompt);
}

/** The messages after the last user message: the run of the last prompt, its continuations' too. */
function sinceLastPrompt(messages: readonly HelmMessage[]): readonly HelmMessage[] {
  let at = messages.length - 1;
  while (at >= 0 && messages[at]!.role !== "user") at -= 1;
  return messages.slice(at + 1);
}

const continuationsIn = (run: readonly HelmMessage[]): number =>
  run.filter((message) => isRecord(message, HELM_CONTINUATION_CUSTOM_TYPE)).length;

/**
 * The 1-based scenario turn the conversation is in: its last prompt's turn plus the automatic
 * continuations since; null before the first prompt or past the scenario's prompts.
 */
export function currentTurn(
  view: Pick<ReplayViewV1, "turns">,
  messages: readonly HelmMessage[],
): number | null {
  const at = promptTurnIndex(view, promptsSent(messages));
  return at === -1 ? null : at + 1 + continuationsIn(sinceLastPrompt(messages));
}

/**
 * How many of the last prompt turn's scripted continuation turns (the `continuation` turns that
 * follow it in the scenario) the service has still to send: none once the run ended `aborted` or
 * in an `error`, after which none follows. Example: turns `prompt, continuation, continuation`
 * with prompt 1 sent and one `karst-continuation` message since: 1.
 */
export function continuationsLeft(
  view: Pick<ReplayViewV1, "turns">,
  messages: readonly HelmMessage[],
): number {
  const at = promptTurnIndex(view, promptsSent(messages));
  if (at === -1) return 0;
  let expected = 0;
  while (view.turns[at + 1 + expected]?.kind === "continuation") expected += 1;
  if (expected === 0) return 0;
  const run = sinceLastPrompt(messages);
  const reply = [...run].reverse().find((message) => message.role === "assistant");
  if (
    reply?.role === "assistant" &&
    (reply.stopReason === "aborted" || reply.stopReason === "error")
  )
    return 0;
  return Math.max(expected - continuationsIn(run), 0);
}

/** The scenario turn a `stop` hold names (its request waits for Helm's cancel), or null. */
export function heldStop(view: Pick<ReplayViewV1, "state">): number | null {
  for (const hold of view.state.held) if (hold.kind === "stop") return hold.turn;
  return null;
}

/**
 * Whether Helm reads the view again until the stop hold shows: the running turn of the
 * conversation the replay plays in is one the person stopped, and no stop hold shows yet. The hold
 * comes with Pi's next request, which no Helm post answers.
 */
export function stopDue(
  view: Pick<ReplayViewV1, "turns" | "state">,
  messages: readonly HelmMessage[],
  running: boolean,
): boolean {
  if (!running || heldStop(view) !== null) return false;
  const turn = currentTurn(view, messages);
  return turn !== null && view.turns[turn - 1]?.stopped === true;
}

/** The issued call id `call_t<T>_m<M>_c<C>` without Pi's `|<item id>` tail. */
export function issuedCallId(toolCallId: string): string {
  const bar = toolCallId.indexOf("|");
  return bar === -1 ? toolCallId : toolCallId.slice(0, bar);
}

/**
 * A finished call's result in the fields a replay compares, read as the recording read it
 * (`tools/replay/finished-run.mjs`): the MCP result's `structuredContent` under `details.result`,
 * else `details`; an `error` status is `isError`.
 */
export function resultOutcome(part: Pick<HelmToolCall, "status" | "result">): ReplayOutcome {
  return outcomeOf({ isError: part.status === "error", structuredContent: structuredOf(part) });
}
const structuredOf = (part: Pick<HelmToolCall, "result">): unknown => {
  const details = record(part.result)?.details;
  return record(record(details)?.result)?.structuredContent ?? details;
};

/** A scenario call's finished result, where it differs from its `recorded`, and its note. */
export interface ReplayResult {
  readonly call: ReplayCallViewV1;
  /** The tool part's own id, `|` tail included. */
  readonly toolCallId: string;
  readonly differs: readonly ReplayDifference[];
  /** `replayNote`: what differs that only describes the person's tab or navigation. */
  readonly note?: string;
}

/** The conversation's results of the scenario's calls, read against the view. */
export interface ReplayResults {
  /**
   * The checked run: each issued call in scenario order up to the first still without a result.
   * A call never issued (dropped, unreplayable, or not served yet) is passed over.
   */
  readonly checked: readonly ReplayResult[];
  /** Every finished result that differs, in scenario order. */
  readonly differing: readonly ReplayResult[];
  /** Every finished result with a note, in scenario order: no divergence by itself. */
  readonly noted: readonly ReplayResult[];
}

const finished = (part: HelmToolCall): boolean =>
  part.status === "completed" || part.status === "error";

/**
 * The results `messages` hold for `view`'s calls. An interrupted call counts as finished, unread.
 * `previous`, an earlier result, is returned while only the last message changed and its calls
 * are the same unfinished calls (`sameCalls`): a streamed delta reads no other message. Results
 * read again that equal `previous` (`sameReplayResults`) return it too, read from `messages`: a
 * memo keeps the equal old object, and the next delta continues from it.
 */
export function replayResults(
  view: ReplayViewV1,
  messages: readonly HelmMessage[],
  previous?: ReplayResults | null,
): ReplayResults {
  const basis = previous == null ? undefined : resultBases.get(previous);
  const kept = basis?.view === view ? previous! : null;
  let results = kept;
  if (kept === null || !sameCalls(basis!.messages, messages)) {
    const read = readResults(view, messages);
    if (kept === null || !sameReplayResults(read, kept)) results = read;
  }
  resultBases.set(results!, { view, messages });
  return results!;
}

/** What each result was read from. */
const resultBases = new WeakMap<
  ReplayResults,
  { readonly view: ReplayViewV1; readonly messages: readonly HelmMessage[] }
>();

/**
 * Only the last message differs, and its calls are the same calls, in order, each the same part
 * or unfinished in both: the results are the same.
 */
function sameCalls(before: readonly HelmMessage[], after: readonly HelmMessage[]): boolean {
  const count = after.length;
  if (before.length !== count) return false;
  for (let at = 0; at < count - 1; at += 1) if (before[at] !== after[at]) return false;
  const was = before[count - 1];
  const now = after[count - 1];
  if (was === now) return true;
  if (was?.role !== "assistant" || now?.role !== "assistant") return false;
  const calls = (message: typeof was) => message.parts.filter((part) => part.kind === "tool");
  const old = calls(was);
  const next = calls(now);
  return (
    old.length === next.length &&
    next.every(
      (part, index) =>
        part === old[index] ||
        (part.toolCallId === old[index]!.toolCallId && !finished(part) && !finished(old[index]!)),
    )
  );
}

function readResults(view: ReplayViewV1, messages: readonly HelmMessage[]): ReplayResults {
  const parts = new Map<string, HelmToolCall>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.parts)
      if (part.kind === "tool") parts.set(issuedCallId(part.toolCallId), part);
  }
  const checked: ReplayResult[] = [];
  const differing: ReplayResult[] = [];
  const noted: ReplayResult[] = [];
  let open = false;
  for (const call of view.calls) {
    const part = parts.get(call.callId);
    if (part === undefined) continue;
    if (!finished(part)) {
      open = true;
      continue;
    }
    const result = resultOf(call, part);
    if (!open) checked.push(result);
    if (result.differs.length > 0) differing.push(result);
    if (result.note !== undefined) noted.push(result);
  }
  return { checked, differing, noted };
}

/**
 * Each finished part's result, read against the call it answers. The reducer freezes a finished
 * part and keeps it by identity, so a streamed delta reads none of them again.
 */
const results = new WeakMap<HelmToolCall, ReplayResult>();

function resultOf(call: ReplayCallViewV1, part: HelmToolCall): ReplayResult {
  const kept = results.get(part);
  if (kept?.call === call) return kept;
  const outcome = part.interruption === undefined ? resultOutcome(part) : undefined;
  const note = outcome === undefined ? undefined : replayNote(call.recorded, outcome);
  const result: ReplayResult = {
    call,
    toolCallId: part.toolCallId,
    differs: outcome === undefined ? [] : callDifferences(call, outcome, structuredOf(part)),
    ...(note === undefined ? {} : { note }),
  };
  results.set(part, result);
  return result;
}

/** Equal results: the same result objects in each list, so a check that read them need not run again. */
export function sameReplayResults(a: ReplayResults | null, b: ReplayResults | null): boolean {
  const same = (x: readonly ReplayResult[], y: readonly ReplayResult[]): boolean =>
    x.length === y.length && x.every((result, index) => result === y[index]);
  return a === null || b === null
    ? a === b
    : same(a.checked, b.checked) && same(a.differing, b.differing) && same(a.noted, b.noted);
}

const isRecord = (message: HelmMessage, type: string): boolean =>
  message.role === "custom" && message.customType === type;

/** How long a cut-off turn's repair waits for the rewound chat to arrive before it fails (D27). */
export const REWIND_SEEN_MS = 10_000;
/** The notice when a cut-off turn could not be played again (D27). */
export const REPLAY_INTERRUPTED_NOTICE = "The replay was interrupted. Load it again to restart.";

/**
 * The 1-based turn a new start cut short (D27), or null: the chat holds prompt N, its Pi is gone
 * and nothing sends (`idle`), the replay is not stopped, this page did not send prompt N
 * (`sentHere`, by 0-based turn index; a turn this page sent is live here), and the chat's last
 * run did not end. A run ended when Karst's `karst-turn-end` record follows the prompt (its Pi
 * extension sends one per settled run, stopped or failed too), or, without one, when the last
 * message other than a hidden record is an assistant message that ended its turn: `stop` (the stop
 * line too), `aborted` (Helm cancelled the turn at an answer stop) or an error that is the
 * replay's stop (a held save's `replay_stopped`). A reload kills Pi without a message, so these
 * mean the turn ended, also when the route, which forgets its `stopped` at a new start, no longer
 * says so. Example: a reload while turn 2 streams leaves prompt 2 and a `toolUse` message and no
 * record after prompt 2: turn 2 is cut off.
 *
 * A run starts at a user message or at a `karst-continuation` message (the service sent a scripted
 * continuation turn). The last run is read from its start. `continuation` is true when the cut-off
 * run is a continuation, or when the last run ended and a scripted continuation is still due
 * (`continuationsLeft`): the Pi that would have sent it is gone. Such a turn cannot be played
 * again (Helm sends prompts only), so the replay stops with `REPLAY_INTERRUPTED_NOTICE`.
 */
export function cutOffTurn(input: {
  readonly view: ReplayViewV1;
  readonly messages: readonly HelmMessage[];
  readonly idle: boolean;
  readonly sentHere: (turnIndex: number) => boolean;
}): { readonly turn: number; readonly continuation: boolean } | null {
  const { view, messages } = input;
  const turn = promptsSent(messages);
  if (view.state.stopped || !input.idle || turn === 0 || turn > view.prompts.length) return null;
  if (input.sentHere(turn - 1)) return null;
  let last: HelmMessage | undefined;
  let recorded = false;
  let index = messages.length - 1;
  for (; ; index -= 1) {
    const message = messages[index]!;
    if (message.role === "user" || isRecord(message, HELM_CONTINUATION_CUSTOM_TYPE)) break;
    if (isRecord(message, HELM_TURN_END_CUSTOM_TYPE)) {
      recorded = true;
      break;
    }
    if (
      last === undefined &&
      !isRecord(message, HELM_KARST_RETRY_CUSTOM_TYPE) &&
      !isRecord(message, HELM_RETRY_CUSTOM_TYPE)
    )
      last = message;
  }
  const ended =
    recorded ||
    (last?.role === "assistant" &&
      (last.stopReason === "stop" ||
        last.stopReason === "aborted" ||
        (last.stopReason === "error" &&
          (last.errorMessage?.includes(REPLAY_STOPPED_ERROR_CODE) === true ||
            last.errorMessage?.includes(REPLAY_STOPPED_TEXT) === true))));
  if (!ended) return { turn, continuation: messages[index]!.role !== "user" };
  return continuationsLeft(view, messages) > 0 ? { turn, continuation: true } : null;
}

/**
 * Where the replay plays relative to the open conversation: the route binds it to the first
 * conversation whose Pi posted to it (`state.conversation`) and answers every other one the stop
 * line. `open` until then.
 */
export function replayHome(
  view: ReplayViewV1,
  conversationId: string | null,
): "here" | "elsewhere" | "open" {
  const bound = view.state.conversation;
  return bound === null ? "open" : bound === conversationId ? "here" : "elsewhere";
}

/**
 * The chat a page with none selected opens for the replay: `create` in a project with no
 * conversation; else the conversation the replay plays in, when it is listed; else, while it plays
 * nowhere, the newest Helm chat with no session file yet, so nothing was sent in it (another tab
 * made it), which the open-chat rule then puts on the replay; never an application's or a
 * program's chat. Null otherwise: every Helm chat has messages, so the person picks one.
 *
 * Example: `pnpm spawn --replay` opens a tab, which creates chat `c1`. A second tab lists `c1`
 * with nothing selected: it selects `c1` instead of showing a new chat on the launch model.
 */
export function replayOpening(
  view: Pick<ReplayViewV1, "state">,
  rows: readonly Pick<HelmSessionRowV1, "id" | "persisted" | "created" | "owner">[],
): "create" | { readonly select: string } | null {
  if (rows.length === 0) return "create";
  const bound = view.state.conversation;
  if (bound !== null) return rows.some((row) => row.id === bound) ? { select: bound } : null;
  let newest: (typeof rows)[number] | undefined;
  for (const row of rows)
    if (
      row.owner === undefined &&
      !row.persisted &&
      (newest === undefined || (row.created ?? "") > (newest.created ?? ""))
    )
      newest = row;
  return newest === undefined ? null : { select: newest.id };
}

/**
 * Whether the open-chat rule may put `conversationId` on the replay: only a chat the catalogue
 * lists as a Helm chat. An application's or a program's row carries its `owner`, and such a chat
 * keeps its own model; a chat not listed yet waits for the list that names it.
 */
export function replayTakes(
  rows: readonly Pick<HelmSessionRowV1, "id" | "owner">[],
  conversationId: string,
): boolean {
  const row = rows.find((listed) => listed.id === conversationId);
  return row !== undefined && row.owner === undefined;
}

/**
 * Whether the page's opening of the replay is settled, so the composer's place and the dock's tabs
 * show what stays (`ReplayMode.settled`): the route answered, and either no replay was read, the
 * trouble notice shows, or the first look's opening finished (`opened`) and the open chat (if any)
 * has its first snapshot and is not an empty Helm chat still waiting for the replay model while
 * the replay plays nowhere (the probe sets it). Shown before, the dock would show Connect's replay
 * list and then swap it for the replay's chat.
 *
 * Example: a picked replay reloads the page; the dock stays hidden while Helm creates the chat,
 * reads its first snapshot and sets the replay model, then shows the replay's bar.
 */
export function replaySettled(input: {
  /** The route's first read answered: a view, none or a failure. */
  readonly answered: boolean;
  readonly view: ReplayViewV1 | null;
  /** The replay's trouble notice shows (`REPLAY_TROUBLE_NOTICE`). */
  readonly trouble: boolean;
  /** The first look ran and the chat it selects or creates is selected (or it failed). */
  readonly opened: boolean;
  readonly conversationId: string | null;
  /** The selected chat's first snapshot has not arrived. */
  readonly loading: boolean;
  readonly rows: readonly Pick<HelmSessionRowV1, "id" | "owner">[];
  readonly messages: number;
  readonly model: { readonly provider: string; readonly id: string } | null;
}): boolean {
  if (!input.answered) return false;
  if (input.view === null || input.trouble) return true;
  if (!input.opened) return false;
  const id = input.conversationId;
  if (id === null) return true;
  if (input.loading) return false;
  const owned = input.rows.find((row) => row.id === id)?.owner !== undefined;
  const waitsForModel =
    replayHome(input.view, null) === "open" &&
    !owned &&
    input.messages === 0 &&
    !isReplayModel(input.model);
  return !waitsForModel;
}

/** What Helm last posted, so a result is acted on once. */
/** A control command as Helm derives it; `post` adds the `loadId` of the view it came from. */
export type ReplayCommand = Omit<ReplayControlCommandV1, "loadId">;

export interface ReplayPosted {
  readonly through: string | null;
  readonly stopped: boolean;
}

/**
 * The control command the results call for, or null: `stop` at the first difference under
 * `onDivergence: "stop"`; else `checkedThrough` when the checked run reaches past what the view
 * and Helm's last post acknowledged. `continue` never stops, and Helm never changes it.
 */
export function replayCommand(
  view: ReplayViewV1,
  results: ReplayResults,
  posted: ReplayPosted,
): ReplayCommand | null {
  if (view.state.stopped || posted.stopped) return null;
  if (view.onDivergence === "stop" && results.differing.length > 0) return { stop: true };
  const last = results.checked.at(-1);
  if (last === undefined) return null;
  const order = (id: string | null): number =>
    id === null ? -1 : view.calls.findIndex((call) => call.id === id);
  const acknowledged = Math.max(order(view.state.checkedThrough), order(posted.through));
  return order(last.call.id) > acknowledged ? { checkedThrough: last.call.id } : null;
}

/** The notice a stop shows, naming the step. */
export function replayStopNotice(result: ReplayResult): string {
  return `Replay stopped: step ${result.call.id} (${result.call.tool}) differs from the recording.`;
}

/**
 * A differing or noted row's note, one sentence: its divergence, then its `replayNote` after `; `.
 * The kinds let the row show only the divergence in the warning colour.
 */
export function replayRowNote(result: ReplayResult): readonly ReplayNotePart[] {
  const { differs, note } = result;
  if (differs.length === 0) return note === undefined ? [] : [{ kind: "note", text: `${note}.` }];
  const divergence = `Differs from the recording: ${differs.join(", ")}`;
  return note === undefined
    ? [{ kind: "divergence", text: `${divergence}.` }]
    : [
        { kind: "divergence", text: divergence },
        { kind: "note", text: `; ${note.charAt(0).toLowerCase()}${note.slice(1)}.` },
      ];
}

/**
 * Where the conversation is in the replay. `playing` (D26): the replay composer shows in place of
 * the pointer to Connect and the composer, while prompts are left or a turn runs; `prompt` is the
 * next one (null while the last turn runs). `ended`: after the last turn, or a stop; the pointer to
 * Connect or the composer return; also a replay-model conversation the replay does not play in
 * (`replayHome` `elsewhere`). `off`: no replay, or another model's conversation.
 */
export type ReplayPhase =
  | {
      readonly kind: "playing";
      readonly prompt: string | null;
      /** The 1-based turn the next prompt starts, or the running last one. */
      readonly turn: number;
      readonly turns: number;
      /** The prompts not sent yet: 0 once the last one is, while its turn runs and settles. */
      readonly left: number;
    }
  | { readonly kind: "ended" }
  | { readonly kind: "off" };

export function replayPhase(input: {
  readonly view: ReplayViewV1 | null;
  readonly model: { readonly provider: string; readonly id: string } | null;
  readonly conversationId: string | null;
  readonly sent: number;
  readonly running: boolean;
  /** A Send's prompt is on its way: its turn is the next one. */
  readonly sending: boolean;
}): ReplayPhase {
  const { view, sent, running, sending } = input;
  if (view === null || !isReplayModel(input.model)) return { kind: "off" };
  const turns = view.prompts.length;
  if (
    view.state.stopped ||
    replayHome(view, input.conversationId) === "elsewhere" ||
    (sent >= turns && !(running || sending))
  )
    return { kind: "ended" };
  return {
    kind: "playing",
    prompt: running || sending ? null : (view.prompts[sent] ?? null),
    turn: Math.min(running && !sending ? sent : sent + 1, turns),
    turns,
    left: Math.max(turns - sent, 0),
  };
}

/**
 * Whether `question`'s form shows read-only: the replay plays in its conversation, which is open,
 * and answers it from the recording (`replay-answers.ts`).
 */
export function replayAnswersQuestion(
  view: ReplayViewV1 | null,
  phase: ReplayPhase,
  question: Pick<HelmQuestion, "sessionId">,
): boolean {
  return (
    view !== null && phase.kind === "playing" && question.sessionId === view.state.conversation
  );
}

/**
 * Whether Autoplay sends the next prompt now: on, started by Play in this page, not paused, idle,
 * with a prompt left. Autoplay is on by default, so the first prompt waits for Play.
 */
export function autoplaySends(input: {
  readonly autoplay: boolean;
  readonly started: boolean;
  readonly paused: boolean;
  readonly phase: ReplayPhase;
  readonly sending: boolean;
}): boolean {
  return (
    input.autoplay &&
    input.started &&
    !input.paused &&
    !input.sending &&
    input.phase.kind === "playing" &&
    input.phase.prompt !== null
  );
}

/**
 * The replay composer's primary button. `pause` while the replay moves on by itself: a turn runs, a
 * prompt is on its way, or Autoplay (started) sends the next one. Otherwise `play`, enabled while
 * paused (Play resumes) or while a prompt is next.
 *
 * Example: Autoplay on, not started, turn 1 next: `play`, enabled. After Play, while turn 1 runs and
 * until Autoplay sends turn 2: `pause`.
 */
export function replayPlayButton(input: {
  readonly autoplay: boolean;
  readonly started: boolean;
  readonly paused: boolean;
  readonly phase: ReplayPhase;
  readonly sending: boolean;
}): { readonly kind: "play" | "pause"; readonly enabled: boolean } {
  const { phase } = input;
  if (phase.kind !== "playing") return { kind: "play", enabled: false };
  if (input.paused) return { kind: "play", enabled: true };
  if (phase.prompt === null || input.sending || (input.autoplay && input.started))
    return { kind: "pause", enabled: true };
  return { kind: "play", enabled: true };
}

/** A speed's label: `2x`. */
export const speedLabel = (speed: number): string => `${String(speed)}x`;

/**
 * The visitor's model to hold for the conversation once the replay ended (D8): the launch model,
 * unless a login is still required or it is the replay's own. Its thinking level is the launch's,
 * else `low`.
 */
export function handoffModel(launch: SettingsLaunchV1): HeldModel | null {
  if (launch.loginRequired === true) return null;
  const { model, reasoning } = launch.launchSelection;
  const slash = model.indexOf("/");
  if (slash <= 0) return null;
  const provider = model.slice(0, slash);
  const modelId = model.slice(slash + 1);
  if (isReplayModel({ provider, id: modelId })) return null;
  return { provider, modelId, thinkingLevel: thinkingLevel(reasoning) ? reasoning : "low" };
}

/** The route's view, checked to the fields Helm reads; throws on another shape. */
export function parseReplayView(value: unknown): ReplayViewV1 {
  const view = record(value);
  const state = record(view?.state);
  const text = (item: unknown): item is string => typeof item === "string";
  if (
    view?.revision !== 4 ||
    !text(view.loadId) ||
    view.loadId === "" ||
    !Array.isArray(view.prompts) ||
    !view.prompts.every(text) ||
    !Array.isArray(view.turns) ||
    !view.turns.every((turn) => {
      const row = record(turn);
      return (
        (row?.kind === "prompt" || row?.kind === "continuation") &&
        (row.stopped === undefined || row.stopped === true)
      );
    }) ||
    !Array.isArray(view.calls) ||
    !view.calls.every((call) => {
      const row = record(call);
      return (
        row !== null &&
        text(row.id) &&
        text(row.callId) &&
        text(row.tool) &&
        typeof row.turn === "number" &&
        (row.recorded === undefined || record(row.recorded) !== null)
      );
    }) ||
    !(view.model === null || text(view.model)) ||
    !(view.name === null || text(view.name)) ||
    (view.onDivergence !== "stop" && view.onDivergence !== "continue") ||
    state === null ||
    typeof state.speed !== "number" ||
    typeof state.paused !== "boolean" ||
    typeof state.stopped !== "boolean" ||
    !(state.checkedThrough === null || text(state.checkedThrough)) ||
    !(state.conversation === null || text(state.conversation))
  )
    throw new TypeError("Invalid replay view");
  return value as ReplayViewV1;
}
