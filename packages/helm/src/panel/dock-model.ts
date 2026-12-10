// The dock's model (dock design §3.3, §4.1, R6, R27; tabbed dock T5, T11, T16, T24; setup and
// replays tabs R1-R10): what its one line says, where it shows, which tabs it has and which is in
// front, when a question expands its card and when the folded composer asks for it. Pure functions
// over the panel's binding state, the agent overlay's
// latest detail and the chrome's published layout; `dock-host.tsx` binds them, and
// `reportQuestionForms` is the one binding kept here, so a test without a DOM drives it.
//
// Example: Helm open on History, pinned 520 px wide in a 1280 px viewport, leaves 760 px: the
// dock is centred there, in the wide layout, with a 640 px tab and a 668 px card body. While the
// agent frame shows, the line is the frame's intent and Stop, whatever the conversation is doing.
import type { ActivityTurn, StopNote } from "@karst/chat/activity-model";
import { shownTurn, stopNoteText, turnActivity, turnCardText } from "@karst/chat/activity-model";
import { openClassifierQuestion } from "@karst/chat/classifier-record";
import type { HelmQuestion } from "@karst/chat/protocol";
import type { ChatCardRestReport, ChatCardRestState } from "@karst/chat/card-rest";
import { KARST_PROVIDER_ID } from "@karst/chat/karst-provider";
import type { ChatSentMessage } from "@karst/chat/composer-store";
import type { HelmState } from "@karst/chat/state";
import {
  helmShownWidth,
  type AgentOverlayDetail,
  type HelmMode,
} from "@karst/client-runtime/helm-document";
import { isPageInterruption } from "@karst/client-runtime/page-driver";
import { createEffect } from "solid-js";

import { LOADING_CHAT_LABEL } from "./conversation-rows";
import {
  dockLayout,
  dockSheetsCardWidth,
  dockSheetsColumnsCardWidth,
  dockSheetsColumnsFit,
  dockSheetsTabWidth,
} from "./dock-outline";
import type { DockAction, DockLine } from "./helm-dock";

/**
 * The dock's tabs (T4, R1), as `helm-dock.tsx` names them (`DOCK_CHAT_TAB`, `DOCK_CONNECT_TAB`,
 * `DOCK_SETTINGS_TAB`).
 */
export type DockTab = "chat" | "connect" | "settings";

/**
 * R3: the chat is empty: no message and no replay playing. A chat still loading has no message
 * yet, so it counts as empty until its first snapshot shows one. Sends not yet in the transcript do
 * not count: while a login is required no composer shows their records (`ConnectComposerPlace`),
 * and a send that lands is a message.
 */
export function dockChatEmpty(input: {
  readonly messages: number;
  readonly replaying: boolean;
}): boolean {
  return input.messages === 0 && !input.replaying;
}

/**
 * R10: a replay starts in this chat: it reads as playing now, did not before, and its transcript is
 * still empty. Chat comes forward and an open card collapses, so the folded replay composer shows
 * over the page. A reload during a replay also reads as playing only once the chat's first snapshot
 * arrives; that chat holds the earlier turns, so the dock keeps its stored state.
 */
export function dockReplayStarts(input: {
  readonly playing: boolean;
  readonly wasPlaying: boolean;
  readonly messages: number;
}): boolean {
  return input.playing && !input.wasPlaying && input.messages === 0;
}

/**
 * The dock's tabs, left to right, at most three (R1, R3, R8): Chat unless no provider runs turns
 * and the chat is empty (`dockChatEmpty`); Connect while no provider runs turns (the raw login, a
 * replay too); Quick settings always.
 *
 * Example: karstbox's first visit shows Connect and Quick settings; a replay adds Chat in front of
 * them; a sign-in leaves Chat and Quick settings.
 */
export function dockTabs(input: {
  /** No provider runs turns (`provider-login.ts`), whether or not a replay plays. */
  readonly loginRequired: boolean;
  readonly chatEmpty: boolean;
}): readonly DockTab[] {
  if (!input.loginRequired) return ["chat", "settings"];
  return input.chatEmpty ? ["connect", "settings"] : ["chat", "connect", "settings"];
}

/**
 * The home tab of the tabs `ids`: Chat while it shows, else the first. The collapsed and the
 * minimized dock show it in front, and a collapse selects it.
 */
export function dockHomeTab(ids: readonly string[]): string | undefined {
  return ids.includes("chat") ? "chat" : ids[0];
}

/**
 * The tab in front: the selected one while the card is open and `ids` holds it, else the home tab
 * (`dockHomeTab`). A selection whose tab went keeps its place, so the tab comes forward again if it
 * returns while the card is open.
 */
export function dockFrontTab(
  ids: readonly string[],
  selected: string | undefined,
  expanded: boolean,
): string | undefined {
  return expanded && selected !== undefined && ids.includes(selected) ? selected : dockHomeTab(ids);
}

/** How long a load keeps the line blank before it says "Loading chat…". */
export const DOCK_LOADING_QUIET_MS = 500;

/** What the line reads besides the conversation: whether its first snapshot is still on its way. */
export interface DockLineView {
  readonly loading: boolean;
  /**
   * The load is in its first moments (`DOCK_LOADING_QUIET_MS`): the line is blank rather than
   * "Loading chat…", so a fast load goes straight to its real line.
   */
  readonly quiet?: boolean;
  /** The waiting question's key (`dockWaitingKey`), read once per change by the line and R6. */
  readonly waiting: string | null;
  /** No provider can run a turn (`provider-login.ts`). */
  readonly loginRequired?: boolean;
  /** A provider's label for a provider error's sentence; null shows its id. */
  readonly providerLabel?: (provider: string) => string | null;
  /**
   * The collapsed pane shows the running turn's card (`dockPaneRole`), which has the turn's Stop,
   * so the live step's line offers none. The frame's Stop stops something else and stays.
   */
  readonly cardPane?: boolean;
  /** A replay plays in this chat (`replay-mode.ts`), with its name: the line before its first turn. */
  readonly replay?: { readonly name: string | null } | null;
  /**
   * The chat offers Retry (`ChatRetry.reply`, the press's own read): a failed turn's line shows it,
   * and hides it while a sent Retry waits for its record.
   */
  readonly retryable?: boolean;
}

/**
 * The key a question that waits for the author goes by: an open question's tool call id (a
 * choices, program, preview or row-hold question), else the open classifier question's turn id.
 * Null while nothing waits.
 */
export function dockWaitingKey(state: HelmState): string | null {
  const question = state.openQuestions[0];
  if (question !== undefined) return question.toolCallId;
  return openClassifierQuestion(state.messages, state.classifierWaiting)?.turnId ?? null;
}

/** A waiting question's first line, when it has one to read. */
function questionLine(question: HelmQuestion | undefined, state: HelmState): string | null {
  if (question?.kind === "choices") return firstLine(question.questions[0]?.question ?? "");
  if (question !== undefined) return null;
  const record = openClassifierQuestion(state.messages, state.classifierWaiting);
  return record === undefined ? null : firstLine(record.pending.question);
}

const firstLine = (text: string): string | null => text.trim().split("\n")[0]?.trim() || null;

/** The turn's stop note when it failed or was stopped: the last stop entry of a warning or stopped turn. */
function failedNote(turn: ActivityTurn): StopNote | undefined {
  if (turn.live || (turn.icon !== "warning" && turn.icon !== "stopped")) return undefined;
  for (let index = turn.entries.length - 1; index >= 0; index -= 1) {
    const entry = turn.entries[index]!;
    if (entry.kind === "stop") return entry.note;
  }
  return undefined;
}

/** The provider whose refused login ended `turn` (T5), the provider `karst` included. */
function refusedLogin(turn: ActivityTurn | undefined): string | null {
  const note = turn === undefined ? undefined : failedNote(turn);
  return note !== undefined && "error" in note && note.error === "login" ? note.provider : null;
}

/**
 * The provider whose refused login ended `turn` (T5): its Sign in signs in there. Null otherwise,
 * and for `karst`, whose keys the Karst keys block replaces (`dockKarstKeyRefused`).
 */
export function dockSignInProvider(turn: ActivityTurn | undefined): string | null {
  const provider = refusedLogin(turn);
  return provider === KARST_PROVIDER_ID ? null : provider;
}

/** OpenRouter refused the Karst key that ran `turn`: the dock offers the Karst keys. */
export function dockKarstKeyRefused(turn: ActivityTurn | undefined): boolean {
  return refusedLogin(turn) === KARST_PROVIDER_ID;
}

/** A running turn's line offers Stop, unless the pane's card does (`DockLineView.cardPane`). */
const TURN_STOP: readonly DockAction[] = ["stop"];

/** The turn the line speaks for: the last one the transcript shows (`shownTurn`). */
export function dockLastTurn(turns: readonly ActivityTurn[]): ActivityTurn | undefined {
  for (let index = turns.length - 1; index >= 0; index -= 1)
    if (shownTurn(turns[index]!)) return turns[index];
  return undefined;
}

/**
 * The tab's line (design §4.1), first match wins: the frame's intent and Stop; the follower's
 * text and Stay here (and Show page while the overlay panel is open); "No model provider
 * connected" while a login is required; "Needs your answer" while a question waits; the live step and Stop while a turn runs; a failed or stopped turn's stop note
 * (Sign in when its provider refused the login, Retry while the chat offers one, `retryable`, or
 * Continue on a stopped turn); the last
 * turn's card title; before the first turn "Replay" and its name while a replay plays, else "Idle",
 * or, while the conversation loads, "Loading chat…". `turn`
 * is the conversation's last turn. Queued messages count on every line.
 */
export function dockLine(
  turn: ActivityTurn | undefined,
  state: HelmState,
  overlay: AgentOverlayDetail,
  view: DockLineView,
): DockLine {
  const { steering, followUp, host } = state.queue;
  const queued = steering.length + followUp.length + host.length;
  const line = (value: Omit<DockLine, "queued">): DockLine =>
    queued > 0 ? { ...value, queued } : value;
  if (overlay.frame !== null)
    return line({ mark: "live", text: overlay.frame.intent, actions: ["stop"] });
  if (overlay.follow !== null) {
    const actions: readonly DockAction[] =
      overlay.follow.showPage === undefined ? ["stay"] : ["show-page", "stay"];
    return line({ mark: "follow", text: overlay.follow.text, actions });
  }
  if (view.loginRequired === true)
    return line({ mark: "disconnected", text: "No model provider connected" });
  if (view.waiting !== null)
    return line({
      mark: "question",
      text: "Needs your answer",
      detail: questionLine(state.openQuestions[0], state),
    });
  if (turn === undefined)
    return line(
      !view.loading
        ? view.replay != null
          ? { mark: "replay", text: "Replay", detail: view.replay.name }
          : { mark: "idle", text: "Idle" }
        : view.quiet === true
          ? { mark: null, text: "" }
          : { mark: "loading", text: LOADING_CHAT_LABEL },
    );
  if (turn.live)
    return line({
      mark: "live",
      ...(turn.liveLead === null ? {} : { step: turn.liveLead }),
      live: true,
      text: turn.liveStep ?? "Thinking…",
      ...(view.cardPane === true ? {} : { actions: TURN_STOP }),
    });
  const note = failedNote(turn);
  if (note !== undefined) {
    const label =
      note.kind === "stopped" || note.kind === "ended" || note.kind === "continued"
        ? null
        : (view.providerLabel?.(note.provider) ?? null);
    const actions: DockAction[] = [];
    if (dockSignInProvider(turn) !== null) actions.push("sign-in");
    if (dockKarstKeyRefused(turn)) actions.push("karst-keys");
    if (view.retryable === true) actions.push(note.kind === "failed" ? "retry" : "continue");
    return line({
      mark: turn.icon,
      text: stopNoteText(note, label).text,
      actions,
    });
  }
  return line({ mark: turn.icon, text: turn.title ?? "Done" });
}

/** What the collapsed Chat pane is: the folded composer, or the last turn's card in its place. */
export type DockPaneRole = "composer" | "card";

/**
 * The collapsed pane's role. It is the last turn's card (`dockPaneCardText`: every shown turn
 * has one) while that turn runs or holds (`dockHold`), and the composer has nothing of the
 * person's: no draft, and no request for it (`composing`: Steer, Reply or a typed key, until the
 * send or until the person leaves it). A sent message the log does not hold yet is a running
 * turn's (`dockSentTurn`), so the card takes the pane at the send.
 * While a login is required the pane is the pointer to Connect.
 *
 * A replay's bar holds the composer's place, and a replayed turn's card covers it the same way:
 * the host then passes no draft (the bar shows none) and no hold (the bar returns at the turn's
 * end, with the next prompt and Send).
 *
 * Example: a send from the collapsed dock gives the pane the turn's card ("Starting…") at once; a
 * steer typed meanwhile keeps the composer until it is sent.
 */
export function dockPaneRole(input: {
  /** The conversation's last shown turn (`dockLastTurn`). */
  readonly turn: Pick<ActivityTurn, "key" | "live"> | undefined;
  /** The finished turn whose card holds (`DockHold.held`). */
  readonly held: string | null;
  /** The draft has text, an attachment or a pick. */
  readonly drafting: boolean;
  readonly composing: boolean;
  readonly loginRequired: boolean;
}): DockPaneRole {
  const turn = input.turn;
  if (turn === undefined || input.loginRequired || input.drafting || input.composing)
    return "composer";
  return turn.live || input.held === turn.key ? "card" : "composer";
}

/**
 * The sent message the log does not hold yet (`ChatSentMessage.after`), whose turn the pane shows
 * until the log's own turn arrives; undefined when the log holds every sent message or a
 * classifier turn runs, which is the send's turn.
 */
export function dockUnheldSend(
  sent: readonly ChatSentMessage[],
  state: Pick<HelmState, "messages" | "classifierTurn">,
): ChatSentMessage | undefined {
  if (state.classifierTurn !== null) return undefined;
  return sent.find((message) => state.messages.length <= message.after);
}

/**
 * The pane's placeholder for a send the log does not hold yet (`dockUnheldSend`): the running turn
 * of that message alone, sent at `at` (ms), so its card says "Starting…" and its clock runs from
 * the send. The log's turn replaces it once the log holds the message.
 */
export function dockSentTurn(message: ChatSentMessage, at: number): ActivityTurn {
  const key = `sent:${message.id}`;
  const turn = turnActivity({
    messages: [
      {
        role: "user",
        key,
        timestamp: at,
        parts: [{ kind: "text", key: `${key}:0`, text: message.text, final: true }],
      },
    ],
    openQuestions: [],
    classifierWaiting: null,
    classifierTurn: null,
    running: true,
  })[0];
  if (turn === undefined) throw new Error("A sent message makes a turn.");
  return turn;
}

/**
 * Which finished turn's card holds the collapsed pane: one the dock saw running (`ran`) holds
 * from its end (`held`) until the person takes the composer or opens the card. A turn first seen
 * finished (a reload, another chat) never holds.
 */
export interface DockHold {
  /** The key of the turn seen running. */
  readonly ran: string | null;
  /** The key of the finished turn whose card holds. */
  readonly held: string | null;
}

export const NO_DOCK_HOLD: DockHold = { ran: null, held: null };

/**
 * The hold after a change. A running turn is remembered; when it ends its card holds, unless the
 * card is open or the composer is the person's (`engaged`: a draft, or `composing`), and either
 * of those later ends the hold: Reply and a typed key set `composing`, so they end it. Another
 * turn, or none (another chat, a load), ends it too.
 */
export function dockHold(
  hold: DockHold,
  input: {
    readonly turn: Pick<ActivityTurn, "key" | "live"> | undefined;
    readonly expanded: boolean;
    readonly engaged: boolean;
  },
): DockHold {
  const turn = input.turn;
  if (turn === undefined) return hold.ran === null && hold.held === null ? hold : NO_DOCK_HOLD;
  if (turn.live)
    return hold.ran === turn.key && hold.held === null ? hold : { ran: turn.key, held: null };
  const mine = hold.ran === turn.key || hold.held === turn.key;
  const held = mine && !input.expanded && !input.engaged ? turn.key : null;
  return hold.ran === null && hold.held === held ? hold : { ran: null, held };
}

/** What the pane's card says: its title and the one line under it. */
export interface DockCardText {
  readonly title: string;
  /**
   * While the turn runs under a plan, the task in progress with its place ("2 of 5"), or the done
   * count between tasks. Finished, the answer's first line, else a plan's done count. Null
   * otherwise.
   */
  readonly line:
    | { readonly kind: "task"; readonly label: string; readonly position: string }
    | { readonly kind: "progress"; readonly text: string }
    | { readonly kind: "answer"; readonly text: string }
    | null;
}

/**
 * The pane's card text, or null for a turn without a card. The title is the transcript card's
 * (`turnCardText`), except under a plan: the plan's title ("Carried over" for carried tasks),
 * since the line under it names the task the transcript's card heads with.
 */
export function dockCardText(
  turn: Pick<ActivityTurn, "live" | "title" | "plan" | "finalAnswer">,
): DockCardText | null {
  const card = turnCardText(turn);
  if (card === null) return null;
  const plan = turn.plan;
  const title = plan === null ? card.title : plan.carried ? "Carried over" : plan.title;
  const progress = (): DockCardText["line"] =>
    plan === null ? null : { kind: "progress", text: planTasks(plan) };
  if (turn.live) {
    const active = plan?.active;
    if (plan == null || active === undefined) return { title, line: progress() };
    const position = `${String(plan.items.indexOf(active) + 1)} of ${String(plan.total)}`;
    return { title, line: { kind: "task", label: active.label, position } };
  }
  const answer = turn.finalAnswer === null ? null : dockAnswerLine(turn.finalAnswer.part.text);
  return { title, line: answer === null ? progress() : { kind: "answer", text: answer } };
}

/**
 * What a turn is called on the pane's card and a full column's head: its card's title
 * (`dockCardText`), else for a turn without one its live step while it runs, "Answered" once it
 * answered, else "No reply".
 */
export function dockTurnTitle(
  turn: Pick<ActivityTurn, "live" | "liveStep" | "title" | "plan" | "finalAnswer">,
): string {
  const card = dockCardText(turn);
  if (card !== null) return card.title;
  if (turn.live) return turn.liveStep ?? "Working…";
  return turn.finalAnswer === null ? "No reply" : "Answered";
}

/**
 * The pane's card text for any shown turn: `dockCardText`, else, for a turn without a card, its
 * title (`dockTurnTitle`) over a finished turn's answer line.
 */
export function dockPaneCardText(
  turn: Pick<ActivityTurn, "live" | "liveStep" | "title" | "plan" | "finalAnswer">,
): DockCardText {
  const card = dockCardText(turn);
  if (card !== null) return card;
  const answer =
    turn.live || turn.finalAnswer === null ? null : dockAnswerLine(turn.finalAnswer.part.text);
  return {
    title: dockTurnTitle(turn),
    line: answer === null ? null : { kind: "answer", text: answer },
  };
}

/** A plan's done count: "1 of 3 tasks". */
function planTasks(plan: { readonly done: number; readonly total: number }): string {
  return `${String(plan.done)} of ${String(plan.total)} tasks`;
}

/** A finished turn's status on its column's card (`dockCardStatus`); `tone` colours it. */
export interface DockCardStatus {
  readonly tone: "plain" | "warning" | "error";
  readonly text: string;
}

/**
 * A finished turn's status on its column's card, apart from its answer: a person's stop,
 * "Stopped", or with a plan "Stopped at 0 of 3 tasks"; another stop line (a provider error) its
 * sentence, then the plan's count; else the plan's count, "3 of 3 tasks". Null for a running turn
 * and for a finished one with neither.
 */
export function dockCardStatus(
  turn: ActivityTurn,
  providerLabel: (provider: string) => string | null,
): DockCardStatus | null {
  if (turn.live) return null;
  const plan = turn.plan;
  const tasks = plan === null || plan.total === 0 ? null : planTasks(plan);
  const note = failedNote(turn);
  if (note?.kind === "stopped")
    return { tone: "warning", text: tasks === null ? "Stopped" : `Stopped at ${tasks}` };
  if (note !== undefined) {
    const label =
      note.kind === "ended" || note.kind === "continued" ? null : providerLabel(note.provider);
    const text = stopNoteText(note, label).text;
    return {
      tone: note.kind === "failed" ? "error" : "warning",
      text: tasks === null ? text : `${text} · ${tasks}`,
    };
  }
  return tasks === null ? null : { tone: "plain", text: tasks };
}

/**
 * The card's main button: "Replay" brings a replay's bar back, "Answer" opens the card at the
 * question that waits, "Steer" and "Reply" bring the composer back.
 */
export type DockCardPrimary = "replay" | "answer" | "steer" | "reply";

export function dockCardPrimary(input: {
  readonly live: boolean;
  /** A question waits for the person (`dockWaitingKey`). */
  readonly waiting: boolean;
  readonly replaying: boolean;
}): DockCardPrimary {
  if (input.replaying) return "replay";
  if (input.waiting) return "answer";
  return input.live ? "steer" : "reply";
}

/** The pane cuts what does not fit; this only bounds the text it lays out. */
const ANSWER_LINE_MAX = 240;

/**
 * An answer's first line of words as plain text: the first line that is not blank, a rule or a
 * code fence, without its Markdown block marker (heading, list, quote), emphasis marks and link
 * targets. Null when no line has words.
 */
export function dockAnswerLine(text: string): string | null {
  for (const raw of text.split("\n")) {
    const trimmed = raw.trim();
    if (trimmed === "" || /^(?:[-*_]\s*){3,}$/.test(trimmed) || trimmed.startsWith("```")) continue;
    const line = trimmed
      .replace(/^(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)+/, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\*\*|__|`/g, "")
      .trim();
    if (line !== "") return line.slice(0, ANSWER_LINE_MAX);
  }
  return null;
}

/** The chrome's published layout and the Settings switch: what placement reads. */
export interface DockPlacementInput {
  /** Settings' "Dock enabled" (R5). */
  readonly enabled: boolean;
  readonly open: boolean;
  /** The effective mode, as the aside's `data-mode` says. */
  readonly mode: HelmMode;
  /** Helm's stored width (`--host-helm-width`). */
  readonly width: number;
  readonly viewport: number;
  /**
   * The side panel's width while it shows standalone content with Helm closed (the dock's
   * activity, `data-standalone-edge` on the side panel's host); 0 otherwise.
   */
  readonly aside: number;
}

/** Where the dock shows: the part of the viewport Helm leaves, from `left`, `width` wide. */
export interface DockPlacement {
  readonly left: number;
  readonly width: number;
  /** Below 640 px of the part: the full-width tab and the sheet (R22, R27). */
  readonly narrow: boolean;
  /** The collapsed body's width, its skirts aside (`dockSheetsTabWidth`). */
  readonly tabWidth: number;
  /**
   * The card's body width, its skirts aside (`dockSheetsCardWidth`). The columns layout's card
   * follows its turns instead (`HelmDock` `chatLayout`).
   */
  readonly cardWidth: number;
}

/**
 * The dock's place (design §3.3), or null where it hides: switched off, or less than 360 px of
 * viewport beside Helm (R27). It shows beside Helm on any tab, Chat too. The part starts at Helm's shown right
 * edge (`helmShownWidth`), or with Helm closed at the standalone side panel's (0 without one). From 640 px of it the collapsed body takes 60%
 * of the part, 640 to 880 px, leaving 16 px and both 30 px skirts (T16); the card's body 960 px, or
 * the part less the skirts and 32 px (R26).
 */
export function dockPlacement(input: DockPlacementInput): DockPlacement | null {
  if (!input.enabled) return null;
  const left = input.open
    ? Math.min(input.viewport, helmShownWidth(input.width, input.mode, input.viewport))
    : Math.min(input.viewport, input.aside);
  const width = input.viewport - left;
  const layout = dockLayout(width);
  if (layout === "hidden") return null;
  return {
    left,
    width,
    narrow: layout === "narrow",
    tabWidth: dockSheetsTabWidth(width),
    cardWidth: dockSheetsCardWidth(width),
  };
}

/**
 * R6 and T11: the card expands, with Chat in front, once per waiting question, for the first key
 * seen while the dock shows and Helm's Chat tab does not (`shown`). `seen` is the last key acted
 * on; a key first seen otherwise counts as seen: the person reads it in the panel, or on a
 * minimized dock's line, which stays minimized. So a person's collapse, minimize or switch to
 * another tab holds until the next key.
 */
export function dockAutoExpand(input: {
  readonly waiting: string | null;
  /** The dock shows and Helm is not open on Chat. */
  readonly shown: boolean;
  readonly seen: string | null;
  /** The dock is minimized: its line says the question waits, and it does not expand. */
  readonly minimized?: boolean;
}): { readonly expand: boolean; readonly tab: "chat" | null; readonly seen: string | null } {
  if (input.waiting === null || input.waiting === input.seen)
    return { expand: false, tab: null, seen: input.seen };
  const expand = input.shown && input.minimized !== true;
  return { expand, tab: expand ? "chat" : null, seen: input.waiting };
}

/**
 * T24: whether the folded composer asks for the card at a caret move or a key, which unfolds it in
 * place: a second line (a newline, or text that wraps) or the `@` or `/` list opening (it shows
 * above the composer, where the folded dock has no room).
 */
export function dockComposerUnfolds(input: {
  readonly text: string;
  readonly wraps: boolean;
  readonly listOpen: boolean;
}): boolean {
  return input.text.includes("\n") || input.wraps || input.listOpen;
}

/** What the columns layout's composer does now (`dockComposerRest`). */
export interface DockComposerRest {
  /** The state the occupant reads (`ChatCardRest.state`). */
  readonly state: ChatCardRestState;
  /** It rests once the person leaves it (if its report lets it): the chat has a turn. */
  readonly rests: boolean;
  /** The room the columns leave under them, px. */
  readonly room: number;
}

/**
 * The columns layout's composer place (`HelmDockProps.chatLayout`) while the dock is open: "open"
 * from the start, so its occupant keeps its resting layout (one control row, the same height) and
 * its first rest slides. It may rest once the chat has a turn (before it the sheet shows the empty
 * transcript), and rests while the person is not at it (`open`: the pointer or the focus) and its
 * last report says it may. The columns end clear of what it shows: its band (the part above the
 * sheet's edge at rest) while it may rest, open or not (the open composer overlays them on purpose
 * while the person is at it), else the row's whole height (`rowHeight`): a composer held open by
 * its report (an error line, an unconfirmed send), before the first turn, and with no report (no
 * occupant yet: the replay route has not answered).
 *
 * Example: a resting composer that reported `{ mayRest: true, shift: 64, band: 57 }` in a 121 px
 * row leaves 57 px under the columns; an error line turns `mayRest` false and the room 121 px.
 */
export function dockComposerRest(input: {
  readonly columns: boolean;
  readonly folded: boolean;
  readonly turns: number;
  readonly open: boolean;
  readonly report: ChatCardRestReport | null;
  readonly rowHeight: number;
}): DockComposerRest {
  if (!input.columns || input.folded) return { state: "off", rests: false, room: input.rowHeight };
  const rests = input.turns > 0;
  const band = rests && input.report?.mayRest === true ? input.report.band : null;
  return {
    state: band !== null && !input.open ? "resting" : "open",
    rests,
    room: band ?? input.rowHeight,
  };
}

/**
 * Where a person's expand puts the focus (`HelmDock`): the composer, so typing goes on at once;
 * under the columns layout with a turn, where the composer rests and the focus would raise it
 * (`dockComposerRest`), the strip's Collapse button.
 */
export function dockExpandFocus(columns: boolean, turns: number): "composer" | "tab" {
  return columns && turns > 0 ? "tab" : "composer";
}

/** The report the composer place holds, and the watch that made it (`ChatCardRest.report`). */
export interface DockRestReporter {
  readonly watch: object;
  readonly report: ChatCardRestReport;
}

/**
 * The report the place holds after an occupant's (`ChatCardRest.report`): a report replaces it,
 * and a null clears it only from the watch that made it. A leaving occupant's null can arrive after
 * the arriving one's first report; it is not the place's any more.
 */
export function dockRestReported(
  held: DockRestReporter | null,
  report: ChatCardRestReport | null,
  watch: object,
): DockRestReporter | null {
  if (report !== null) return { watch, report };
  return held !== null && held.watch !== watch ? held : null;
}

/** The application's mount: a person's input in it collapses the open card. */
export const DOCK_APP_MOUNT = "[data-project-application]";

/** A page element a double click acts on itself: a control, a link or an editable field. */
export const DOCK_PAGE_CONTROL =
  'a[href], button, input, select, textarea, label, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"], [role="slider"], [role="textbox"], [role="combobox"]';

/**
 * Whether a double click minimizes the dock: on the application's page (`DOCK_APP_MOUNT`), off its
 * controls (`DOCK_PAGE_CONTROL`), not on text it selected (a double click on a word selects it; on
 * blank space a browser selects the nearest word, which is not under the pointer), while the dock
 * shows expanded or collapsed and does not float (a floating dock has no Minimize).
 */
export function dockPageDoubleClickMinimizes(input: {
  readonly state: DockState;
  readonly floating: boolean;
  readonly onApplication: boolean;
  readonly onControl: boolean;
  /** The double click selected text under the pointer (`selectionUnderPointer`). */
  readonly selectedHere: boolean;
}): boolean {
  return (
    input.state !== "minimized" &&
    !input.floating &&
    input.onApplication &&
    !input.onControl &&
    !input.selectedHere
  );
}

/** Whether `selection` holds text whose box contains the point (`x`, `y`), in viewport pixels. */
export function selectionUnderPointer(selection: Selection | null, x: number, y: number): boolean {
  if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return false;
  for (const box of selection.getRangeAt(0).getClientRects())
    if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return true;
  return false;
}

/** Set on the mount by the shell while a release runs in it (`@karst/browser-shell`). */
const RUNNING_VERSION_ATTRIBUTE = "data-project-version";
/** Elements that are content without any text: media, drawings, frames and form controls. */
const CONTENT_ELEMENTS =
  "img,picture,svg,video,audio,canvas,iframe,embed,object,input,select,textarea,button,[role=img]";
/** Elements whose text never shows as the page's. */
const TEXTLESS_PARENTS = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT"]);

/**
 * Whether the running application shows nothing (the empty starter's bare `<main>`): `mount` holds
 * no media or form control and no text but whitespace. Hidden content counts as content. Null
 * while no release runs in it (loading, held, stopped): not known yet. Without a mount, false.
 */
export function pageIsEmpty(mount: Element | null): boolean | null {
  if (mount === null) return false;
  if (!mount.hasAttribute(RUNNING_VERSION_ATTRIBUTE)) return null;
  if (mount.querySelector(CONTENT_ELEMENTS) !== null) return false;
  const walker = mount.ownerDocument.createTreeWalker(mount, 4 /* NodeFilter.SHOW_TEXT */);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.textContent?.trim() === "") continue;
    if (!TEXTLESS_PARENTS.has(node.parentElement?.tagName ?? "")) return false;
  }
  return true;
}

/**
 * Calls `changed` with `pageIsEmpty` of the application's mount now and once per frame after the
 * mount's content or running release changes. Without a mount, the page is not empty and nothing
 * is watched. Returns the stop.
 */
export function watchPageEmpty(
  document: Document,
  changed: (empty: boolean | null) => void,
): () => void {
  const mount = document.querySelector(DOCK_APP_MOUNT);
  const view = document.defaultView;
  changed(pageIsEmpty(mount));
  if (mount === null || view === null || typeof view.MutationObserver === "undefined")
    return () => undefined;
  let frame = 0;
  const observer = new view.MutationObserver(() => {
    if (frame !== 0) return;
    frame = view.requestAnimationFrame(() => {
      frame = 0;
      changed(pageIsEmpty(mount));
    });
  });
  observer.observe(mount, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: [RUNNING_VERSION_ATTRIBUTE],
  });
  return () => {
    observer.disconnect();
    if (frame !== 0) view.cancelAnimationFrame(frame);
    frame = 0;
  };
}

/**
 * Whether `event` collapses the open card: a person's press or key in the application
 * (`isPageInterruption`: trusted, aimed at app content, not Helm, the dock, a chat or the agent
 * frame). The agent's driven input is untrusted, so it never collapses it.
 */
export function dockCollapsesOnInput(
  expanded: boolean,
  mount: Element | null,
  event: Pick<Event, "isTrusted" | "target">,
): boolean {
  return expanded && mount !== null && isPageInterruption(mount, event);
}

/**
 * Where a Studio chat form shows: in the dock's card while the dock shows with its card open, else
 * in the panel's log. One place at a time; the form is the panel's either way (`RelayedForm`).
 */
export function dockShowsQuestionForms(input: {
  readonly shown: boolean;
  readonly expanded: boolean;
}): boolean {
  return input.shown && input.expanded;
}

/** Tells the panel whether the card shows the chat forms (`dockShowsQuestionForms`), on each change. */
export function reportQuestionForms(
  dock: () => { readonly shown: boolean; readonly expanded: boolean },
  report: (shown: boolean) => void,
): void {
  createEffect(
    () => dockShowsQuestionForms(dock()),
    // A block: the callback's return is its cleanup, and `report` (a signal's setter) returns a value.
    (forms) => {
      report(forms);
    },
  );
}

/** What the folded composer watches: the draft shown (its key and text), the refusal its control row shows, and whether record rows show. */
export interface DockComposerWatch {
  /** The draft's key (`ChatDraftKey`), compared by identity. */
  readonly key: unknown;
  readonly text: string;
  readonly error: string | null;
  readonly records: boolean;
  /** The draft's attachments (images and text files), shown in a row the folded line hides. */
  readonly attachments: number;
}

/** Helm is open on its Chat tab, whose panel shows the conversation's questions and draft. */
export function studioShowsChat(layout: { readonly open: boolean; readonly tab: string }): boolean {
  return layout.open && layout.tab === "chat";
}

/**
 * T24: whether a change from `from` to `to` asks the folded composer for the card: an edit of the
 * same draft that leaves a second line (a newline from Shift+Enter or a paste, or text that
 * `wraps`), an attachment added to the same draft, a refusal that appears or changes, or record rows
 * (an unconfirmed or failed send) that appear, all of which the folded line hides. A switch to another draft is not an edit, and a
 * collapse over any of these changes nothing, so it holds. None unfolds while `studioShowsChat`:
 * Studio's composer shows the same draft, its refusal and its records, as auto-expand leaves a
 * question there.
 */
export function dockComposerChangeUnfolds(
  from: DockComposerWatch,
  to: DockComposerWatch,
  wraps: boolean,
  studioShowsChat: boolean,
): boolean {
  if (studioShowsChat) return false;
  const edited = from.key === to.key && from.text !== to.text;
  return (
    (edited && (to.text.includes("\n") || wraps)) ||
    (from.key === to.key && to.attachments > from.attachments) ||
    (to.error !== null && to.error !== from.error) ||
    (to.records && !from.records)
  );
}

/** Settings' "Dock enabled" as stored (`karst.helm.dock`): on unless "false". */
export function readDockEnabled(stored: string | null): boolean {
  return stored !== "false";
}

/**
 * The load's first guess at the page's emptiness: true when the document marks the page an
 * untouched empty starter (`hinted`), else the last load's answer as stored
 * (`karst.helm.dock.empty-page`).
 */
export function readDockEmptyPage(stored: string | null, hinted: boolean): boolean {
  return hinted || stored === "true";
}

/** Settings' "Dock centered when empty" as stored (`karst.helm.dock.centring`): on unless "false". */
export function readDockCentring(stored: string | null): boolean {
  return stored !== "false";
}

/** Settings' "Dock chat" as stored (`karst.helm.dock.chat-layout`): Horizontal unless "vertical" (Standard). */
export function readDockHorizontal(stored: string | null): boolean {
  return stored !== "vertical";
}

/**
 * How the open dock's Chat sheet lays out its turns (`HelmDock` `chatLayout`): as columns when
 * Settings' "Dock chat" is Horizontal and the dock is wide enough for two turns' columns card
 * (`dockSheetsColumnsFit`), else the vertical log. A phone's dock (`narrow`) keeps the log.
 */
export function dockChatLayout(
  horizontal: boolean,
  placement: Pick<DockPlacement, "width" | "narrow">,
): "log" | "columns" {
  return horizontal && !placement.narrow && dockSheetsColumnsFit(placement.width)
    ? "columns"
    : "log";
}

/**
 * The placement's widths under the columns layout with `turns` columns (`dockChatLayout`; null
 * keeps the log's): the open card follows the turns (`dockSheetsColumnsCardWidth`), and the
 * collapsed body is never wider than it, so opening the dock never narrows it.
 *
 * Example: a 1,400 px part with one turn: the card 722 px, the collapsed body 722 px, not 840.
 */
export function dockSizedPlacement(place: DockPlacement, turns: number | null): DockPlacement {
  if (turns === null) return place;
  const cardWidth = dockSheetsColumnsCardWidth(place.width, turns);
  return { ...place, tabWidth: Math.min(place.tabWidth, cardWidth), cardWidth };
}

/**
 * The dock's state: the open card; collapsed to the hills, the strip and the folded composer; or
 * minimized to the hills and the strip.
 */
export type DockState = "expanded" | "collapsed" | "minimized";

/**
 * Whether a change of the dock's state closes the Steps side panel the dock opened: collapsing the
 * card and minimizing do, and it does not come back on reopen. A panel opened from the collapsed
 * pane's card stays as the card opens; a minimized dock has none to close.
 */
export function dockClosesSteps(before: DockState, next: DockState): boolean {
  return next === "minimized"
    ? before !== "minimized"
    : before === "expanded" && next === "collapsed";
}

/** The stored state (`karst.helm.dock.state`): collapsed unless another state is stored. */
export function readDockState(stored: string | null): DockState {
  return stored === "expanded" || stored === "minimized" ? stored : "collapsed";
}

/**
 * The state a click on the front hill or on the strip outside its buttons asks for: the card
 * toggles, and a minimized dock restores to collapsed.
 */
export function dockToggled(state: DockState): DockState {
  return state === "collapsed" ? "expanded" : "collapsed";
}

/** The stored front tab (`karst.helm.dock.tab`): Connect or Quick settings when stored, else Chat. */
export function readDockTab(stored: string | null): DockTab {
  return stored === "settings" || stored === "connect" ? stored : "chat";
}

/** Quick settings' sub-tabs: Settings, then AI. */
export type DockSettingsSection = "settings" | "ai";

/** The stored Quick settings sub-tab (`karst.helm.dock.settings-section`): AI when stored, else Settings. */
export function readDockSettingsSection(stored: string | null): DockSettingsSection {
  return stored === "ai" ? "ai" : "settings";
}

/** One of Settings' dock switches changed in this document (D10): the dock applies it at once. */
export const HELM_DOCK_EVENT = "karst:helm-dock";
export interface HelmDockEventDetail {
  /** "Dock enabled". */
  readonly enabled?: boolean;
  /** "Dock centered when empty". */
  readonly centring?: boolean;
  /** "Dock chat": Horizontal. */
  readonly horizontal?: boolean;
}
