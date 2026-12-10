// The dock's open Chat sheet as turn columns (`HelmDock` `chatLayout="columns"`), under Settings'
// "Chat layout: Horizontal" (`dock-host.tsx`, `DockLogColumns`) and in stories. Turns run left to
// right, one column each, and a column has three sizes:
// the focused turn is full, the turns beside it are cards, as many more as the row's width fits
// are cards too, nearest first, and the rest are spines. A click on a spine or a card focuses its
// turn, Left and Right move the focus, and a new last turn or a send gives it to the last turn.
//
//   +--+--+-----------+------------------+-----------+
//   |01|02| 03        | 04  Edited 2  42s| 05        |
//   |  |  | request   | YOU              | request   |
//   |  |  | title     | request          | title     |
//   |  |  | answer    | steps, answer    | answer    |
//   +--+--+-----------+------------------+-----------+
//
// A full column is Helm's turn rearranged from the transcript's own parts: the turn card's header
// is the column's head, which stays while the body scrolls; the body is the request in a labelled
// block with its Rewind and Fork, the plan's tasks, the steps behind a disclosure (open while the
// turn runs), then the answer and its Sources rows; the last turn's column then shows a sent
// message, muted, until the log holds it. An open question's form sits on its step, as in the
// transcript, and the turn that asks takes the focus. Each body scrolls on its own and ends clear
// of the composer, which floats over the columns' bottom edge. A column keeps its scroll position
// and its open steps while it is a card or a spine.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.
import type { JSX } from "@solidjs/web";
import {
  ActivityCardActions,
  ActivityCardRetryError,
  ActivityCardHeader,
  ActivityGlyph,
  ActivityList,
  PreviewTypeErrorsContext,
  ReasoningTimesContext,
  type HostActivityEntry,
  type ReasoningTimes,
} from "@karst/chat/activity-list";
import { turnCardText, type ActivityTurn } from "@karst/chat/activity-model";
import type { ChatController, ChatLog } from "@karst/chat/chat-controller";
import { useChatSent } from "@karst/chat/chat-draft";
import { chatComposerStore, type ChatSentMessage } from "@karst/chat/composer-store";
import { createBottomFollower } from "@karst/chat/follow-bottom";
import { Markdown } from "@karst/chat/markdown";
import { storedProviderLabel } from "@karst/chat/provider-error";
import { QuestionsContext } from "@karst/chat/questions";
import type { HelmUserMessage } from "@karst/chat/state";
import { Button, Tooltip, TooltipContent, TooltipTrigger } from "@karst/catalog";
import { showHelmToast } from "./helm-toaster";
import { TaskList } from "@karst/chat/task-list";
import {
  TranscriptSources,
  TurnHostContextView,
  TurnHostEntry,
  TurnSources,
  UserMessageContent,
  type TranscriptProps,
} from "@karst/chat/transcript";
import { UserMessageActionsContext } from "@karst/chat/user-message-actions";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  onSettled,
  Show,
  Switch,
  untrack,
  useContext,
  type Accessor,
} from "solid-js";

import {
  dockColumnSizes,
  dockColumnsFocus,
  dockColumnsScroll,
  dockColumnWidths,
  type DockColumnsPick,
  type DockColumnSize,
} from "./dock-columns";
import { dockAnswerLine, dockCardStatus, dockCardText, dockTurnTitle } from "./dock-model";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { historyOutcomeToasts, historyStepToast } from "./history-actions";
import {
  backTurnKey,
  heldTurnKey,
  heldViewLine,
  savedRevisionIds,
  showAppOffered,
  showAppTarget,
  turnUnderWay,
  viewingTurnKey,
  type HistoryView,
  type SavedRevision,
  type ViewTarget,
} from "./history-view";

export interface DockTurnColumnsProps {
  /** The conversation's shown turns, oldest first. */
  readonly turns: readonly ActivityTurn[];
  /**
   * Sent messages the log does not hold yet (`Transcript`'s `outgoing`): muted requests at the end
   * of the last turn's column. A new one is a send, which brings the focus back to that turn.
   */
  readonly outgoing?: readonly ChatSentMessage[];
  /** The revision a finished turn saved, as History names it ("#7"); null when it saved none. */
  readonly revisionOf?: (turn: ActivityTurn) => string | null;
  /** The key of the turn whose revision the page shows; null while it shows the latest. */
  readonly viewing?: string | null;
  /** The key of the turn whose column offers Back to latest (`backTurnKey`); null for none. */
  readonly back?: string | null;
  /** The key of the turn whose revision History selected but holds (`heldTurnKey`); null for none. */
  readonly held?: string | null;
  /** View revision on a turn, or Back to latest (null). Without it no column offers either. */
  readonly onView?: (key: string | null) => void;
  /** Whether a turn with a revision offers View revision; without it every one does. */
  readonly canView?: (turn: ActivityTurn) => boolean;
  /** A classifier record's form, as `Transcript` takes them. */
  readonly onClassifierAnswer?: TranscriptProps["onClassifierAnswer"];
  readonly onClassifierInput?: TranscriptProps["onClassifierInput"];
  readonly classifierTurnRunning?: boolean;
  /**
   * The collapsed pane card asked to open this turn: each new request focuses its column, or the
   * last turn's when the conversation no longer shows it. The value at mount is no request.
   */
  readonly reveal?: DockColumnsReveal | null;
}

/** A request to focus a turn's column (`DockTurnColumnsProps.reveal`); each new object is one. */
export interface DockColumnsReveal {
  readonly key: string;
}

/** The room a finished turn's column leaves above its answer when it opens there, px. */
const ANSWER_TOP_GAP = 12;

/** What a column keeps while it is not full, by turn key. */
interface ColumnState {
  /** The person's choice for the steps; null follows the turn (open while it runs). */
  toggled: boolean | null;
  /** Where its body was scrolled to; null until it has been full once. */
  scrollTop: number | null;
  /** Reasoning timing by part, as a transcript turn keeps it. */
  readonly reasoning: ReasoningTimes;
}

/** A column's host entries: a message that continued the turn is a request, the rest the transcript's. */
type EntryRenderer = (entry: () => HostActivityEntry) => JSX.Element;

const sameItems = <T,>(a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

const turnNumber = (index: number): string => String(index + 1).padStart(2, "0");

const NONE_SENT: readonly ChatSentMessage[] = [];
const NO_REVISIONS: ReadonlyMap<string, SavedRevision> = new Map();
const LATEST: ViewTarget = { kind: "latest" };

/** A user message's text parts, joined. */
function messageText(message: HelmUserMessage | null): string {
  if (message === null) return "";
  return message.parts
    .flatMap((part) => (part.kind === "text" ? [part.text] : []))
    .join("\n")
    .trim();
}

/** A turn's request on one line: its first message's first line; "" without one. */
function requestLine(turn: ActivityTurn): string {
  return messageText(turn.firstBubble).split("\n")[0]?.trim() ?? "";
}

/**
 * Whether the turn's card title names the turn: a plan's own title, or a finished turn's step
 * summary (a write's revision title, "Saved 2 files"). Not a running turn's without a plan, which
 * is the step it is on and changes, and not "Carried over".
 */
function titled(turn: ActivityTurn): boolean {
  if (dockCardText(turn) === null) return false;
  return turn.plan === null ? !turn.live : !turn.plan.carried;
}

/** What a turn is called on a spine and a card: its card's title where that names it, else its request. */
function turnLabel(turn: ActivityTurn): string {
  const card = dockCardText(turn);
  if (card !== null && titled(turn)) return card.title;
  const request = requestLine(turn);
  if (request !== "") return request;
  return card?.title ?? (turn.live ? (turn.liveStep ?? "Working…") : "Reply");
}

/**
 * The columns over a chat's log, under what `ChatTranscript` gives its transcript and the host's log
 * contexts do not: the places for the log's question forms (`QuestionsContext`; the panel's log
 * renders each form and relays it here), the classifier's answers, the preview rows' type errors
 * and the Sources rows (`TranscriptSources`). With `history`, a finished turn that saved a revision
 * shows History's `#N` for it, and with `showApp` offers View revision when `showAppOffered` allows; the
 * column whose revision History shows says so and offers Back to latest; one whose revision History
 * holds keeps View revision and says it could not show it. What shows is History's status alone, so a
 * view chosen in History's panel marks its column too.
 */
export function DockLogColumns(props: {
  readonly log: ChatLog;
  readonly controller: ChatController;
  readonly turns: readonly ActivityTurn[];
  readonly history: HistoryView | null;
  readonly showApp: boolean;
  readonly reveal: DockColumnsReveal | null;
}): JSX.Element {
  const previewTypeErrors = createMemo(() => props.log.state().previewTypeErrors);
  // Sent messages the log does not hold yet, as the transcript shows them (`Transcript`'s
  // `outgoing`); the log drops each once it holds it, as the transcript's log view does.
  const sent = useChatSent(props.controller.draftKey);
  createEffect(
    () => {
      const state = props.log.state();
      return {
        key: props.controller.draftKey(),
        count: state.messages.length,
        classifier: state.classifierTurn !== null,
      };
    },
    ({ key, count, classifier }) => chatComposerStore().logShows(key, count, classifier),
  );
  // History's entries for the revisions the turns saved, read when a finished turn saves a new one
  // or History's latest changes; the reader keeps what it found (`SavedRevisionReader`). A revision
  // History does not list shows nothing.
  const history = untrack(() => props.history);
  const ids = createMemo(() => savedRevisionIds(props.turns), { equals: sameItems });
  const latest = createMemo(() => history?.status()?.latest?.acceptedRevisionId ?? null);
  const [saved, setSaved] = createSignal<ReadonlyMap<string, SavedRevision>>(NO_REVISIONS, {
    ownedWrite: true,
  });
  if (history !== null)
    createEffect(
      () => ({ wanted: ids(), at: latest() }),
      ({ wanted, at }) => {
        let current = true;
        // A failed read keeps the chips it had: the next read retries.
        history.savedRevisions.read(wanted, at).then(
          (found) => {
            if (current) setSaved(found);
          },
          () => {},
        );
        return () => {
          current = false;
        };
      },
    );
  // The revision the latest's app is (`SavedRevisionReader.current`): one only Karst's updates
  // follow offers no View revision while the app shows the latest.
  const [current, setCurrent] = createSignal<string | null>(null, { ownedWrite: true });
  if (history !== null)
    createEffect(latest, (at) => {
      let live = true;
      history.savedRevisions.current(at).then(
        (id) => {
          if (live) setCurrent(id);
        },
        () => {},
      );
      return () => {
        live = false;
      };
    });
  const savedOf = (turn: ActivityTurn): SavedRevision | undefined =>
    turn.live || turn.savedRevision === null ? undefined : saved().get(turn.savedRevision);
  // While a turn is under way, a view runs or a Send waits on the return to the latest, and before
  // History's first status, no column offers View revision or Back to latest (`showAppOffered`).
  const turnRunning = createMemo(() =>
    turnUnderWay(props.turns, sent().length, props.log.state().connection),
  );
  const view = (key: string | null): void => {
    if (history === null || history.busy() || turnRunning()) return;
    let target: ViewTarget | null = LATEST;
    if (key !== null) {
      const turn = props.turns.find((item) => item.key === key);
      const revision = turn === undefined ? undefined : savedOf(turn);
      target = revision === undefined ? null : showAppTarget(revision, history.status(), current());
    }
    if (target === null) return;
    void history.view(target).then((outcome) => {
      const toasts =
        outcome.kind === "served"
          ? historyOutcomeToasts(outcome.value)
          : [historyStepToast(key === null ? "Back to latest" : "View revision", outcome)!];
      for (const toast of toasts) showHelmToast(toast);
    });
  };
  // Read here, not in a prop's expression: a prop whose expression branches is a getter that makes
  // a memo on each read.
  const viewing = createMemo(() => viewingTurnKey(props.turns, history?.status() ?? null));
  const back = createMemo(() => backTurnKey(props.turns, history?.status() ?? null, current()));
  const held = createMemo(() => heldTurnKey(props.turns, history?.status() ?? null));
  const onView = history === null ? undefined : view;
  return (
    <QuestionsContext value={props.log.questions()}>
      <PreviewTypeErrorsContext value={previewTypeErrors}>
        <TranscriptSources messages={props.log.state().messages} tree={props.log.state().tree}>
          <DockTurnColumns
            turns={props.turns}
            outgoing={sent()}
            revisionOf={(turn) => {
              const revision = savedOf(turn);
              return revision === undefined ? null : `#${String(revision.sequence)}`;
            }}
            viewing={viewing()}
            back={back()}
            held={held()}
            onView={onView}
            canView={(turn) =>
              props.showApp &&
              history !== null &&
              showAppOffered(savedOf(turn), {
                status: history.status(),
                busy: history.busy(),
                turnRunning: turnRunning(),
                current: current(),
              })
            }
            onClassifierAnswer={props.log.answerClassifier}
            onClassifierInput={props.controller.classifierInput.report}
            classifierTurnRunning={props.log.state().classifierTurn !== null}
            reveal={props.reveal}
          />
        </TranscriptSources>
      </PreviewTypeErrorsContext>
    </QuestionsContext>
  );
}

/** The dock's Chat sheet as columns. It fills its box; the composer floats over its bottom edge. */
export function DockTurnColumns(props: DockTurnColumnsProps): JSX.Element {
  const keys = createMemo(() => props.turns.map((turn) => turn.key), { equals: sameItems });
  const outgoing = (): readonly ChatSentMessage[] => props.outgoing ?? NONE_SENT;
  // The messages sent while the columns show: each new outgoing message is one.
  const [sends, setSends] = createSignal(0, { ownedWrite: true });
  createEffect(
    () => outgoing().at(-1)?.id,
    (id, before) => {
      if (id !== undefined && id !== before) setSends((count) => count + 1);
    },
  );
  const [picked, setPicked] = createSignal<DockColumnsPick | null>(null);
  const focusKey = createMemo(() => dockColumnsFocus(keys(), picked(), sends()));
  const focusIndex = createMemo(() => {
    const key = focusKey();
    return key === undefined ? -1 : keys().indexOf(key);
  });
  let scroller: HTMLDivElement | undefined;
  // The person's pick, by a click or a key: the keyboard focus goes to the column's body, since
  // the card or spine that held it is gone, and Left and Right keep working from there.
  const focus = (key: string): void => {
    setPicked({ key, last: keys().at(-1), sends: sends() });
    onSettled(() => {
      scroller
        ?.querySelector<HTMLElement>(`[data-helm-dock-column="${CSS.escape(key)}"] [data-focus]`)
        ?.focus({ preventScroll: true });
    });
  };
  const kept = new Map<string, ColumnState>();
  const stateOf = (key: string): ColumnState => {
    let state = kept.get(key);
    if (state === undefined) {
      state = { toggled: null, scrollTop: null, reasoning: new Map() };
      kept.set(key, state);
    }
    return state;
  };
  // A turn that leaves the conversation drops what its column kept.
  createEffect(keys, (now) => {
    const shown = new Set(now);
    for (const key of kept.keys()) if (!shown.has(key)) kept.delete(key);
  });
  // A turn that starts waiting on a question takes the focus: its column holds the form.
  const asks = createMemo(() => props.turns.at(-1)?.icon === "question");
  createEffect(asks, (waiting) => {
    if (waiting) setPicked(null);
  });
  // The pane card's open replaces the person's earlier pick; the request held at mount is stale.
  createEffect(
    () => props.reveal ?? null,
    (request, before) => {
      if (request === null || before === undefined || request === before) return;
      const shown = untrack(keys);
      setPicked(
        shown.includes(request.key)
          ? { key: request.key, last: shown.at(-1), sends: untrack(sends) }
          : null,
      );
    },
  );
  const renderEntry: EntryRenderer = (entry) =>
    untrack(entry).kind === "bubble" ? (
      <RequestBlock message={(entry() as Extract<HostActivityEntry, { kind: "bubble" }>).message} />
    ) : (
      <TurnHostEntry
        entry={entry()}
        onClassifierAnswer={props.onClassifierAnswer}
        onClassifierInput={props.onClassifierInput}
        classifierTurnRunning={props.classifierTurnRunning === true}
      />
    );
  // The row's view width, measured: 0 until the card first lays out.
  const [view, setView] = createSignal(0);
  const sizes = createMemo(() => dockColumnSizes(keys().length, focusIndex(), view()), {
    equals: sameItems,
  });
  const widths = createMemo(() => dockColumnWidths(sizes(), view()), { equals: sameItems });
  const place = (smooth: boolean): void => {
    const element = scroller;
    const at = untrack(focusIndex);
    if (element === undefined || at < 0) return;
    element.scrollTo({
      left: dockColumnsScroll(untrack(sizes), at, element.clientWidth),
      behavior: smooth ? "smooth" : "auto",
    });
  };
  createEffect(
    () => ({ sizes: sizes(), focus: focusIndex() }),
    (now, before) => {
      // A resize places at once; a move of the focus glides.
      place(before !== undefined && before.focus !== now.focus);
    },
  );
  // Whether the row has had a width: a column's width glides only after that, so the first
  // layout does not grow from the sizes of no width.
  const [measured, setMeasured] = createSignal(false, { ownedWrite: true });
  onSettled(() => {
    const element = scroller;
    if (element === undefined || typeof ResizeObserver === "undefined") return undefined;
    let hidden = true;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      const width = element.clientWidth;
      // Hidden (the collapsed dock), the row keeps its sizes: no width is not a narrow view, and
      // laying out for it would grow every column back on the next show.
      if (width === 0) {
        hidden = true;
        return;
      }
      setView(width);
      if (!hidden) return;
      hidden = false;
      // A hidden row may have lost its scroll offset.
      place(false);
      if (frame === 0 && !untrack(measured))
        frame = requestAnimationFrame(() => {
          frame = 0;
          setMeasured(true);
        });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  });
  const step = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.closest("input,textarea,select") !== null)
    )
      return;
    const next = focusIndex() + (event.key === "ArrowLeft" ? -1 : 1);
    const key = keys()[next];
    if (key === undefined) return;
    event.preventDefault();
    focus(key);
  };
  return (
    <div
      ref={(element: HTMLDivElement) => {
        scroller = element;
      }}
      data-helm-dock-columns=""
      onKeyDown={step}
      // A column's width glides to its new size: once it has, the focused one is placed again.
      onTransitionEnd={(event) => {
        if (event.propertyName === "width") place(false);
      }}
      // The open dock's settled width (`--host-helm-dock-columns-width`), centred: while the dock's
      // card glides open or shut, its clip reveals the row laid out once instead of each frame's width.
      style={{
        left: "calc(50% - var(--host-helm-dock-columns-width, 100%) / 2)",
        width: "var(--host-helm-dock-columns-width, 100%)",
      }}
      class="chat-messages-scroll absolute inset-y-0 flex overflow-x-auto overflow-y-hidden [--host-helm-dock-request-fill:var(--chat-message-fill,var(--color-background))]"
    >
      {/* Auto margins centre a row that fits and give way to one that does not. */}
      <ol class="mx-auto flex h-full shrink-0 items-stretch gap-2 px-3 pt-3">
        <For each={props.turns} keyed={(turn: ActivityTurn) => turn.key}>
          {(turn, index) => {
            const key = (): string => turn().key;
            const size = (): DockColumnSize => sizes()[index()] ?? "spine";
            const width = (): string => `${String(widths()[index()] ?? 0)}px`;
            return (
              <li
                data-helm-dock-column={key()}
                data-size={size()}
                style={{ width: width(), transition: measured() ? undefined : "none" }}
                class="flex shrink-0 overflow-hidden transition-[width] duration-200 ease-out motion-reduce:transition-none"
              >
                {/* Laid out at its size's width from the first frame, so the glide only reveals it. */}
                <div style={{ width: width() }} class="flex h-full shrink-0">
                  <Switch>
                    <Match when={size() === "full"}>
                      <FullColumn
                        turn={turn()}
                        number={turnNumber(index())}
                        revision={props.revisionOf?.(turn()) ?? null}
                        viewing={props.viewing === key()}
                        back={props.back === key()}
                        held={props.held === key()}
                        onView={
                          props.onView === undefined || props.canView?.(turn()) === false
                            ? undefined
                            : (on) => props.onView?.(on ? key() : null)
                        }
                        outgoing={index() === props.turns.length - 1 ? outgoing() : NONE_SENT}
                        state={stateOf(key())}
                        renderEntry={renderEntry}
                      />
                    </Match>
                    <Match when={size() === "card"}>
                      <CardColumn
                        turn={turn()}
                        number={turnNumber(index())}
                        revision={props.revisionOf?.(turn()) ?? null}
                        viewing={props.viewing === key()}
                        onFocus={() => focus(key())}
                      />
                    </Match>
                    <Match when={size() === "spine"}>
                      <SpineColumn
                        turn={turn()}
                        number={turnNumber(index())}
                        revision={props.revisionOf?.(turn()) ?? null}
                        viewing={props.viewing === key()}
                        onFocus={() => focus(key())}
                      />
                    </Match>
                  </Switch>
                </div>
              </li>
            );
          }}
        </For>
      </ol>
    </div>
  );
}

/** A turn's state as a dot: live pulses, a failed turn is the destructive colour. */
function StateDot(props: { readonly turn: ActivityTurn }): JSX.Element {
  return (
    <span
      aria-hidden="true"
      data-state={props.turn.icon}
      class="size-1.5 shrink-0 rounded-full bg-muted-foreground/50 data-[state=live]:animate-pulse data-[state=live]:bg-primary data-[state=question]:bg-primary data-[state=stopped]:bg-warning-foreground data-[state=warning]:bg-destructive"
    />
  );
}

/** The revision a turn saved, as a chip; filled while the page shows it. */
function RevisionChip(props: {
  readonly revision: string;
  readonly viewing: boolean;
}): JSX.Element {
  return (
    <span
      data-viewing={props.viewing ? "" : undefined}
      class="shrink-0 rounded-full border border-border px-1.5 font-mono text-[11px] leading-[18px] tabular-nums text-muted-foreground data-[viewing]:border-primary data-[viewing]:bg-primary data-[viewing]:text-primary-foreground"
    >
      {props.revision}
    </span>
  );
}

interface SmallColumnProps {
  readonly turn: ActivityTurn;
  readonly number: string;
  readonly revision: string | null;
  readonly viewing: boolean;
  readonly onFocus: () => void;
}

/** A spine: the turn's number, its label set vertically, its state, and a mark for a saved revision. */
function SpineColumn(props: SmallColumnProps): JSX.Element {
  return (
    <Button
      variant="unstyled"
      data-focus=""
      title={turnLabel(props.turn)}
      aria-label={`Turn ${props.number}: ${turnLabel(props.turn)}`}
      onClick={() => props.onFocus()}
      style={{ "padding-bottom": "calc(var(--host-helm-dock-composer-height, 0px) + 12px)" }}
      class="flex h-full w-full flex-col items-center justify-start gap-2 rounded-t-xl border border-b-0! border-border bg-card px-0 pt-2.5 font-normal whitespace-normal text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-inset"
    >
      <span class="font-mono text-[11px] tabular-nums">{props.number}</span>
      <StateDot turn={props.turn} />
      <span class="min-h-0 flex-1 truncate text-start text-xs [writing-mode:vertical-rl]">
        {turnLabel(props.turn)}
      </span>
      <Show when={props.revision}>
        <span
          aria-hidden="true"
          data-viewing={props.viewing ? "" : undefined}
          class="size-2 shrink-0 rotate-45 border border-muted-foreground data-[viewing]:border-primary data-[viewing]:bg-primary"
        />
      </Show>
    </Button>
  );
}

/**
 * A card: the turn's number, its request, its card's header, its status (`dockCardStatus`) as a
 * pill apart from the answer, and its one line, as a button.
 */
function CardColumn(props: SmallColumnProps): JSX.Element {
  const titleId = createUniqueId();
  const card = () => dockCardText(props.turn);
  const status = createMemo(() => dockCardStatus(props.turn, storedProviderLabel));
  // The plan's count shows in the status pill, not as the card's line.
  const line = (): string | null => {
    const shown = card()?.line ?? null;
    if (shown === null || shown.kind === "progress") return null;
    if (shown.kind === "task") return `${shown.label} · ${shown.position}`;
    return shown.text;
  };
  const answer = (): string | null => {
    if (line() !== null) return line();
    // A turn without a card: its answer's first line, as a card's line reads it.
    return dockAnswerLine(props.turn.finalAnswer?.part.text ?? "");
  };
  return (
    <Button
      variant="unstyled"
      data-focus=""
      aria-label={`Turn ${props.number}: ${turnLabel(props.turn)}`}
      onClick={() => props.onFocus()}
      style={{ "padding-bottom": "calc(var(--host-helm-dock-composer-height, 0px) + 12px)" }}
      class="flex h-full w-full flex-col items-stretch justify-start gap-2 rounded-t-xl border border-b-0! border-border bg-card px-3 pt-2.5 text-start font-normal whitespace-normal transition-colors duration-150 hover:bg-muted focus-visible:ring-inset"
    >
      <span class="flex w-full items-center gap-2 text-muted-foreground">
        <span class="font-mono text-[11px] tabular-nums">{props.number}</span>
        <StateDot turn={props.turn} />
        <span class="flex-1" />
        <Show when={props.revision}>
          {(revision) => <RevisionChip revision={revision()} viewing={props.viewing} />}
        </Show>
      </span>
      {/* The title that names the turn heads the card, over the request; a turn whose title does
          not (running, or without a card) is headed by its request, over the card's line. */}
      <Show
        when={titled(props.turn) ? card() : null}
        fallback={
          <>
            <span class="line-clamp-3 w-full text-sm font-medium leading-snug text-foreground">
              {turnLabel(props.turn)}
            </span>
            <Show when={card()}>
              {(shown) => (
                <span class="block w-full text-xs text-muted-foreground">
                  <ActivityCardHeader
                    turn={props.turn}
                    title={shown().title}
                    titleId={titleId}
                    shimmer={props.turn.live && props.turn.plan === null}
                    oneLine
                  />
                </span>
              )}
            </Show>
          </>
        }
      >
        {(shown) => (
          <>
            <span class="block w-full text-sm font-medium leading-snug text-foreground">
              <ActivityCardHeader
                turn={props.turn}
                title={shown().title}
                titleId={titleId}
                shimmer={false}
              />
            </span>
            <Show when={requestLine(props.turn)}>
              {(request) => (
                <span class="line-clamp-2 w-full border-l-2 border-muted-foreground/40 ps-2 text-xs leading-relaxed text-muted-foreground">
                  {request()}
                </span>
              )}
            </Show>
          </>
        )}
      </Show>
      <Show when={status()}>
        {(shown) => (
          <span
            data-dock-card-status={shown().tone}
            class="inline-flex w-fit max-w-full rounded-full bg-muted px-2 py-0.5 text-[11px] leading-4 text-muted-foreground data-[dock-card-status=warning]:bg-warning data-[dock-card-status=warning]:text-warning-foreground data-[dock-card-status=error]:bg-destructive/10 data-[dock-card-status=error]:text-destructive"
          >
            <span class="line-clamp-2">{shown().text}</span>
          </span>
        )}
      </Show>
      {/* The request, quoted under a rule, stays muted; the answer reads as the turn's result. */}
      <Show when={answer()}>
        {(text) => (
          <span class="line-clamp-4 w-full text-xs leading-relaxed text-foreground">{text()}</span>
        )}
      </Show>
    </Button>
  );
}

/**
 * A request: the person's message in a labelled block as wide as the column, its content the
 * bubble's (`UserMessageContent`), with the view's actions (Helm's Rewind and Fork) hanging from
 * its bottom edge as they hang from a bubble's. A request cut short has its fold first among them.
 */
function RequestBlock(props: { readonly message: HelmUserMessage }): JSX.Element {
  const actions = useContext(UserMessageActionsContext);
  const fold = createRequestFold();
  return (
    <div data-helm-message="user" class={`group/user flex flex-col items-end ${REQUEST_HOVER}`}>
      <RequestBox fold={fold}>
        <UserMessageContent message={props.message} />
      </RequestBox>
      {actions?.(
        () => props.message,
        () => (fold.long() ? { open: fold.open(), toggle: fold.toggle } : null),
      )}
    </div>
  );
}

/** A request's fold: whether it is longer than its four lines, and whether all of it shows. */
interface RequestFold {
  readonly long: Accessor<boolean>;
  readonly open: Accessor<boolean>;
  readonly setLong: (long: boolean) => void;
  readonly toggle: () => void;
}

function createRequestFold(): RequestFold {
  const [open, setOpen] = createSignal(false);
  // Measured by the box; kept while the request is open, when nothing is cut.
  const [long, setLong] = createSignal(false, { ownedWrite: true });
  return { long, open, setLong, toggle: () => setOpen(!open()) };
}

/**
 * On the element around a request's box and its actions: under the pointer, a box cut short
 * darkens its fill, and the actions' tab with it, as both take `--chat-message-fill`. The fill at
 * rest is the columns' `--host-helm-dock-request-fill`: an element cannot derive a variable from
 * its own value.
 */
const REQUEST_HOVER =
  "has-[[data-cut]:hover]:[--chat-message-fill:color-mix(in_oklab,var(--host-helm-dock-request-fill),var(--color-foreground)_5%)]";

/** The most a request shows while not open: four of its text's line heights (HUMAN 2026-12-06). */
const REQUEST_MOST_LINES = 4;
/** The lines of text a request shows while not open, set by its box to what those line heights hold. */
const REQUEST_LINES = "--host-helm-dock-request-lines";
/**
 * The box's height while not open, set by its count: the clamped text's, or the end of the last
 * whole block within the lines when a block the clamp does not count stays over them.
 */
const REQUEST_HEIGHT = "--host-helm-dock-request-height";

/**
 * The line height of a request's text: its markdown's (a paragraph's 20 px under a box whose
 * `leading-relaxed` makes 22.75 px), never an inline element's (a chip's spoken kind, an image's
 * caption, a heading's); the box's own for plain text or when the markdown's is `normal`.
 */
function requestLineHeight(element: HTMLElement): number {
  const markdown = element.querySelector<HTMLElement>('[data-slot="markdown"]');
  const height =
    markdown === null ? Number.NaN : Number.parseFloat(getComputedStyle(markdown).lineHeight);
  return Number.isFinite(height) ? height : Number.parseFloat(getComputedStyle(element).lineHeight);
}

/** `parent`'s laid-out children, through a `display: contents` wrapper (a markdown block's). */
function laidOutChildren(parent: Element): Element[] {
  return [...parent.children].flatMap((child) =>
    getComputedStyle(child).display === "contents" ? [...child.children] : [child],
  );
}

/**
 * The bottom of the lowest block of a request's text (a part, or a markdown block) that ends within
 * `limit` of its top; null when none does.
 */
function blockEnd(element: HTMLElement, limit: number): number | null {
  const top = element.getBoundingClientRect().top;
  const markdown = element.querySelector('[data-slot="markdown"]');
  let end: number | null = null;
  for (const block of [
    ...laidOutChildren(element),
    ...(markdown === null ? [] : laidOutChildren(markdown)),
  ]) {
    const bottom = block.getBoundingClientRect().bottom - top;
    if (bottom <= limit && (end === null || bottom > end)) end = bottom;
  }
  return end;
}

/**
 * A request's labelled box, as wide as the column, with the transcript bubble's square bottom
 * right corner. A longer request shows at most four lines of its text (its markdown's line
 * height), a 12 px paragraph gap counting against them, with half a line's slack: four lines that
 * start with a chip (a 24 px line box) fit, a line and a gap more do not. It ends in an ellipsis.
 * A code block, a table or an image counts no lines (the clamp does not reach inside it): before
 * text, the box ends under the last whole block within the four lines, never mid-line; a first
 * block taller than them is cut there, without an ellipsis. Either is long: a click on the box
 * shows all of it, unless the click ends a text selection or lands on a link, a button, a code
 * block, a table or another focusable element, and the fold among the actions cuts it again.
 *
 * Example: one line, a gap, two lines, a gap and two lines show as the first three lines.
 */
function RequestBox(props: {
  readonly fold: RequestFold;
  readonly children: JSX.Element;
}): JSX.Element {
  const fold = untrack(() => props.fold);
  const cut = (): boolean => fold.long() && !fold.open();
  // The line heights' box, and the text clamped in it.
  let box: HTMLDivElement | undefined;
  let text: HTMLDivElement | undefined;
  // The size the last count left: the count's own change of the height asks for no second one.
  let width = -1;
  let height = -1;
  const count = (): void => {
    const element = text;
    if (element === undefined || box === undefined || element.dataset.open !== undefined) return;
    if (element.offsetWidth === width && element.offsetHeight === height) return;
    const lineHeight = requestLineHeight(element);
    const most = REQUEST_MOST_LINES * lineHeight;
    const limit = most + lineHeight / 2;
    let lines = REQUEST_MOST_LINES;
    element.style.setProperty(REQUEST_LINES, String(lines));
    while (lines > 1 && element.offsetHeight > limit) {
      lines -= 1;
      element.style.setProperty(REQUEST_LINES, String(lines));
    }
    width = element.offsetWidth;
    height = element.offsetHeight;
    // The clamp brought the text within the lines, or a block the clamp does not count stays over
    // them: the box ends under the last whole block, or cuts a first block taller than the lines.
    const cap = height <= limit ? height : (blockEnd(element, limit) ?? most);
    if (Number.isFinite(cap)) box.style.setProperty(REQUEST_HEIGHT, `${String(cap)}px`);
    else box.style.removeProperty(REQUEST_HEIGHT);
    fold.setLong(element.scrollHeight > height + 1 || box.scrollHeight > box.clientHeight + 1);
  };
  onSettled(() => {
    const element = text;
    if (element === undefined || typeof ResizeObserver !== "function") return undefined;
    // The first count runs at mount, before the column's first paint. A resize counts a frame
    // later: the count changes the observed height, which its own observer callback must not.
    count();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        count();
      });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  });
  // Closing counts again: the width may have changed while all of it showed. Not at mount, where
  // `onSettled` counts the content once it is in.
  createEffect(
    fold.open,
    (open) => {
      if (open) return;
      width = -1;
      count();
    },
    { defer: true },
  );
  return (
    <div
      data-cut={cut() ? "" : undefined}
      onClick={(event) => {
        if (!cut()) return;
        // A click that ends a text selection, or presses a link, a button, a code block, a table or
        // another focusable element inside the box, is not a request to see more. Only the box's
        // own: the column around it is focusable too.
        if (event.currentTarget.ownerDocument.getSelection()?.isCollapsed === false) return;
        const hit =
          event.target instanceof Element
            ? event.target.closest("a, button, pre, table, [tabindex]")
            : null;
        if (hit !== null && event.currentTarget.contains(hit)) return;
        fold.toggle();
      }}
      class="w-full rounded-lg rounded-br-none! border border-border bg-[var(--chat-message-fill,var(--color-background))] px-3 py-2 data-[cut]:cursor-pointer"
    >
      <div class="text-[10px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
        You
      </div>
      {/* The cap (`4lh`, the box's, until the count sets it) holds whatever the lines' count leaves
          taller: an image, a table, a code block. */}
      <div
        ref={(element: HTMLDivElement) => {
          box = element;
        }}
        data-open={fold.open() ? "" : undefined}
        class="mt-0.5 max-h-[var(--host-helm-dock-request-height,4lh)] overflow-hidden leading-relaxed data-[open]:max-h-none"
      >
        <div
          ref={(element: HTMLDivElement) => {
            text = element;
          }}
          data-open={fold.open() ? "" : undefined}
          class="line-clamp-[var(--host-helm-dock-request-lines,4)] min-w-0 break-words data-[open]:line-clamp-none"
        >
          {props.children}
        </div>
      </div>
    </div>
  );
}

/**
 * A sent message before the log holds it, as the transcript's outgoing bubble: a request block,
 * muted and without its actions, in plain text.
 */
function OutgoingBlock(props: { readonly text: string }): JSX.Element {
  const fold = createRequestFold();
  return (
    <div data-chat-outgoing="" class={`opacity-60 ${REQUEST_HOVER}`}>
      <RequestBox fold={fold}>
        <div class="whitespace-pre-wrap">{props.text}</div>
      </RequestBox>
    </div>
  );
}

/**
 * A full column: the turn card's header as the head, with View revision for the revision the turn
 * saved; then the request, the plan's tasks, the steps behind their disclosure, and the answer.
 */
function FullColumn(props: {
  readonly turn: ActivityTurn;
  readonly number: string;
  readonly revision: string | null;
  readonly viewing: boolean;
  /** The column offers Back to latest: the one on show, or the latest's while none is. */
  readonly back: boolean;
  /** History selected the turn's revision but holds it: the line under the head says so. */
  readonly held: boolean;
  readonly onView: ((on: boolean) => void) | undefined;
  /** Sent messages the log does not hold yet, after the turn (the last turn's column only). */
  readonly outgoing: readonly ChatSentMessage[];
  /** What the column kept while it was not full; it writes its scroll position and steps here. */
  readonly state: ColumnState;
  readonly renderEntry: EntryRenderer;
}): JSX.Element {
  const titleId = createUniqueId();
  const listId = createUniqueId();
  const card = () => turnCardText(props.turn);
  const state = untrack(() => props.state);
  // The person's choice, else open while the turn runs and closed once it ended.
  const [toggled, setToggled] = createSignal<boolean | null>(state.toggled);
  const open = (): boolean => toggled() ?? props.turn.live;
  const toggle = (): void => {
    state.toggled = !open();
    setToggled(state.toggled);
  };
  // The column follows its end while the turn runs or a sent message shows after it.
  // Read through a memo made here: the settle step below reads it, and a prop's getter may make
  // a memo of its own, which nothing may do inside `onSettled`.
  const outgoing = createMemo(() => props.outgoing);
  const busy = createMemo(() => props.turn.live || outgoing().length > 0);
  let body: HTMLDivElement | undefined;
  // A finished turn opens at the start of its answer, and later back at the place it was read
  // to, once its body first has a height: a column mounted in a collapsed or hidden card waits.
  const place = (element: HTMLElement): void => {
    if (untrack(busy)) return;
    if (state.scrollTop !== null) {
      element.scrollTop = state.scrollTop;
      return;
    }
    const answer = element.querySelector<HTMLElement>("[data-helm-final-answer]");
    if (answer === null) return;
    const top = answer.getBoundingClientRect().top - element.getBoundingClientRect().top;
    element.scrollTop += top - ANSWER_TOP_GAP;
  };
  onSettled(() => {
    const element = body;
    if (element === undefined) return undefined;
    if (element.clientHeight > 0 || typeof ResizeObserver === "undefined") {
      place(element);
      return undefined;
    }
    const sized = new ResizeObserver(() => {
      if (element.clientHeight === 0) return;
      sized.disconnect();
      place(element);
    });
    sized.observe(element);
    return () => sized.disconnect();
  });
  // A busy column follows its growth, and a send follows it again. An idle one never does: it holds
  // the place it opened at or was read to, even within the follower's reach of the bottom.
  const bottom = createBottomFollower({ following: untrack(busy) });
  createEffect(busy, (on) => {
    bottom.working(on);
    return on ? undefined : bottom.hold();
  });
  createEffect(
    () => outgoing().at(-1)?.id,
    (id, before) => {
      if (id !== undefined && id !== before) bottom.pin();
    },
  );
  const steps = (): number => props.turn.rows.length;
  const renderEntry = untrack(() => props.renderEntry);
  return (
    <article
      aria-labelledby={titleId}
      data-activity-state={props.turn.icon}
      class="flex h-full w-full min-w-0 flex-col rounded-t-xl border border-b-0! border-border bg-card"
    >
      <header class="flex min-h-11 shrink-0 items-center gap-2 border-b border-border px-3 text-sm font-medium">
        <span class="font-mono text-[11px] font-normal tabular-nums text-muted-foreground">
          {props.number}
        </span>
        <div class="min-w-0 flex-1">
          <ActivityCardHeader
            turn={props.turn}
            title={dockTurnTitle(props.turn)}
            titleId={titleId}
            shimmer={props.turn.live && props.turn.plan === null}
            oneLine
          />
        </div>
        <Show when={props.revision}>
          {(revision) => (
            <Show
              when={props.onView}
              fallback={<RevisionChip revision={revision()} viewing={props.viewing} />}
            >
              {(onView) => (
                <Tooltip placement="bottom">
                  <TooltipTrigger
                    as={Button}
                    variant="unstyled"
                    data-helm-dock-column-action="view"
                    aria-pressed={props.viewing ? "true" : "false"}
                    onClick={() => onView()(!props.back)}
                    class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-border px-2.5 text-xs font-normal text-foreground transition-[background-color,color,scale] duration-150 hover:bg-muted active:scale-[0.96] aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                  >
                    <span class="font-mono tabular-nums">{revision()}</span>
                    {props.back ? "Back to latest" : "View revision"}
                  </TooltipTrigger>
                  <TooltipContent {...HELM_OVERLAY_MARKS}>
                    {props.back
                      ? "Back to the latest revision"
                      : `View the app as this turn left it (${revision()})`}
                  </TooltipContent>
                </Tooltip>
              )}
            </Show>
          )}
        </Show>
      </header>
      <Show when={props.held ? props.revision : null}>
        {(revision) => (
          <p
            role="status"
            data-helm-dock-column-held=""
            class="shrink-0 border-b border-border px-3 py-1.5 text-xs text-muted-foreground"
          >
            {heldViewLine(revision())}
          </p>
        )}
      </Show>
      <div
        ref={(element: HTMLDivElement) => {
          body = element;
          bottom.ref(element);
        }}
        data-focus=""
        tabindex="-1"
        onScroll={(event) => {
          state.scrollTop = event.currentTarget.scrollTop;
        }}
        style={{ "padding-bottom": "calc(var(--host-helm-dock-composer-height, 0px) + 12px)" }}
        class="chat-messages-scroll min-h-0 flex-1 overflow-y-auto px-3 pt-3 text-sm outline-none"
      >
        <ReasoningTimesContext value={state.reasoning}>
          <div ref={bottom.content} class="flex flex-col gap-3">
            <Show when={props.turn.firstBubble}>
              {(message) => <RequestBlock message={message()} />}
            </Show>
            {/* Before the turn's first step: text read where it streamed. */}
            <Show when={props.turn.cardIndex > 0}>
              <ActivityList
                entries={props.turn.entries.slice(0, props.turn.cardIndex)}
                rail={false}
                folded={false}
                plain
                consent
                live={props.turn.live}
                renderEntry={renderEntry}
              />
            </Show>
            <Show when={props.turn.plan}>{(plan) => <TaskList plan={plan()} flush />}</Show>
            <Show when={card()}>
              {(shown) => (
                <Show when={steps() > 0 && !props.turn.stepsInTitle}>
                  <Button
                    variant="unstyled"
                    data-activity-view=""
                    aria-expanded={open() ? "true" : "false"}
                    aria-controls={listId}
                    onClick={toggle}
                    class="group/steps flex h-auto w-full items-center justify-start gap-1.5 rounded-md px-0 py-0.5 text-start text-xs font-normal text-muted-foreground transition-colors duration-150 hover:text-foreground"
                  >
                    <ActivityGlyph
                      name="caret"
                      size={14}
                      class="shrink-0 transition-transform duration-150 group-aria-expanded/steps:rotate-90"
                    />
                    <span class="shrink-0 tabular-nums">
                      {steps() === 1 ? "1 step" : `${String(steps())} steps`}
                    </span>
                    <Show when={shown().subline}>
                      {(subline) => <span class="min-w-0 truncate">{`· ${subline()}`}</span>}
                    </Show>
                  </Button>
                </Show>
              )}
            </Show>
            <Show when={card() !== null && open()}>
              <TurnHostContextView turn={props.turn} />
            </Show>
            <ActivityList
              id={listId}
              entries={props.turn.entries.slice(props.turn.cardIndex, props.turn.answerIndex)}
              rail={card() !== null && open()}
              folded={card() !== null && !open()}
              consent
              live={props.turn.live}
              liveLine={props.turn}
              renderEntry={renderEntry}
            />
            <Show when={props.turn.finalAnswer}>
              {(answer) => (
                <div data-helm-part="text" data-helm-final-answer="">
                  <Markdown text={answer().part.text} final={answer().part.final} paced />
                </div>
              )}
            </Show>
            <TurnSources turn={props.turn} />
            <ActivityList
              entries={props.turn.entries.slice(props.turn.answerIndex)}
              rail={false}
              folded={card() !== null && !open()}
              consent
              live={props.turn.live}
              renderEntry={renderEntry}
            />
            <div class="flex flex-wrap items-center justify-end gap-1.5 empty:hidden">
              <ActivityCardActions turn={props.turn} />
            </div>
            <ActivityCardRetryError turn={props.turn} />
            <For each={outgoing()} keyed={(message: ChatSentMessage) => message.id}>
              {(message) => <OutgoingBlock text={message().text} />}
            </For>
          </div>
        </ReasoningTimesContext>
      </div>
    </article>
  );
}
